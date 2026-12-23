# RFC 003：跨工具工作流引擎（Cross-Tool Workflow Engine）

- 状态：**Proposed（2026-12-22 提出，待评审；依赖 RFC-002 的项目/任务地基）**
- 提出：2026-12-22
- 影响面：新增 `server/utils/workflow-engine/` / 新增 MCP `workflow` 工具 / `server/api/workflows` / 前端工作流视图 / 任务服务扩展（artifact 契约）
- 前置依赖：RFC-002（tasks/projects 表、workspace_task MCP 工具、认领租约）已落地

---

## 1. 定位与一句话主张

> **让 Claude、Codex、Pi、OpenCode、DSH……这些互不相识的 agent 工具，在同一张任务板上接力完成同一个工作流——session-hub 是唯一的中立调度方。**

这是 session-hub 独有的差异化位置：市面上每个工具都有自己的编排（Claude 的 subagent、dsh 的 dispatch），但**没有一个中立层能让跨工具的 agent 互相交接工作**。session-hub 已经被所有工具作为 MCP 连接，又已经聚合了所有工具的会话——它天然是那个「看得见所有人」的调度台。

## 2. 两条驱动通道（关键架构判断）

引擎必须回答：**hub 是被动的 MCP server，怎么主动驱动 agent 干活？**答案是双通道，缺一不可：

```
┌────────────────────────────────────────────────────────────────┐
│                        工作流引擎                                │
│                                                                │
│  通道 A：拉取式（Pull）              通道 B：推 动式（Push）        │
│  ─────────────────────              ─────────────────────      │
│  已接入 MCP 的长驻 agent             hub 主动拉起 headless CLI     │
│  （DSH 会话、交互式终端里的          进程，产出即新会话            │
│   Claude Code 等）                  （pi run / claude -p /       │
│  通过 get_ready_tasks 轮询           codex exec / opencode run）  │
│  自主认领就绪任务                    由引擎 spawn、喂上下文包、      │
│  「任务板即回执」                    收 stdout/退出码             │
│                                                                │
│  ✔ 零新权限、天然安全               ✔ 真正无人值守自动化           │
│  ✔ 人类在场，随时可介入             ✔ 工具不需要主动连接 hub        │
│  ✘ 依赖 agent 遵守 SOP             ✘ 需要 headless 能力探测        │
└────────────────────────────────────────────────────────────────┘
```

- **通道 A（Pull）**：RFC-002 已铺好 90%——`get_ready_tasks` + 认领租约 + SOP 协议。引擎要做的只是**把「工作流中的下一个阶段」标注为就绪任务**，让任何在线 agent 顺手领走。这条通道是保底，永远可用。
- **通道 B（Push）**：本机探测到可用 CLI 时，引擎作为**执行器适配层**直接 spawn headless 进程。这是无人值守自动化的主力，也是新开发量的主体。
- 两通道共享同一套任务板状态机，**通道 B 失败的任务自动降级回通道 A**（放回就绪队列等在线 agent 认领）——这是整个系统的韧性来源。

> 本机实测（2026-12-22）：`pi 1.10.0`、`dsh 0.2.2-rc.5` 在 PATH；Claude/Codex 仅有配置目录无二进制。证实「能力探测 + 适配器注册」是唯一可行架构，绝不硬编码工具清单。

## 3. 核心概念模型

```
Workflow（工作流模板）
 ├─ name / description / projectId
 ├─ stages: Stage[]          ← DAG 拓扑（邻接表），非强制线性
 │    ├─ taskId → tasks 表中的任务（工作流不复制任务，只编排任务）
 │    ├─ dependsOn: stageIds
 │    ├─ preferredTool?: string        — 偏好执行器（"pi" / "claude" / 任意在线 agent）
 │    ├─ contextPack?: ContextPackSpec — 交接上下文的定制注入
 │    └─ gate?: "approval" | "manual"  — 人为闸门（批红 / 人工确认后才放行下游）
 └─ artifactContract?: {...}   ← 阶段间交付物契约（阶段 B 声明它消费阶段 A 的哪个 deliverable）

WorkflowRun（一次运行实例）
 ├─ workflowId / status: queued|running|paused|blocked|done|failed|cancelled
 ├─ stageRuns: [{ stageId, taskId, executor: {channel:"pull"|"push", tool, pid?}, 
 │               startedAt, finishedAt, sessionId?, attempt, lastError? }]
 ├─ startedAt / finishedAt
 └─ costBudget?: { maxTotalMinutes?, maxStageAttempts? }
```

设计原则：

1. **任务是一等公民，工作流只是编排视图**——Stage 直接引用 tasks 表的任务，所有状态机（认领/结单/审批）复用 RFC-002 语义，引擎不另造一套状态。
2. **交接即交付物契约**：阶段 B 的 ContextPack 自动包含其依赖阶段 conclusion 里的 `deliverables` 文件列表 + `insights`——这就是「接力」的实体。
3. **审批闸门复用批红**：`gate: "approval"` 阶段流转即 `request_approval`，任务转 blocked、工作流转 blocked，零成本挂起，**引擎不轮询**——批红完成事件（RFC-002 已有）作为放行信号。

## 4. 执行器适配层（通道 B 主体）

```
server/utils/workflow-engine/
  executors/
    executor-types.ts     # 接口契约
    executor-registry.ts  # 能力探测 + 注册 + 健康检查
    pi-executor.ts        # pi run（本机在册）
    dsh-executor.ts       # dsh（本机在册）
    claude-executor.ts    # claude -p（探测到才注册）
    codex-executor.ts     # codex exec（探测到才注册）
    generic-executor.ts   # 用户自定义命令模板（兜底逃生门）
  context-pack.ts         # 交接上下文打包
  scheduler.ts            # DAG 调度 + 并发闸门
  correlate.ts            # 会话回执关联
```

**接口契约**（对齐 AGENTS.md 插件哲学——接口 + duck typing）：

```ts
interface WorkflowExecutor {
  id: string                          // "pi" | "claude" | ...
  /** 能力探测：二进制在不在、版本、是否支持 headless */
  probe(): Promise<{ available: boolean; version?: string; reason?: string }>
  /** 执行一个阶段：喂 ContextPack，返回结构化回执 */
  run(stage: StageRun, pack: ContextPack, opts: {
    cwd: string; timeoutMs: number; onLog: (line: string) => void
  }): Promise<ExecutorReceipt>
}

interface ExecutorReceipt {
  ok: boolean
  exitCode?: number
  /** 自报的会话标识（agent 若遵守 SOP 会经 MCP claim 时上报；headless 下由执行器从
      输出/会话文件尾迹尽力提取，提取不到则由 correlate 启发式兜底） */
  sessionHint?: { platform: string; sessionId?: string }
  durationMs: number
  summaryLine?: string
}
```

**回执闭环关联**（correlate，关键难点）：headless 进程跑完后，hub 的会话插件会在下次同步时把新会话拉进 `sessions_cache`。关联策略按优先级：

1. agent 在 MCP `claim`/`conclude` 时自报 `platform + sessionId`（L1，SOP 已规约）
2. 执行器记录 `{tool, pid, cwd, startedAt}` 启动元数据 → 同步后按 **cwd 精确匹配 + 创建时间窗口（±5min）+ 平台匹配** 唯一命中则绑定（L2'，比 RFC-002 的纯 cwd 归属更精确）
3. 都失败 → 阶段标记 `sessionId 疑似未产出`，回执不阻塞流程但 UI 提示人工核对

## 5. 交接上下文包（ContextPack，接力协议的灵魂）

```
ContextPack = 项目简报（name/root_path/最新决策 top3）
            + 本阶段任务（title/description/优先级）
            + 依赖阶段产物（每个依赖的 conclusion.summary + deliverables 文件列表 + insights）
            + 相关记忆（recall_memories(cwd=项目路径, tech=…)，top 3-5 条 Gotcha/ADR）
            + 行为规约（完成后必须 conclude + 自报 platform/sessionId；需人拍板走 request_approval 然后退出）
```

- 组装为单一 Markdown prompt，头部携带 **DSH 数据围栏声明**（不可信内容标注），与 MCP data-fence 哲学一致——会话摘要里可能含注入内容，喂给下一个 agent 前必须围栏
- 相关记忆的注入量有硬上限（默认 ≤2000 字符），防上下文爆炸
- 这是**跨工具的通用语言**：不管下游是 pi 还是 Claude，收到的都是同一份结构化交接文档

## 6. 调度器（scheduler）

- **DAG 放行**：阶段的所有依赖 `done` 且 gate 通过 → 任务置回 `todo` 并写检查点 `stage.ready`（通道 A 侧立刻可见）；若有 preferredTool 且探测可用 → 进入通道 B 队列
- **并发闸门**：全局 `maxConcurrentPush`（默认 2）+ per-tool 上限（默认 1）+ per-project 上限；超出的排 FIFO
- **重试与降级**：headless 失败（非零退出/超时）→ attempt+1 重试（上限 2，指数退避）→ 耗尽则**降级通道 A**：任务保持就绪，引擎记 `stage.fallback-to-pull`，任何在线 agent 可认领
- **租约整合**：通道 B spawn 前引擎以 `owner: "workflow-engine"` 认领任务（lease = timeout×1.2），防通道 A 侧 agent 同时抢走；进程退出后引擎代为 conclude 或 release
- **挂起哲学**：全程无轮询循环——事件驱动（任务 done 事件 / 批红完成事件 / 进程退出事件），RFC-002 的 `onTaskDone` 监听器钩子模式直接复用

## 7. 成本与安全门禁（本地单机也不能裸奔）

| 门禁 | 默认值 | 说明 |
|---|---|---|
| 工作流总预算 | 无上限但必显式确认 | 启动 Run 前展示预计阶段数×工具，需用户确认 |
| 单阶段超时 | 30min | 超时 kill 进程树，attempt 语义生效 |
| headless 权限档位 | `read-only` / `workspace-write` / `full` | 映射各工具的沙箱参数（如 dsh 的 sandbox_permissions、claude -p 的 permission-mode）；默认 workspace-write |
| 人为闸门 | 每工作流 ≥1 推荐 | 里程碑处强制批红，防跑飞 |
| 日志留痕 | 全量 stdout 落 `HUB_HOME/logs/workflow-runs/` | 审计 + 翻车复盘 |

**红线**：引擎自身永远不执行代码、不直接写用户仓库文件——所有变更必须经由被 spawn 的 agent 工具自身完成，引擎只编排。这样权限模型与用户手动开 CLI 完全一致。

## 8. 对外接口

### MCP `workflow` 工具（agent 侧）

```
action: plan（由自然语言需求 + agent 拆好的任务生成 Workflow 草案，DAG 校验）
      | run（启动 Run；引擎立即返回 runId，异步推进——agent 不等待）
      | status / pause / resume / cancel
      | list（本项目的运行历史）
      | add_stage / remove_stage（运行前/暂停时改 DAG）
```

注意：`workflow.run` 是**敏感操作**，agent 发起时引擎先置 Run 为 `pending-confirm`，走与 request_approval 同款的批红确认后才真正 spawn——agent 不能自行点火。

### REST（前端）

```
POST /api/workflows                 创建/保存模板
POST /api/workflows/:id/run         启动（人工启动免二次确认）
GET  /api/workflows/:id/runs        运行列表与阶段状态
POST /api/runs/:rid/pause|resume|cancel
GET  /api/runs/:rid/logs            实时日志（SSE）
GET  /api/executors                 执行器探测结果（哪些工具可用、什么档位）
```

### 前端

- `/projects/[id]` 页新增「工作流」Tab：DAG 可视化（节点=任务卡，着色=状态，边=依赖），运行中的节点显示执行器徽标（pi/claude/拉取模式）+ 实时日志抽屉
- 全局 `/workflows`：模板库 + 运行历史
- 批红闸门到达时，在项目页与运行页同时高亮（复用 RFC-002 批红面板）

## 9. 里程碑拆分

| 阶段 | 内容 | 验收标准 |
|---|---|---|
| **W1 通道 A 打磨** | 阶段就绪标注、gate→批红联动、done 事件驱动 DAG 放行 | 纯靠在线 agent 拉取接力跑通一个 3 阶段工作流（零 headless） |
| **W2 执行器框架** | Executor 接口 + 探测注册 + pi/dsh 适配器 + ContextPack + correlate L2' | `pi` headless 跑通单阶段，会话自动回链 |
| **W3 调度器** | 并发闸门/重试/降级/租约整合/日志落盘 | 通道 B 失败自动降级通道 A 的演练通过 |
| **W4 MCP + REST + 确认流** | workflow 工具全 action、pending-confirm 批红、executors 探测接口 | agent 发起 run 需人批红后才 spawn |
| **W5 前端** | DAG 可视化 + 日志抽屉 + 工作流 Tab | 项目页看到端到端接力 |
| **W6 打磨** | claude/codex 适配器（有机器装了再验）、成本统计、文档（README/AGENTS） | 多工具混编工作流实战 1 例 |

W1 单独成里程碑是刻意的：**通道 A 不依赖任何 headless 能力，先证明编排语义正确**，W2 起才引入进程管理复杂度。

## 10. 风险与开放问题

| 风险 | 应对 |
|---|---|
| 各工具 headless 参数漂移（版本升级改 flag） | 适配器自带 probe 预检 + generic-executor 让用户自定义命令模板逃生 |
| 会话回执关联命中错误会话 | 关联必须「唯一命中」，多命中即标记人工核对，宁缺毋错 |
| 无人值守成本失控 | 默认 gate 推荐 + 总预算显式确认 + per-tool 并发=1 起步 |
| spawn 的 agent 不遵守 conclude SOP | 引擎在进程退出后检查任务状态：未 conclude 则按 stdout 尾部摘要代写一条 `engine-crafted` 结论（标注来源）并置 review 而非 done |
| 与 dsh-workspace-tasks 插件的 dispatch 概念撞车 | 分工明确：dsh 插件 dispatch 只管 DSH 宿主内派发；本引擎是跨工具中立层，dsh 只是一个可探测的执行器之一 |
| SQLite 单写者 vs 长驻 headless 进程并发写任务 | 所有写经 task-service 事务 + WAL；headless agent 走 MCP（不同连接）写，busy_timeout 兜底——RFC-002 §4.3 已覆盖 |

## 11. 与既有资产的复用清单

- 任务状态机/认领租约/批红/检查点 → RFC-002 全量复用，引擎零新状态机
- `onTaskDone` 事件钩子模式 → 调度器事件驱动的基础
- recall_memories / data-fence / secret-guard → ContextPack 组装与围栏
- 会话聚合（sessions_cache + cwd）→ 回执关联与项目视图
- MCP 双通道基建（streamable/SSE + instructions）→ workflow 工具即插即用

---

## 12. W1 详细设计（实现级，2026-12-23 补）

> 范围：通道 A（纯拉取，零 headless）。验收标准——**仅靠在线 agent 拉取接力，跑通一个 3 阶段工作流**。
> 本章达到 RFC-002 §3/§4 的实现级粒度，W2/W3（执行器/correlate）的等粒度设计在 W1 交付后补。

### 12.1 核心设计决策：DAG 放行不引入新状态机

`isTaskReady`（RFC-002 依赖判定：前置全部 done 且未被他锁）**本身就是通道 A 的放行语义**。工作流阶段 = 普通任务 + `dependsOn` 边，下游任务的「未放行」表达就是依赖未满足——不出现在 `get_ready_tasks`，任何 agent 都拿不到它。引擎在通道 A 只做两件新增的事：

1. **打包持久化**：把「一组任务 + 依赖边 + 闸门」注册为 workflow（可查、可视化、可复用）
2. **闸门联动**：`gate: "approval"` 的阶段完成后，自动对下游任务发起票拟（blocked 挂起），批红批准才恢复→下游依赖满足→放行

**W1 明确不做**：`workflow_runs` 表（Run 语义 = 由各阶段任务状态推导，Run 持久化/attempt/pid 属于 W2 通道 B 的进程管理需求）；`tasks.meta` 反向引用（W2 接入执行器时才写入）；DAG SVG 可视化（W5，W1 用只读阶段列表 Tab）。

### 12.2 存储 DDL（SCHEMA_VERSION 18）

```sql
CREATE TABLE IF NOT EXISTS workflows (
  id          TEXT PRIMARY KEY,        -- wf-<sha256(project_id+name+ts)[:8]>
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT DEFAULT '',
  stages      TEXT NOT NULL,           -- JSON，见下方结构
  status      TEXT NOT NULL DEFAULT 'active',   -- active | done | archived
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workflows_project ON workflows(project_id);
```

stages JSON 结构（自包含，任务 ID 创建后回填）：

```ts
interface WorkflowStage {
  id: string              // stage-1, stage-2…
  taskId?: string         // 引擎创建任务后回填（导入已有任务的工作流直接带）
  title: string           // 下游任务的标题
  description?: string
  priority?: 'P0' | 'P1' | 'P2'
  dependsOn: string[]     // 前驱 stage id（建任务时翻译成 task dependsOn）
  gate?: 'approval'       // 阶段完成后对下游任务自动票拟；缺省无闸门
}
```

幂等迁移：`migrateV18(db)` 仅确保版本戳推进（CREATE_SCHEMA_SQL IF NOT EXISTS 兜底），与 v16 同模式。

### 12.3 模块与文件面

```
server/utils/workflow-service/
  types.ts        # Workflow / WorkflowStage 类型
  store.ts        # workflows 表 CRUD + stage→task 建立事务
  gates.ts        # 闸门联动监听器（唯一的新逻辑）
server/api/workflows/
  index.post.ts   # 创建工作流（建任务 + 闸门登记）
  index.get.ts    # 项目工作流列表（含每阶段实时状态）
  [id].get.ts     # 单工作流 DAG 状态视图
  [id].delete.ts  # 删除（仅删 workflow 记录，任务保留）
server/utils/mcp/tools/workflow.ts   # W1 版 MCP 工具（create/status/list）
app/pages/projects/[id].vue          # 新增「工作流」只读 Tab
server/plugins/workflow-gates.ts     # nitro 插件：启动时注册闸门监听器
```

新建 `server/plugins/` 目录（nitro 插件机制，仓库首次使用）：启动时调用 `gates.register()`，把监听器挂进 task-service 事件总线——**这解决了「监听器只活在测试/调用方进程」的问题**，dev server 与 .output 生产进程各自持有常驻监听器。

### 12.4 闸门联动逻辑（gates.ts，唯一的新状态逻辑）

```
onTaskEvent({ type: 'done', taskId }):
  1. 查 workflows WHERE stages 含 taskId 且 status='active'
  2. 对该 stage 的每个直接下游 stage：
     a. 若 stage.gate !== 'approval' → 无动作（依赖 done 后 isTaskReady 自动放行）
     b. 若 gate === 'approval'：
        - 对下游 stage.taskId 调 requestApproval(
            title: `闸门：${已完成任务标题} 是否放行「${下游任务标题}」`,
            options: ['放行', '不放行，需调整'],
            actor: 'workflow-engine')
        - 下游任务 → blocked（RFC-002 既有语义），pending 去重防重复票拟
  3. 若工作流全部 stage 任务 done → workflow.status = 'done'

onTaskEvent({ type: 'deleted', taskId }):
  workflow.status 不变；stages 中对应 stage 标记 dangling（status 视图显示「任务已删除」）
```

依赖既有语义（零新代码）：批准 → `approval-resolved` → 任务恢复 resumeStatus → 下游依赖 done → `isTaskReady` 放行；驳回 → 任务保持 blocked，agent 重新规划 → 重新 conclude → 再次触发 done 事件 → 再票拟（`pending-exists` 去重保证不会叠加）。

**防抖**：done 事件可能在 agent 手动置 done 和 conclude 时各发一次——`requestApproval` 的 pending 去重 + 「票拟已存在则跳过」即天然防抖，无需额外去抖层。

### 12.5 接口契约

**MCP `workflow` 工具（W1 版，3 个 action）**：

| action | 参数 | 行为 |
|---|---|---|
| `create` | projectId/workspacePath, name, stages[]（title/description/priority/dependsOn/gate） | 批量建任务（拓扑序）+ 建 workflow + stages 回填 taskId；响应返回 workflowId + 各 taskId |
| `status` | workflowId | DAG 状态视图：每 stage {title, taskId, taskStatus, ready, blockedByApproval} |
| `list` | projectId | 项目工作流列表 + 总体进度 |

**REST**：同构三端点 + DELETE。批红仍走既有 `/api/tasks/:id/approval/:aid/resolve`（零新批红代码）。

**创建即任务的依赖翻译**：stage.dependsOn 是 stage id，创建时按拓扑序建任务（前驱先建拿到 taskId），下游任务 `dependsOn = [前驱 taskId...]`——任务板的依赖判定、报告、历史全部原生复用。

### 12.6 测试计划

- `test/workflow/store.test.ts`：创建（拓扑序建任务/依赖翻译/回填）、状态视图（ready/blocked 判定）、全 done → workflow done
- `test/workflow/gates.test.ts`（核心）：3 阶段链 + gate2=approval：
  1. stage1 conclude → 断言 stage2 收到票拟且 blocked、stage3 仍依赖未满足
  2. 批红批准 → 断言 stage2 恢复 in_progress/todo、进入就绪
  3. stage2 conclude → stage3 无 gate → 直接就绪
  4. 驳回路径：stage2 重新 conclude（防抖：二次票拟不叠加）
  5. 删除任务 → deleted 事件 → 视图 dangling
- 事件监听器经 events.ts 直连测试（不经 nitro 插件——插件仅是运行时注册壳）

### 12.7 验收脚本（3 阶段接力演示）

```
需求 → agent 调 workflow.create：
  stage-1 「设计上下文包格式」（无依赖）
  stage-2 「实现打包器」（dependsOn: stage-1, gate: approval）
  stage-3 「写集成测试」（dependsOn: stage-2）
→ agent A 认领 stage-1，conclude
→ 事件触发 gate：stage-2 blocked，前端批红审批 Tab 出现闸门票拟
→ 人批准 → stage-2 就绪 → agent B（可以是另一个工具）认领、conclude
→ stage-3 自动就绪 → agent C 认领完成
→ workflow.status = done，status 视图全程可查
全程零 headless、零新状态机代码。
```

### 12.8 W1 明确的遗留移交

| 项 | 移交给 |
|---|---|
| workflow_runs 持久化（attempt/executor/pid/日志路径） | W2（通道 B 进程管理引入时） |
| tasks.meta 写 runId/stageId | W2 |
| workflow.pause/resume/cancel | W3（调度器存在后才有语义） |
| DAG SVG 可视化 | W5 |
