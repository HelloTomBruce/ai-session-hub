# 工作流使用指南（Workflows）

工作流把**多阶段任务打包**为一个可编排的单元：阶段即任务、依赖自动翻译、闸门阶段完成后需人工批红放行下游。所有接入 session-hub MCP 的 agent 工具（Claude / Codex / Pi / DSH / …）共享同一张看板，按依赖自动接力。

## 创建工作流

对任意 agent 说「建一个工作流」，或直接调 MCP 工具：

```json
workflow(action: "create", workspacePath: "/path/to/project", name: "登录超时修复接力", stages: [
  { "id": "stage-1", "title": "定位并修复登录超时 bug", "priority": "P0" },
  { "id": "stage-2", "title": "补集成测试", "dependsOn": ["stage-1"], "gate": "approval" },
  { "id": "stage-3", "title": "更新 changelog 与文档", "dependsOn": ["stage-2"] }
])
```

- 阶段按拓扑序自动创建为**普通任务**，`dependsOn`（stage id）翻译为任务依赖
- 项目按会话 cwd 自动识别，无需手动创建
- `gate: "approval"` = 阶段完成后，下游阶段**自动挂起（blocked）**，直到你在看板批红放行

## 执行与接力（拉取模式）

阶段就绪（依赖全部完成）后会出现在 `get_ready_tasks` 中，任何在线 agent 可认领：

1. agent 调 `workspace_task` 的 `claim`（附 `platform` + `sessionId` 建立会话关联）
2. 干活
3. `conclude`（summary + deliverables + insights）→ 阶段完成 → 下游依赖满足 → 自动放行

**不需要轮询**：agent 在自然节奏中（开始时 / conclude 后顺势）查一次 `get_ready_tasks` 即可。

## 闸门批红

`gate: "approval"` 阶段完成后：

- 下游任务自动转 `blocked`，并在**批红审批 Tab**出现票拟卡片
- 由**人**在项目详情页点「放行」或「不放行」（agent 无法自批）
- 批准 → 下游自动恢复并进入就绪队列；驳回 → 保持 blocked，等 agent 重新规划

## 查看进展

```json
workflow(action: "status", workflowId: "wf-xxx")
```

或打开前端 **项目详情 → 工作流 Tab**：阶段竖线视图（就绪/等待批红/完成着色）、批红入口、完成度。

## 约束与说明

- 阶段任务就是普通任务：可以 `claim` / `conclude` / 留决策，一切操作走 `workspace_task`
- 闸门批红**只能由人完成**，agent 结构上不可自批
- 阶段任务被删除时该阶段标记为「悬空」，不影响其他阶段
- 通道 B（headless 执行器自动派发）已裁撤，如需无人值守另行立项
