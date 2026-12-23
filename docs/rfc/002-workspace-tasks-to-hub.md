# RFC 002：工作区任务核心能力内聚 + 项目维度（dsh-workspace-tasks → session-hub）

- 状态：**Accepted & Implemented（2026-12-22 采纳并实施 M1–M5，TASK-026~030）**
- 提出：2026-12-22
- 影响面：`server/utils/db` / `cache-schema` / 新增 `server/utils/task-service` / `server/utils/mcp/tools` / `server/api/tasks` `server/api/projects` / `app/pages/projects` / 存量数据迁移
- 决策已拍板：
  1. 任务数据**迁入 session-hub SQLite**（复用 `db.ts` 唯一连接入口），不保留 JSON 文件存储；
  2. **dsh-workspace-tasks 插件不改动**，session-hub 内聚实现成为新事实源，插件继续独立运行、互不读写。

---

## 1. 背景与动机

### 1.1 现状

- **dsh-workspace-tasks**（DSH 插件，~4200 行）提供了一套成熟的工作区任务协同能力：
  - 任务 CRUD / 状态机（todo→in_progress→review→done/blocked/archived）/ 优先级 / 标签 / 依赖拓扑
  - 多 Agent 认领租约锁（惰性过期，无定时器）、结构化冲突响应
  - append-only 决策日志（supersede 链）、过程检查点、审批票拟→批红（票拟→blocked 挂起→人批红→自动落决策）
  - 跨工作区痕迹引用（traceRef，可悬挂）、Sprint 报告导出
  - 就绪任务发现（依赖满足 + 未被他人锁定）
- 该插件**只能在 DSH 宿主内使用**：工具经 Cordis `tools.register` 注册，数据按工作区路径哈希存 JSON 文件到 `~/.dsh/storages/workspace-tasks/`。
- **session-hub** 已有成熟的 MCP 基础设施（Streamable HTTP `/api/mcp/streamable` + SSE），本机所有 AI 编码工具（Claude / Codex / Pi / OpenCode 等 12+ 平台）均已接入其 MCP 端点。

### 1.2 目标

| 目标 | 说明 |
|---|---|
| G1 能力内聚 | 把工作区任务核心能力移植进 session-hub 服务端，存储统一入 SQLite |
| G2 全工具暴露 | 通过 session-hub MCP 的 `workspace_task` 工具，让**所有** agent 工具（不限于 DSH）都能参与同一张任务看板 |
| G3 任务↔会话关联 | 任务执行过程与 session-hub 聚合的会话建立可追溯关联 |
| G4 项目维度 | 新增一等公民「项目」：任务、会话都归属项目，一个页面直观看到项目进展 |
| G5 兼容共存 | dsh-workspace-tasks 插件零改动；存量 JSON 数据一次性导入 |

### 1.3 非目标（Non-goals）

- 不做跨机同步 / 多用户（保持本地单机定位）
- 不改动 dsh-workspace-tasks 插件代码，不做两套存储的双向同步
- 不把会话与项目做成强外键绑定（会话来自 12+ 工具、由插件按需同步，硬绑定会破坏只读聚合模型）
- 本期不做自动派发引擎（dispatch）——那是 DSH 宿主特有的会话编排能力，session-hub 作为被连接方不具备「替工具开新会话」的通用机制

---

## 2. 总体架构

```
┌──────────────────────────── session-hub (Nuxt 4) ────────────────────────────┐
│                                                                              │
│  app/pages/projects/**          app/pages/tasks/**（前端项目进展 + 任务看板）   │
│         │ REST                         │ REST                                │
│  server/api/projects/**         server/api/tasks/**                          │
│         └───────────────┬──────────────┘                                     │
│                  server/utils/task-service/        ← 核心业务（无宿主 IO 的纯逻辑）│
│                  ├── pipeline.ts   就绪判定 / 依赖拓扑 / 租约 / 报告            │
│                  ├── store.ts      SQLite CRUD（经 getHubDb()）               │
│                  ├── types.ts      类型契约（从插件 types.ts 移植）            │
│                  └── migrate.ts    ~/.dsh JSON → SQLite 一次性导入             │
│                         │                                                    │
│                  server/utils/db.ts（唯一连接入口，WAL/busy_timeout/迁移）      │
│                         │                                                    │
│  server/utils/mcp/tools/workspace-task.ts ──→ 注册进 mcpTools                 │
│         ▲                    （所有 AI 工具经 MCP 调用）                        │
│         └── Claude / Codex / Pi / OpenCode / DSH / ...                        │
└──────────────────────────────────────────────────────────────────────────────┘

        dsh-workspace-tasks 插件（不动）：继续走自己的 JSON 存储，数据自成体系
```

**分层原则**（对齐 AGENTS.md）：

- 纯逻辑（就绪判定、租约过期、报告渲染）不碰 IO，`node:test` 直测
- SQLite 读写只经 `server/utils/task-service/store.ts` → `getHubDb()`，禁止自开 `new Database()`
- MCP 工具层与 REST 层都只是薄封装（参数校验 + 调 service + 结构化响应）

---

## 3. 数据模型（SQLite，SCHEMA_VERSION +1）

### 3.1 新增表

```sql
-- 项目：任务与（动态关联的）会话的聚合维度
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,                -- proj-<slug> 或 TASK 风格自增
  name TEXT NOT NULL,
  root_path TEXT NOT NULL UNIQUE,     -- 项目根目录绝对路径（归一化后）
  description TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',   -- active | archived
  color TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status);

-- 任务（自插件 ProjectTask 平移，workspace 维度升格为 workspace+project 双维度）
CREATE TABLE IF NOT EXISTS tasks (
  -- 实现差异（v1.2 同步）：实际落地为复合主键，跨工作区更稳
  id TEXT NOT NULL,                -- TASK-<n>，编号按 (workspace_path) 域内自增，沿用插件语义
  workspace_path TEXT NOT NULL,       -- 保留工作区维度：同一路径永远映射同一项目，作兜底归属
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo',
  priority TEXT NOT NULL DEFAULT 'P1',
  tags TEXT NOT NULL DEFAULT '[]',             -- JSON array
  assignee TEXT DEFAULT '',
  depends_on TEXT NOT NULL DEFAULT '[]',       -- JSON array of task ids（同 workspace 域内）
  run_target TEXT DEFAULT '',                  -- JSON {kind:"new"}|{kind:"session",sessionId}，空=默认路由
  claim TEXT DEFAULT '',                       -- JSON TaskClaim {owner, sessionHint, claimedAt, leaseUntil}
  conclusions TEXT NOT NULL DEFAULT '[]',      -- JSON TaskConclusion[]（append-only）
  decision_log TEXT NOT NULL DEFAULT '[]',     -- JSON DecisionRecord[]（append-only，supersede 链）
  history TEXT NOT NULL DEFAULT '[]',          -- JSON TaskCheckpoint[]（append-only，最新在前）
  trace_refs TEXT NOT NULL DEFAULT '[]',       -- JSON TraceRef[]
  approvals TEXT NOT NULL DEFAULT '[]',        -- JSON ApprovalRequest[]（至多一条 pending）
  meta TEXT NOT NULL DEFAULT '{}',             -- JSON 自由扩展列（工作流 stage/run 反向引用等未来挂点，避免二次迁移）
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (id, workspace_path)
);
CREATE INDEX IF NOT EXISTS idx_tasks_workspace ON tasks(workspace_path);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_updated ON tasks(updated_at);
```

设计要点：

1. **append-only 日志保留为 JSON 列**：决策/检查点/审批/结论的单任务量级小（典型 <100 条），拆表带来的 JOIN 复杂度不值；JSON 列保持与插件 types.ts 同构，移植成本低、`detail: "full"` 直接原样返回。
2. **`workspace_path` 保留不删**：它是与插件版语义的兼容锚（任务编号 TASK-xxx 按 workspace 域分配，避免迁移后 ID 冲突），也是「cwd → 项目」动态关联的桥。
3. **`meta` JSON 扩展列是 RFC-003 前瞻**：预留给工作流引擎的反向引用挂点（run_id/stage_id）。**注（2026-12-23）**：通道 B（执行器）已裁撤，该列当前无写入方，保留为扩展点；若执行器独立立项时复活使用（详见 RFC-003 范围收敛记录）。
4. **会话不落外键**：`sessions_cache.cwd` 与 `projects.root_path` 做**前缀匹配**动态关联（查询时 JOIN/过滤），会话始终是各插件同步来的只读副本。
5. **幂等迁移**：`cache-schema.ts` 的 `SCHEMA_VERSION` 递增，`db.ts` `migrate()` 补「上一版 → 当前版」建表分支，老库平滑升级。

### 3.2 任务↔会话关联机制（G3）

MCP 无状态端点拿不到调用方的 platform/sessionId，关联分三级，逐级兜底：

| 级别 | 机制 | 说明 |
|---|---|---|
| L1 显式声明 | 工具参数新增可选 `platform` + `sessionId` | 在 `MCP_AUTONOMY_PROTOCOL` 中加规约：claim/conclude/record_decision 时携带当前会话标识；落盘到 claim.sessionHint / decision.sessionId（沿用插件「装饰性可悬挂」哲学），并在任务 history 记检查点 |
| L2 cwd 归属 | `tasks.workspace_path` ↔ `sessions_cache.cwd` 匹配 | 任务详情页自动展示「本项目近期相关会话」；无需 agent 配合，零成本兜底 |
| L3 项目聚合 | `sessions_cache.cwd` 前缀匹配 `projects.root_path` | 项目页聚合展示该 root_path 下所有工具的会话时间线 |

L1 的实现注意：`sessionId` 仅作展示与反查线索（可按 platform+sessionId 去 `sessions_cache` 反查会话详情，悬空则降级为纯文本），**绝不作为外键或读取依赖**——这与插件版 DecisionRecord 的设计哲学一致。

---

## 4. MCP 工具设计（G2）

### 4.1 工具定义

`server/utils/mcp/tools/workspace-task.ts`，注册进 `mcpTools`：

```ts
export const WorkspaceTaskTool = {
  name: 'workspace_task',
  description: /* 与插件版对齐 + 项目维度扩展 */,
  inputSchema: { /* action 一枚举 + 全可选参数，与插件参数集兼容 */ },
  handler: async ({ args }) => { /* 校验 → task-service → 结构化响应 */ }
}
```

**action 集合**（与插件版完全对齐，保证 SOP/肌肉记忆平移）：`list` `get_ready_tasks` `create` `update` `conclude` `claim` `release` `record_decision` `request_approval` `get_task_history` `link_trace` `export_report` `archive` `delete`，另新增：

- `create_project` / `list_projects` / `update_project`：agent 可在拆解任务时顺手建项目
- `get_project_overview`：项目进展一键速览（任务计数、pending 审批、最近决策、相关会话数）——这是「直观看到项目进展」的 agent 侧入口

**相对插件版的参数扩展**：

| 新参数 | 用于 | 说明 |
|---|---|---|
| `platform` / `sessionId` | claim / conclude / record_decision / update(in_progress) | L1 会话关联线索 |
| `projectName` / `projectPath` | create | 不传时按 `workspacePath` 自动映射（已存在项目则挂接；不存在则提示可创建，不静默建） |
| `projectId` | list / get_ready_tasks / get_project_overview | 项目域过滤 |

**响应结构**：沿用插件版的结构化约定（`ok` / `conflict` / `summary` / `hasMore` / TaskSummary 默认精简视图 + `detail:"full"`），认领冲突仍是**正常分支的结构化响应**而非异常。出口经 `fenceToolResult`（与现有工具一致）。

### 4.2 自主使用协议更新

`server/utils/mcp/instructions.ts` 的 `MCP_AUTONOMY_PROTOCOL` 追加「任务协同」章节：

- 开始多步任务前 `get_ready_tasks` / `list` 查看就绪任务；执行前 claim（带 platform/sessionId）
- 结束时 conclude（summary + deliverables + insights）
- 关键架构决策 `record_decision`（rationale 自包含）
- 需人拍板的事项 `request_approval` 后**立即停止**，不轮询
- 拆解需求时建议同时创建/挂接项目（`projectName`）

该章节与 systemPrompt SOP 内容同源——抽取为 shared 常量，MCP instructions 与 REST 侧文档共用，避免两处漂移。

### 4.3 并发与一致性

- SQLite WAL + busy_timeout 由 `db.ts` 连接级 pragma 提供；任务写入用单条事务（读-改-写 JSON 列在事务内完成），替代插件版的文件锁语义
- 认领租约沿用「惰性过期」：读路径判 `leaseUntil`，无定时器
- 任务编号分配：事务内 `SELECT MAX(id) ... WHERE workspace_path=?` + 1，重试处理 busy 冲突（busy_timeout 已兜底）

---

## 5. REST API 设计（供前端）

遵循 `server/utils/validate.ts` 入参校验，路径风格对齐现有 `server/api/*`：

```
GET    /api/projects                 项目列表（含聚合统计：任务计数、状态分布）
POST   /api/projects                 创建项目
PATCH  /api/projects/:id             更新（含 archive）
GET    /api/projects/:id/overview    项目进展速览（任务状态分布/pending 审批/最近决策/会话时间线/交付物聚合）

GET    /api/tasks?workspacePath=|projectId=&status=&search=&limit=&offset=...
POST   /api/tasks                    创建（单条或批量）
PATCH  /api/tasks/:id                更新/状态流转（含自动认领）
DELETE /api/tasks/:id                删除
POST   /api/tasks/:id/claim          认领 / POST /api/tasks/:id/release 释放
POST   /api/tasks/:id/conclude       结单
POST   /api/tasks/:id/decision       记录决策 / supersede
POST   /api/tasks/:id/approval       发起票拟
POST   /api/tasks/:id/approval/:aid/resolve   人批红（前端专用，agent 不可达——工具层不暴露此 action，与插件「审批不能自批」一致）
GET    /api/tasks/:id/history        检查点 + 决策日志（分页/过滤）
POST   /api/tasks/:id/trace          挂 traceRef
GET    /api/tasks/report             Sprint 报告（可落盘）
```

批红接口**只存在于 REST**，MCP 工具不暴露 resolve 动作——保持「审批只能由人完成」的不变量。

---

## 6. 前端设计（G4）

新增页面（`app/pages/`，Tailwind + @nuxt/ui，遵守样式铁律 §6）：

1. **`/projects`**：项目列表——卡片式，每卡展示状态分布条（todo/in_progress/blocked… 着色计数）、pending 审批角标、最近活动时间
2. **`/projects/[id]`**：项目进展页（核心交付物）：
   - 顶部：任务状态看板（列式或泳道式，卡片可点击开详情抽屉）
   - 侧栏/Tab：会话时间线（该项目 cwd 下 12+ 工具的会话，复用 sessions 组件）、最近决策、pending 审批（**批红操作入口**）、交付物聚合
   - 报告按钮：触发 export_report
3. **`/tasks`**：全局任务板（跨项目，含搜索/过滤/readyOnly），对齐插件版 global-board 的信息结构
4. 导航与既有 `sessions` 页互链：任务详情 → 关联会话跳转 `sessions/[platform]/[id]`；会话详情页若 cwd 命中项目则显示「所属项目」徽标

---

## 7. 存量数据迁移

`scripts/migrate-dsh-tasks-to-sqlite.ts`（一次性，幂等可重跑）：

- 扫描 `~/.dsh/storages/workspace-tasks/*.json`（文件名含工作区 basename + hash；文件体内有 `workspacePath` 字段为准确来源）
- 按 `workspacePath` 建/挂项目（root_path = workspacePath，name = basename）
- 任务逐条写入，**保留原 ID**（TASK-xxx 在 workspace 域内不冲突）；已存在的 ID 跳过（幂等）
- 迁移报告输出：文件数 / 任务数 / 冲突跳过数
- JSON 源文件只读不删（插件还要继续用它的数据）

注意：迁移后**两套系统数据分叉**（插件不动），这是已拍板的取舍——session-hub 成为新事实源，插件侧看板展示的是它自己的旧数据。文档与 README 中说明清楚。

---

## 8. 里程碑拆分

| 阶段 | 内容 | 交付物 | 依赖 |
|---|---|---|---|
| **M1 存储与服务层** | types/pipeline 移植；`projects`/`tasks` 建表 + schema 版本迁移；`task-service/store.ts`；JSON 导入脚本 | `server/utils/task-service/`、`cache-schema.ts` 迁移、`scripts/migrate-*.ts` | — |
| **M2 MCP 工具** | `workspace-task.ts` 工具 + instructions 协议更新 + fence 接入 | 全部 agent 工具可调 `workspace_task` | M1 |
| **M3 项目维度 + REST** | projects 表挂接、`/api/projects/*`、`/api/tasks/*`、项目 overview 聚合查询 | REST 层完整可用 | M1 |
| **M4 前端** | `/projects`、`/projects/[id]`、`/tasks` 页面 + 批红入口 + 会话互链 | 项目进展可视化 | M2, M3 |
| **M5 打磨** | 会话详情页项目徽标、报告导出、端到端联调、文档同步（README / AGENTS.md 目录职责表） | 全绿门禁通过 | M4 |

每个阶段完成即 `pnpm run lint && typecheck && test && build` 全绿后提交（Conventional Commits，scope 建议 `tasks`）。

---

## 9. 测试策略

- `test/tasks/store.test.ts`：CRUD、编号分配、状态流转、认领租约（过期/续租/冲突）、依赖就绪判定、决策 supersede 链、审批去重与 resolve、报告渲染——全部经 `HUB_HOME` 隔离
- `test/tasks/migrate.test.ts`：JSON 导入幂等、ID 保留、悬挂 traceRef 降级
- `test/mcp/workspace-task.test.ts`：inputSchema 校验、结构化冲突响应、summary/full 视图裁剪、批红 action **不可达**断言
- 借鉴历史教训（TASK/Gotcha）：触达 SQLite 的测试统一走 `HUB_HOME=.test-hub`；并行 `node --test` 下各文件独立子目录，避免共享写冲突

---

## 10. 风险与开放问题

| 风险 | 应对 |
|---|---|
| 与插件数据分叉造成「看板有两份真相」 | README/文档明示新事实源；`/tasks` 页不读插件 JSON；可选后续在插件 UI 加跳转提示（不在本期） |
| MCP instructions 变长推高所有工具的上下文 | 任务章节精简为 SOP 要点（≤40 行），细则放工具 description |
| agent 不传 platform/sessionId 导致 L1 缺失 | L2/L3 cwd 归属兜底，功能不残废 |
| `request_approval` 被 agent 误当轮询等待 | instructions 明确「发起即停」，工具响应文本中内置同样提示（沿用插件做法） |
| 前缀匹配项目根目录误命中（如嵌套仓库） | root_path 匹配取**最长前缀**优先；创建项目时 root_path 唯一约束 + 前缀包含校验提示 |

---

## 11. 变更清单（预期文件面）

```
server/utils/cache-schema.ts            修改：SCHEMA_VERSION+1，新表 DDL
server/utils/db.ts                      修改：migrate() 幂等分支
server/utils/task-service/              新增：types.ts / pipeline.ts / store.ts / overview.ts
server/utils/mcp/tools/workspace-task.ts 新增
server/utils/mcp/tools/index.ts         修改：注册
server/utils/mcp/instructions.ts        修改：任务协同协议
server/utils/mcp-server-instance.ts     修改：（如需）工具计数/日志
server/api/projects/                    新增：CRUD + overview
server/api/tasks/                       新增：CRUD + claim/conclude/decision/approval/history/trace/report
app/pages/projects/                     新增：列表 + 详情
app/pages/tasks/                        新增：全局任务板
app/components/tasks/                   新增：看板卡片 / 批红面板 / 决策链等
scripts/migrate-dsh-tasks-to-sqlite.ts  新增
test/tasks/ test/mcp/                   新增
docs/rfc/002-*.md                       本文档
```

---

## 12. RFC-003 前瞻适配（v1.1 修订，2026-12-22）

RFC-003（跨工具工作流引擎）规划完成后，对本方案做 4 处预留接口修订——**不改主方案结构，只在 M1/M2 实现时顺手带上**，避免 W 阶段被迫二次 schema 迁移：

### 12.1 `tasks.meta` JSON 扩展列（已并入 §3.1）

工作流 Stage 引用任务后，`meta: { runId, stageId, preferredTool }` 写此列；任务服务对 meta 内容不感知（透传存取），引擎自有类型守护。

### 12.2 TaskConclusion 增加 `source` 来源标记

```ts
interface TaskConclusion {
  // ...原有字段
  source?: 'agent' | 'engine' | 'human'   // 默认 'agent'；引擎代写结论标 'engine'
}
```

对应 RFC-003 §10 风险项「spawn 的 agent 不遵守 conclude SOP」：引擎代写结论后任务置 **review** 而非 done，UI 按 source 徽标区分。为此 `conclude`（MCP 与 REST 同步）增加可选参数 `status?: 'done' | 'review'`（默认 done，行为不变）。

### 12.3 任务事件总线（task-events）

RFC-002 原方案沿用插件版 `onTaskDone` 单一钩子；升级为统一事件发射器，工作流调度器的 DAG 放行与批红闸门都靠它驱动（RFC-003 §6「事件驱动、不轮询」的依赖项）：

```ts
// server/utils/task-service/events.ts
type TaskEvent =
  | { type: 'created';  projectId?; taskId; workspacePath }
  | { type: 'updated';  projectId?; taskId; field; }
  | { type: 'done';     projectId?; taskId }            // 含 conclude 与 status→done
  | { type: 'approval-resolved'; projectId?; taskId; approved: boolean; optionId? }  // 闸门放行信号
export function onTaskEvent(l: (e: TaskEvent) => void): () => void
```

要点：同步监听 + 异常隔离（沿用插件版钩子模式）；事件只含 ID 引用不含快照，消费方自查；**approval-resolved 是批红闸门的唯一放行通道**——REST 批红端点必须触发它。

### 12.4 `claim.owner` 自由文本语义确认

认领者 owner 保持自由文本（不加枚举/外键），工作流引擎以 `owner: "workflow-engine"` 认领即天然成立；结构化冲突响应对通道 A/B 一视同仁——此条为零改动确认项，写入实现规约防误改。

### 12.5 MCP instructions 预留章节位

任务协同协议章节（§4.2）控制在 ≤40 行，并在文末预留一行「工作流协同规约将在 workflow 工具上线时独立成章」——防止 RFC-003 上线时 instructions 膨胀失控需重构协议文件。
