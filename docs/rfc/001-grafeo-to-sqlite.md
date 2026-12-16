# RFC 001：记忆存储 Grafeo → SQLite 退化评估

- 状态：**Accepted & Implemented（2026-12-16 已采纳并实施）**
- 提出：2026-12-16（基于当日全量审计 + 重度使用复盘，TASK-011）
- 影响面：memory-service / memory-graph / MCP 记忆工具 / hub CLI / npm 分发体积
- 关联任务：TASK-009（向量已迁 SQLite——本 RFC 是同一方向的延续）

## 1. 背景与问题

记忆图谱当前使用嵌入式 Grafeo（Rust NAPI 单写者库）。实际运行暴露的问题：

| 问题 | 实证（2026-12-16 单日） |
|---|---|
| 独占锁运维面 | GRAFEO-X001（锁僵持、dev 重启不自愈、SIGSTOP 进程收不到 TERM）、X003（权限）、锁探测脚本；**单日因锁问题重启服务 3 次、消耗排查时间约 1.5 小时** |
| 跨进程协调层 | withMemoryWriteLock 串行化 + checkpoint，复杂度仅为绕开锁语义 |
| npm 分发负担 | @grafeo-db/js + 平台 optionalDependencies（darwin/linux/win32 各 ~30MB），npm 包用户白装；better-sqlite3 反正已必须 |
| 规模失配 | **196 节点 / 213 边**，单机单人 |

## 2. 使用面审计（核心论据）

对当日全部真实查询与边类型的盘点：

**查询模式**：`{id}/{type}` 精确 MATCH、`IN $ids` 批量取、COUNT、`ORDER BY` 两步取数——**零图遍历、零多跳、零最短路**。
**边类型分布**：RELATES_TO ×149、SOLVES ×33、APPLIES_TO ×30、SUPERSEDES ×1——全部是简单一对多关系（记忆→实体 / 记忆→记忆），无任何需要图数据库才能表达的结构。
**任务假设修正**：TASK-010 侦查发现 knowledge_vault 写入侧早已统一，实体关联是纯导航性（给前端可视化着色/过滤用）。

结论：**当前 100% 的查询语义可以用 SQLite 的表 + JOIN/IN 表达，且已有一半完成迁移**（memory_embeddings 向量表在 TASK-009 已入 SQLite）。

## 3. 提议方案

### 3.1 目标 schema（session-hub.db，SCHEMA_VERSION 13）

```sql
CREATE TABLE memories (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT DEFAULT '',
  content TEXT DEFAULT '',
  confidence INTEGER DEFAULT 90,
  tags_json TEXT DEFAULT '[]',
  source_meta_json TEXT DEFAULT '{}',
  status TEXT DEFAULT 'confirmed',
  created_at INTEGER, updated_at INTEGER
);
CREATE TABLE memory_edges (
  from_id TEXT NOT NULL, to_id TEXT NOT NULL,
  type TEXT NOT NULL,             -- APPLIES_TO | RELATES_TO | SOLVES | SUPERSEDES | PRODUCES
  PRIMARY KEY (from_id, to_id, type)
);
CREATE VIRTUAL TABLE memories_fts USING fts5(title, summary, content, content='memories');  -- 模式沿用 sessions FTS
-- memory_embeddings 表已存在（TASK-009），零改动
```

实体表（projects/tech_concepts/problems）仅在可视化需要时保留，或降级为 memories 表的 JSON 列。

### 3.2 适配面清单（改造量估算）

| 层 | 文件 | 改造 |
|---|---|---|
| 服务层 | memory-service.ts（唯一写入/查询入口，~20 处 execute） | Cypher → SQL，**机械替换为主** |
| 图谱可视化 | memory-graph.ts | 两阶段查询 → JOIN 查询 |
| MCP 工具 | save_memory/capture_session_insight/recall 等 | 零改动（经 memoryService） |
| CLI | hub.mjs | 零改动（读 SQLite 本就是它的方式） |
| 向量 | memory-embedding.ts | 零改动（已在 SQLite） |

预估改造量：~2 人日（含测试迁移）。

### 3.3 迁移路径

1. `scripts/migrate-grafeo-to-sqlite.ts`：经运行中服务 HTTP 导出全量记忆 + 边（图 API），回填 SQLite（幂等）
2. memory-service 双读对比期（可选，1 个版本）
3. 切换读路径 → 移除 grafeo-service 依赖
4. Grafeo 文件保留为只读归档（不删除）

## 4. 收益与风险

**收益**：锁事故归零（GRAFEO-X001/X003 类问题结构性消失）；npm 包用户减一个 NAPI 原生依赖链；删单写者协调层；栈内组件收敛（SQLite 承载会话缓存/评估/指标/向量/记忆全部存储）。

**风险与缓解**：
- 未来图遍历需求——当前无真实场景；真出现时 SQLite 递归 CTE 可覆盖浅层遍历，或届时再引入专项存储（有真实需求再选型才是正确顺序）
- 向量检索升级——BLOB 暴力余弦已验证（TASK-009），十万级可用 sqlite-vec
- 迁移丢数据——导出走 HTTP 全量 API，迁移前后行数+内容校验；Grafeo 归档保留可回滚

## 5. 备选方案（否决理由）

- **保留 Grafeo + 锁治理**：锁的根因是嵌入式独占锁语义本身，治理只能缓解不能消除；且分发负担仍在
- **换其他图数据库**：规模下所有图库都是过度设计，且引入新的原生依赖

## 6. 决策

**建议：采纳迁移。** 触发条件：下一个需要触碰 memory-service 存储语义的任务（TASK-005/009 的后续迭代）合并实施，避免双改。

评审结论：＿＿＿＿＿＿＿＿（采纳 / 否决 + 理由）

## 实施记录（2026-12-16）

- 存储层：`memory-service.ts` 全量方法改写为 SQLite（memories 表 + memory_edges 表；实体折叠为 JSON 列），`memory-graph.ts` 改读 SQLite，`grafeo-service.ts` 与 `check-db-lock.mjs` 删除
- schema v13：memories / memory_edges（`server/utils/cache-schema.ts` + `db.ts` migrateV13）
- 迁移脚本：`scripts/migrate-grafeo-to-sqlite.ts`（拷贝 memory.grafeo 副本读取，dry-run 报告后 APPLY 回填；已执行：196 条记忆 / 1 条演进边）
- 运行时依赖：`@grafeo-db/js` 移出 dependencies（保留 devDependencies 供归档迁移脚本读取）
- CLI/MCP/UI 文案：Grafeo 描述统一更新为 SQLite 记忆库语义
- 后续评审修正（2026-12-16）：迁移/回填/校准脚本统一走按 id 直写 `PUT /api/memory/:id`（绕过 dedup，避免同会话多条记忆被折叠覆盖）；迁移脚本遵守 `HUB_HOME` 且 dry-run 真正零写入
- 未落地项：目标 schema 中的 `memories_fts` 尚未实施，当前列表/召回为全表读 + JS 分词过滤（196 条规模可用；扩容前需补 FTS5 或倒排索引）
