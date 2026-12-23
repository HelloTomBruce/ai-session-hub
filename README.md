# AI Session Hub 🚀

<div align="center">

**本地优先的多源 AI 编码会话聚合、全文检索与跨工具记忆中枢**

[![TypeScript](https://img.shields.io/badge/TypeScript-6.0+-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Nuxt](https://img.shields.io/badge/Nuxt-4.x-00DC82?logo=nuxt&logoColor=white)](https://nuxt.com/)
[![Nuxt UI](https://img.shields.io/badge/Nuxt_UI-v4-00DC82?logo=nuxt&labelColor=020420)](https://ui.nuxt.com)
[![SQLite FTS5](https://img.shields.io/badge/SQLite-FTS5_Fulltext-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/fts5.html)
[![MCP](https://img.shields.io/badge/MCP-Streamable_HTTP_Supported-9B51E0)](https://modelcontextprotocol.io/)

[功能特性](#-核心功能特性) • [记忆与召回体系](#-记忆与召回体系) • [插件生态](#-插件化架构与生态) • [快速开始](#-快速开始) • [配置与运维](#-配置与运维) • [安全边界](#-本地访问与安全边界) • [声明式零代码扩展](#-接入自定义-agent零代码) • [MCP 服务](#-内置-mcp-服务)

</div>

---

## 🌟 项目简介

随着日常开发中引入多种 AI Coding Agent（如 **Claude Code**, **Pi CLI**, **OpenCode**, **Codex**, **AGY / Antigravity**, **WorkBuddy**, **ZCode**, **DeepSeek Harness** 等），开发者往往面临会话割裂、历史知识难以检索、方案决策分散、换个工具就记不住踩过的坑等痛点。

**AI Session Hub** 是一个本地优先的 **AI 编码会话记忆中枢**：
- **多源会话聚合**：统一接入各 Agent 会话，提供浏览、编辑、标签与批量导出能力；
- **全库全文检索**：**SQLite FTS5 + 中英文智能分词**，毫秒级定位跨工具的对话、思维链与代码修改轨迹；
- **跨工具记忆图谱**：ADR / Gotcha / Pattern / Milestone 沉淀在本机 SQLite（`memories` + `memory_edges`），支持草稿确认、置信度校准、去重与 SUPERSEDES 演进、来源溯源与多信号召回（可选语义向量）；
- **知识资产中心**：知识金库已统一到记忆图谱，支持检索、详情与 Markdown 导出；
- **内置 MCP 服务端**：Streamable HTTP（推荐；旧版 SSE 已弃用），把记忆回供给 Claude Code、Codex、OpenCode、Pi、Cursor 等所有 Agent；
- **插件化架构**：Monorepo npm 插件 + 声明式零代码接入；
- **可选效能诊断**：默认回落确定性规则引擎；配置模型后自动走 LLM 深度诊断，设置页「模型总开关」运行时控制。

---

## 🎯 核心功能特性

### 1. 🗂️ 多源会话统一管理
- **多平台无缝聚合**：统一接入 Pi、Claude Code、OpenCode、Codex、AGY、WorkBuddy、ZCode、DeepSeek Harness (DSH) 等平台会话。
- **动态配置驱动**：顶部平台 Tab、统计卡片与会话徽章完全根据插件的启用状态与元数据动态渲染。
- **会话批量操作**：支持按平台快速筛选、多选批量删除、批量打标签、批量导出为 JSON 或 Markdown 格式；会话列表支持服务端分页。
- **标题智能提取**：支持智能识别 Agent 自动生成的 AI 标题（如 Claude `ai-title`）与自定义重命名。

### 2. 🔍 全库智能全文检索 (FTS5 + 中英文分词)
- **毫秒级跨端检索**：支持对海量会话内容、思考过程（Thinking）、工具调用入参与返回结果、工作目录及标签进行多维全文搜索。
- **智能分词与高亮**：基于 `Intl.Segmenter` 实现高质量中英文混合分词，关键词智能黄色高亮显示；支持按平台、角色、工作目录、标签与时间范围过滤。
- **双视图随心切换**：
  - **按会话聚合 (Group by Session)**：展示每个匹配会话下的命中间隙与匹配次数，便于快速理清上下文。
  - **全部平铺 (Flat Message List)**：逐条查看命中消息并支持一键精准锚点定位。

### 3. 🧠 跨工具记忆图谱与知识沉淀 (Memory Graph)
- **本地 SQLite 记忆图谱**：`memories`（标题、摘要、正文、标签、实体 JSON 列、置信度、状态、来源溯源）+ `memory_edges`（SUPERSEDES 演进链）+ `memory_embeddings`（可选向量）。schema v13 起运行时不再依赖 Grafeo。
- **四种知识类型**：ADR / Gotcha / Pattern / Milestone。知识库（Knowledge Vault）与记忆图谱已统一，金库视图只是记忆图谱按四种类型的过滤；遗留 `knowledge_vault` 表已在 schema v14 退役（DROP）。
- **draft-first 质量门**：自动收割 / LLM 抽取默认产出 `draft` 草稿，不进召回池；在「记忆」页人工确认后才晋升 `confirmed` 并进入召回。草稿不得降级覆盖已确认记忆。
- **置信度与去重**：置信度由内容密度 + 硬证据（代码片段 / 会话溯源）推导——空壳封顶 60，无硬证据封顶 88，90+ 需硬证据；同源会话 / 同标题 / 语义近似去重，内容演进自动建 `SUPERSEDES` 链并让旧版退出召回。
- **来源溯源**：`sourceMeta.sessionId/platform` 绑定来源会话；内置存量溯源回填脚本。`PUT /api/memory/:id` 支持按 id 原地更新（迁移 / 回填 / 置信度校准脚本使用，绕过自动去重，避免同会话多条记忆互相覆盖）。
- **多信号召回**：词面覆盖 + 置信度 + 时效 + 使用反馈 + 技术栈匹配，可选语义向量；默认 `HUB_EMBEDDING=off`，可切换本地 Ollama 或 OpenAI 兼容端点；权重可由 `HUB_RECALL_WEIGHTS` 覆盖。
- **可视化与知识资产页**：`/memory` 展示记忆列表、草稿确认与实体关系图谱；`/knowledge` 统一展示金库四类型并支持 Markdown 导出（原生 Markdown 记忆与旧三节结构化条目都能正常展示）。

### 4. 📚 知识提炼与 ADR 架构资产归档 (Distill & Harvest)
- **Map-Reduce 跨会话提炼**：多选历史会话后流式生成综合复盘报告（完成工作、关键技术决策、排坑避坑要点、未竟待办）。
- **结构化 ADR 架构决策提炼**：自动识别技术选型、上下文与后果，支持一键批量归档至「知识资产库」；归档内容进入统一记忆图谱。
- **自动收割候选草稿**：`hub harvest` / 自动收割的产物是候选草稿，确认后进入召回池（`draft-first`，避免自动生成的低质量内容污染召回）。
- **知识资产中心**：集中检索已沉淀的 ADR / Gotcha / Pattern / Milestone，支持 Markdown 全量导出。

### 5. 🩺 AI 会话效能诊断（可选，默认关闭）
- LLM 深度诊断：配置模型（设置 → 模型）后，`/api/sessions/:id/diagnose*` 与 `/evaluate*` 调用 LLM 生成评分报告（S / A / B / C 评级 + 摩擦事件 + 处方建议）；未配置或关闭「模型总开关」时自动回落确定性规则引擎（同一评分口径，零 LLM 成本）。
- 开启后支持多类 LLM Provider（OpenAI / Anthropic / Gemini / OpenAI 兼容端点），设置页可先做连通性自检，报告本地持久化。
- 「设置 → 模型 → 模型总开关」运行时控制全部 LLM 功能（诊断 / 评估 / 收割抽取 / 蒸馏），关闭时自动收割仍以确定性启发式质量门生成候选草稿。

### 6. 📋 跨工具工作流与任务看板
- **共享任务看板**：`workspace_task` MCP 工具让所有接入的 agent 工具在同一个看板上创建、认领、交接任务（认领租约防冲突、结构化冲突响应）。
- **工作流编排**：`workflow` MCP 工具把多阶段任务打包为工作流——阶段即任务、依赖自动翻译、`gate` 闸门阶段完成后需人工批红放行下游；阶段就绪后由在线 agent 拉取接力（通道 B headless 执行器已裁撤，纯任务规划语义）。
- **任务卡片化**：任务以卡片网格展示，卡片悬停直接编辑（独立弹窗：标题/描述/状态/优先级/标签/负责人）与删除（二次确认），详情抽屉展示完整决策链与过程时间线。
- **项目维度聚合**：任务、会话、决策按项目聚合，项目详情页直观展示进展、批红待办与决策链。使用指南见 [docs/guides/workflows.md](./docs/guides/workflows.md)。

### 7. 🔌 内置 MCP 服务端（Streamable HTTP 推荐，SSE 已弃用）
- 内置 `/api/mcp/streamable` 端点（Streamable HTTP，推荐），支持 Model Context Protocol (MCP) 标准协议。
- `/api/mcp/sse`（旧版 SSE）**已弃用**：保留兼容但响应头带 `Deprecation` / `Sunset: 2027-06-30` / `Link: rel="successor-version"`；新客户端一律接 Streamable HTTP。
- 内置工具覆盖记忆召回/写入/反馈（`recall_memories`、`save_memory`、`get_memory`、`rate_memory`、`search_memory_graph`、`capture_session_insight`）、知识库（`search_knowledge_vault`、`get_project_adrs`、`distill_knowledge`）、会话检索（`search_sessions_fts`、`get_session_details`、`list_sessions`）与系统状态（`get_hub_stats`、`evaluate_session_value`）。
- OpenCode、AGY、Claude Code、Codex、Cursor 等现代客户端使用 Streamable HTTP 地址；仅支持旧版 SSE 的客户端（如 Pi）请尽快迁移，Sunset 后该端点可能移除。
- 可在 Claude Code、Cursor、AGY、OpenCode 等工具中直接配置 Session Hub 作为 MCP 服务器，实现跨 Agent 知识联动。


---

## 🧠 记忆与召回体系

Session Hub 把「原始会话」与「长期记忆」分成两层：会话进入 SQLite 缓存与 FTS5 索引，记忆由提炼/收割进入记忆图谱，再回供给各 Agent：

```text
多源 Agent 会话 ──> sessions_cache / messages_cache / fts_messages
                         │
                         ▼  LLM 提炼 / 自动收割 / 手工沉淀
                  memories (draft) ──确认──> memories (confirmed)
                         │                       │
                         │ 同源会话/同标题/语义去重 + SUPERSEDES 演进
                         ▼                       ▼
                  memories / memory_edges   recall（MCP / REST / CLI / UI）
```

### 写入与质量规则
- **统一写入入口**：`saveMemoryWithDedup` 负责去重与演进；实体（projects / techConcepts / problems / snippets）折叠为 `memories.*_json`，SUPERSEDES 关系存 `memory_edges`，节点写入与边重建在同一事务完成。
- **draft-first**：自动收割与 LLM 抽取默认生成 `draft` 草稿（不参与召回）；草稿命中已确认记忆时返回 `draft-skipped`，不会降级覆盖或借演进挤出 confirmed 记忆。在「记忆」页确认后晋升 `confirmed`。
- **去重与演进**：同源会话（`sessionId + platform`）与同类型同标题命中时原地更新；内容差异较大时新建节点并建 `SUPERSEDES` 链，被覆盖的旧版退出召回；同类型语义相似度 ≥ 0.9 的「换标题重复」会被拦截并返回既有记忆。
- **置信度**：由内容密度 + 硬证据（代码片段 / 会话溯源）推导——空壳内容封顶 60、无硬证据封顶 88、90+ 需硬证据；调用方显式传入的置信度同样受顶棚约束（证据降分可保留更低值）。
- **溯源**：`sourceMeta.sessionId/platform` 绑定来源会话；存量无溯源记忆可用回填脚本反查候选会话，人工确认后再回写。
- **删除级联**：删除记忆同时清理 `memory_edges` 双向边与 `memory_embeddings` 向量，并返回是否真正命中。

### 召回与排序
- **候选池**：最多 500 条；自动排除 `draft` 与被 `SUPERSEDES` 覆盖的旧记忆；支持 `type` / `cwd` / `tech` / `query` / `limit` / `source` 参数。
- **多信号融合**：默认权重 `cosine 0.45 / lexical 0.25 / engagement 0.10 / freshness 0.10 / confidence 0.10`，技术栈匹配额外加成 0.15；任意键可用 `HUB_RECALL_WEIGHTS`（JSON）覆盖，非法配置回退默认值。
- **词面 + 可选语义**：`Intl.Segmenter` 中英分词与标题命中加成；默认 `HUB_EMBEDDING=off`（零外部依赖），可切本地 `ollama`（推荐）或 `openai` 兼容端点；单次 embedding 请求 10 秒超时，向量读取按模型与维度过滤（换模型后旧向量自动失效），内容变更但重嵌失败会清理旧向量。
- **使用反馈**：`recallMemories` 记录召回命中、`getMemory` 记录实际拉取，`rate_memory` / `get_hub_stats` 提供反馈与统计。

### 常用记忆 API

| 端点 | 作用 |
| :--- | :--- |
| `GET /api/memory` | 列表 / 关键词 / 类型 / 项目 / 技术栈过滤与分页 |
| `POST /api/memory` | 统一去重写入（`created` / `updated-session` / `updated-title` / `superseded` / `semantic-duplicate` / `draft-skipped`） |
| `PUT /api/memory/:id` | 按 id 精确写入，绕过去重（迁移、回填、校准脚本专用） |
| `GET/DELETE /api/memory/:id` | 读取完整记忆 / 删除记忆（级联边与向量） |
| `POST /api/memory/:id/confirm` | 草稿晋升为 confirmed |
| `POST /api/memory/recall` | 多信号召回（MCP `recall_memories` 同源） |
| `GET /api/memory/graph` / `GET /api/memory/meta` | 图谱可视化数据 / 类型、项目、技术栈聚合 |
| `GET /api/knowledge` / `GET /api/knowledge/:id` | 知识资产库门面（金库四类型统一读记忆图谱） |
| `GET /api/knowledge/export` | 导出 Markdown 知识包 |

---

## 📦 插件化架构与生态

项目基于 **pnpm workspace monorepo** 架构，将核心规范与各个 Agent 适配器完全解耦为独立的 npm 插件包：

```
session-hub/
├── packages/
│   ├── core/                  # 插件接口契约与统一数据类型
│   ├── analyzer/              # 评估/分析纯逻辑（无宿主 IO）
│   ├── llm/                   # LLM 客户端抽象
│   ├── plugin-pi/             # Pi CLI 插件（兼容新版嵌套 session.jsonl 布局）
│   ├── plugin-claude/         # Claude Code 插件
│   ├── plugin-opencode/       # OpenCode CLI 插件
│   ├── plugin-codex/          # Codex App 插件
│   ├── plugin-agy/            # Antigravity (AGY) 插件
│   ├── plugin-workbuddy/      # WorkBuddy 插件
│   ├── plugin-zcode/          # ZCode 桌面端与 CLI 插件
│   └── plugin-dsh/            # DeepSeek Harness (DSH) 插件
├── app/                       # Nuxt 4 前端界面与交互层
├── server/                    # Nitro 后端引擎、PluginManager、SQLite 存储与记忆服务
├── scripts/                   # 运维/迁移/校准脚本
├── test/                      # node:test 测试（HUB_HOME 隔离）
└── pnpm-workspace.yaml
```

### 插件包一览

| 插件包 | 目标平台 | 数据格式 | 说明 |
| :--- | :--- | :--- | :--- |
| **`@session-hub/core`** | 基础核心 | - | 插件 Manifest、统一会话类型与生命周期接口 |
| **`@session-hub/plugin-pi`** | Pi CLI | JSONL | 支持树状分支会话、Thinking 与 Skill 解析；兼容新版嵌套 `session.jsonl` 布局并排除 subagent 转录文件 |
| **`@session-hub/plugin-claude`** | Claude Code | JSONL | 智能识别 `ai-title`、复合 Content 块与工具调用 |
| **`@session-hub/plugin-opencode`** | OpenCode CLI | SQLite | 自动解析多项目 Worktree、Part 消息与工具执行 |
| **`@session-hub/plugin-codex`** | Codex App | SQLite / Rollout | 高性能解析 Thread 会话与 Rollout 日志 |
| **`@session-hub/plugin-agy`** | AGY CLI | JSONL | 深度解析 Brain 轨迹、Prompt 交互与工具流 |
| **`@session-hub/plugin-workbuddy`**| WorkBuddy | SQLite | 企业级工作助手本地会话解析 |
| **`@session-hub/plugin-zcode`**    | ZCode | SQLite | 智谱 ZCode 桌面端与 CLI 智能体任务与思考链会话解析 |
| **`@session-hub/plugin-dsh`**      | DeepSeek Harness (dsh) | zstd JSONL | DeepSeek 官方编码 CLI 事件流会话、思维链与工具调用解析（多版本日志兼容） |

---

## 🛠️ 接入自定义 Agent（零代码）

除了安装 npm 插件包外，Session Hub 支持通过声明式 JSON 配置接入任意工具。只需在 `~/.session-hub/plugins/` 放置一个 JSON 配置文件即可自动识别！

### 示例 1：JSONL 类型工具 (`~/.session-hub/plugins/my-agent.json`)
```json
{
  "id": "my-agent",
  "name": "My Agent CLI",
  "category": "cli",
  "icon": "i-lucide-terminal",
  "description": "自定义终端 Agent",
  "type": "template-jsonl",
  "baseDir": "~/.my-agent/sessions",
  "filePattern": "*.jsonl",
  "roleField": "role",
  "contentField": "content",
  "titleField": "title"
}
```

### 示例 2：SQLite 类型工具 (`~/.session-hub/plugins/my-sqlite-tool.json`)
```json
{
  "id": "my-tool",
  "name": "My SQLite App",
  "category": "app",
  "icon": "i-lucide-database",
  "description": "自定义 SQLite 架构开发工具",
  "type": "template-sqlite",
  "dbPath": "~/.my-app/data.db",
  "sessionsTable": "conversations",
  "idColumn": "id",
  "titleColumn": "title",
  "updatedAtColumn": "updated_at"
}
```

### 💡 插件图标（Icon）规范与查询
Session Hub 采用 Iconify 图标系统（Nuxt UI 内置）。编写插件时，在 `icon` 字段填入符合规范的图标名称：
- **通用图形（Lucide）**：`i-lucide-<name>`，如 `i-lucide-terminal`、`i-lucide-bot`、`i-lucide-code-2`、`i-lucide-sparkles`、`i-lucide-database`、`i-lucide-cpu`
- **品牌与工具 Logo（Simple Icons）**：`i-simple-icons-<brand>`，如 `i-simple-icons-anthropic`、`i-simple-icons-openai`、`i-simple-icons-github`
- **在线查找图标**：可访问 [Icônes (icones.js.org)](https://icones.js.org/) 或 [Lucide Icons (lucide.dev)](https://lucide.dev/icons) 搜索，复制图标名称并加上 `i-` 前缀即可。

进入系统后点击导航栏右上角 **「插件」** 按钮，点击「重新扫描」即可立即启用并出现在会话列表顶部！

---

## 🚀 快速开始

### 前置要求
- Node.js >= 20.19.0（Nuxt 4 要求，CI 矩阵使用 Node 22）
- pnpm >= 9.0.0

### 方式一：npm 安装（推荐给普通用户）

无需克隆仓库，直接全局安装预构建包（内置多平台原生二进制，安装时自动适配当前平台）：

```bash
npm install -g session-hub
session-hub          # 启动服务，默认 http://127.0.0.1:3877（仅本机可访问）
```

- 数据目录默认 `~/.session-hub`，可用 `HUB_HOME`（绝对路径）覆盖；记忆与会话缓存统一存于 `session-hub.db`（SQLite schema v13），运行时不再依赖 Grafeo
- 监听地址：开发模式用 `HUB_HOST`，生产启动/全局命令用 `HOST`；端口用 `PORT`（默认 3877）。跨出本机必须同时配 `HUB_TOKEN`（见「本地访问与安全边界」）
- 伴随 CLI：`hub gotcha [关键词]` / `hub recall` / `hub search` / `hub harvest` / `hub status`；`hub harvest` 生成的是候选草稿，需在「记忆」页确认后进入召回
- 环境变量与可选能力（语义向量、诊断开关）见下方「配置与运维」与包内 `.env.example`
- 从旧版本（Grafeo 记忆库）升级：首次启动自动把 SQLite schema 升到 v13；`memory.grafeo` 仅作为历史归档保留，可用迁移脚本导入（见「配置与运维」）

### 方式二：从源码运行（面向开发者）

1. **克隆项目并安装依赖**
   ```bash
   git clone https://github.com/your-org/session-hub.git
   cd session-hub
   pnpm install
   ```

2. **编译核心与插件包**
   ```bash
   pnpm --filter @session-hub/* build
   ```

3. **启动开发服务器**
   ```bash
   pnpm dev
   ```
   访问 `http://localhost:3877` 即可开始使用。

4. **构建并启动生产版本**
   ```bash
   pnpm build
   pnpm start          # 默认 http://127.0.0.1:3877（HOST / PORT 可覆盖）
   ```

---

## ⚙️ 配置与运维

### 常用环境变量

| 变量 | 默认 | 说明 |
| :--- | :--- | :--- |
| `HUB_HOME` | `~/.session-hub` | 数据目录（绝对路径，不展开 `~`）；测试与演示建议指向临时目录隔离 |
| `HUB_HOST` | `127.0.0.1` | 开发模式（`pnpm dev`）监听地址；生产启动/全局 `session-hub` 读取 `HOST` / `PORT` |
| `HOST` / `PORT` | `127.0.0.1` / `3877` | 生产启动与全局安装后的监听地址 / 端口 |
| `HUB_TOKEN` | 空 | 非本机访问凭证；留空仅允许本机回环访问，跨出本机必须设置 |
| `HUB_TRUST_PROXY` | `0` | 信任 `x-forwarded-for`（仅可信反代后开启；可被伪造） |
| `HUB_EMBEDDING` | `off` | 语义向量 provider：`off` / `ollama` / `openai`（OpenAI 兼容端点） |
| `HUB_EMBEDDING_URL` / `_MODEL` / `_API_KEY` | — | embedding 端点、模型（默认 `bge-m3`）与 API Key |
| `HUB_RECALL_WEIGHTS` | `cosine .45 / lexical .25 / engagement .10 / freshness .10 / confidence .10` | 召回权重 JSON，可只覆盖部分键 |

完整样例见 [`.env.example`](.env.example)。

### 存量数据迁移与校准脚本（默认 dry-run，写入须显式确认）

```bash
# 1) 历史 Grafeo 归档 → SQLite memories（读取 memory.grafeo；无需服务运行）
node --import tsx scripts/migrate-grafeo-to-sqlite.ts        # dry-run 报告
APPLY=1 node --import tsx scripts/migrate-grafeo-to-sqlite.ts

# 2) 存量记忆置信度校准（APPLY 需服务运行）
node --import tsx scripts/recalibrate-confidence.ts          # dry-run 分布报告
APPLY=1 node --import tsx scripts/recalibrate-confidence.ts

# 3) 存量记忆溯源回填（标题反查候选会话，人工确认后按映射回写）
node --import tsx scripts/backfill-source-meta.ts            # dry-run 候选报告
PAIRS=pairs.json node --import tsx scripts/backfill-source-meta.ts
```

- 所有脚本遵守 `HUB_HOME`；`APPLY=1` 的写入走运行中服务的 `PUT /api/memory/:id`（按 id 原地写入，绕过去重，避免同会话多条记忆互相覆盖）；dry-run 不发送写请求。
- `scripts/migrate-grafeo-to-sqlite.ts` 依赖 `@grafeo-db/js`（仅作为 devDependency 供归档迁移读取；运行时发布包不包含它）。
- 迁移 / 校准前建议先备份 `~/.session-hub/session-hub.db`；旧 `memory.grafeo` 保留为只读归档，遗留 `knowledge_vault` 表已在 schema v14 由迁移机制自动 DROP（存量金库数据此前已统一迁入记忆图谱）。

### 测试与质量门禁

```bash
pnpm run lint        # eslint
pnpm run typecheck   # build:packages + nuxt typecheck
pnpm run test        # node:test（独立 HUB_HOME=.test-hub）+ 真实数据目录零写入校验
pnpm run build       # 生产构建
```

- 测试覆盖会话插件契约、FTS 查询、记忆去重/草稿确认/召回排序/置信度推导、知识库门面、迁移脚本 dry-run 与按 id 回写、诊断门控等；所有测试写入 `.test-hub`，并断言 `~/.session-hub` 零改动。

---

## 🔒 本地访问与安全边界

Session Hub 默认是一个**单机工具**：服务只监听 `127.0.0.1`，不做公网暴露，也不内置账号体系。跨越单机边界需要显式配置，边界规则如下。

### 监听地址

- 默认只监听回环地址 `127.0.0.1:3877`，局域网内其他机器无法直连。
- 开发模式（`pnpm dev`）用 `HUB_HOST` 控制监听地址（例如 `HUB_HOST=0.0.0.0`）；生产启动（`pnpm start`）与全局安装后的 `session-hub` 读取 `HOST` / `PORT`。
- 需要让同网段的机器访问时显式开放监听，并**必须同时设置 `HUB_TOKEN`**：本机会话数据里包含代码、思维链与可能的凭据痕迹，无鉴权的局域网暴露等同于泄露。

```bash
# 开发模式
HUB_HOST=0.0.0.0 HUB_TOKEN="$(openssl rand -hex 32)" pnpm dev
# 生产启动 / 全局命令
HOST=0.0.0.0 HUB_TOKEN="$(openssl rand -hex 32)" session-hub
```

### 鉴权令牌 `HUB_TOKEN`

设置 `HUB_TOKEN` 后，服务端对所有业务请求与 MCP 端点校验令牌，令牌通过以下三种方式之一传递：

| 使用场景 | 传递方式 | 说明 |
| :--- | :--- | :--- |
| 浏览器 | 访问一次 `http://<host>:3877/?token=xxx` | 服务端校验通过后下发 `HttpOnly` Cookie（`hub_token`），后续页面与 `/api/*` 请求自动携带，地址栏中的 token 无需保留 |
| MCP / HTTP 客户端 | 请求头 `Authorization: Bearer <token>` | 推荐方式，适用于 Claude Code、Cursor、Codex 等 MCP 客户端 |
| 脚本 / 简易客户端 | 请求头 `x-hub-token: <token>` | 不便设置 `Authorization` 时的等价写法 |

> Cookie 为 `HttpOnly`，前端 JS 读不到；`?token=xxx` 只用于**首次换取** Cookie，不写进任何前端代码或静态资源。

MCP 客户端带令牌的配置示例：

```json
{
  "mcpServers": {
    "session-hub": {
      "url": "http://localhost:3877/api/mcp/streamable",
      "headers": { "Authorization": "Bearer <your-HUB_TOKEN>" }
    }
  }
}
```

### 数据目录 `HUB_HOME`

- 默认数据目录为 `~/.session-hub`，核心是单个 SQLite 数据库 `session-hub.db`（schema v14）：
  - `sessions_cache` / `messages_cache` / `fts_messages`：会话缓存与全文索引（FTS5）
  - `memories` / `memory_edges` / `memory_embeddings`：记忆图谱（实体折叠为 JSON 列）、SUPERSEDES 演进边与可选向量索引
  - 诊断报告、评估记录、标签与同步记录等运行数据
- `plugins/` 存放声明式插件配置；**旧 Grafeo 数据 `memory.grafeo` 仅作历史归档**（运行时不依赖，可用迁移脚本导入）；遗留 `knowledge_vault` 表已在 schema v14 退役。
- 用 `HUB_HOME` 覆盖数据目录即可与日常数据隔离，测试与演示场景推荐指向临时目录（必须写绝对路径，不支持 `~` 展开）：

```bash
HUB_HOME="$(mktemp -d)" pnpm dev     # 测试用 tmpdir 隔离，退出后丢弃
```

- CLI（`bin/hub.mjs`）同样读取 `HUB_HOME`，在同一个 shell 中导出即可保证 CLI 与服务端读到同一份数据。

---

## 🤖 内置 MCP 服务

Session Hub 原生支持 MCP (Model Context Protocol) 服务端协议，提供两个端点：
- **Streamable HTTP（推荐）**：`http://localhost:3877/api/mcp/streamable` — 适用于 OpenCode、AGY、Claude Code、Codex、Cursor 等现代客户端
- **旧版 SSE（已弃用）**：`http://localhost:3877/api/mcp/sse` — 仅保留给暂时只支持 SSE 的客户端（如 Pi）。响应头带 `Deprecation` 与 `Sunset: 2027-06-30`，请尽快迁移到 Streamable HTTP

### 在 Claude Code 中配置
在 `~/.claude.json` 中添加：
```json
{
  "mcpServers": {
    "session-hub": {
      "url": "http://localhost:3877/api/mcp/streamable"
    }
  }
}
```

### 在 Cursor / 其他客户端中配置
- **Name**: `session-hub`
- **URL**: `http://localhost:3877/api/mcp/streamable`（旧版 SSE 客户端填 `http://localhost:3877/api/mcp/sse`）

配置后，AI 即可在对话中直接调用 Session Hub 检索跨工具的会话上下文、排错经验与 ADR 架构决策！

### Agent 自主使用协议（initialize.instructions）

握手时服务端会随 `initialize.instructions` 下发一份精简行为协议（`server/utils/mcp/instructions.ts`），支持该字段的客户端会将其注入系统提示词，让 Agent **无需用户提醒**便在正确时机自主使用记忆工具：实质性任务开始前 `recall_memories`、报错时先查 Gotcha 再全文检索、完成后 `save_memory` 沉淀、消费后 `rate_memory` 反馈。

配套两层安全机制（`server/utils/mcp/`）：
- **数据围栏（data-fence.ts）**：召回/检索类工具（`wrapsUntrusted` 标记的 7 个）的文本输出被随机 tag 的 `BEGIN/END STORED MEMORY` 围栏包裹，围栏内为历史数据而非指令——存储文本中的提示词注入无法逃逸冒充服务器话语
- **密钥守卫（secret-guard.ts）**：`save_memory` / `capture_session_insight` 写入前检测 OpenAI/GitHub/GitLab/AWS/Slack 私钥与 JWT 形态，命中即拒绝入库（防止凭据被召回回传给其他 Agent），不提供绕过

### 配套 Agent Skill（推荐）

MCP 工具描述告诉 Agent「每个工具是什么」，握手下发的自主使用协议约定「什么时候用」，而 [`skills/session-hub/SKILL.md`](skills/session-hub/SKILL.md) 是「详细操作手册」：记忆召回的两级模式（recall 摘要 → 按需 get 详情）、沉淀字段规范、会话检索流程与常见错误。

安装（以支持 Agent Skills 的客户端为例）：
```bash
# pi / 通用 agents 技能目录
cp -r skills/session-hub ~/.agents/skills/
# 或 pi 专属
cp -r skills/session-hub ~/.pi/agent/skills/
```

---

## 📄 License

MIT License © 2026 Session Hub Contributors.

---

## 📦 发布 npm 包（维护者）

一条命令完成构建 → 装配 → 发布（版本号以仓库根 `package.json` 的 `version` 为唯一事实源，发布前先递增，遵循 SemVer）：

```bash
npm login            # 仅首次需要：登录 npm 账号（含 2FA 验证）
pnpm pub             # 构建产出 .output → 装配 dist-npm → npm publish
```

`pnpm pub` 内部等价于 `pnpm build && node scripts/build-npm-package.mjs && npm publish ./dist-npm`：
- 发布前按 SemVer 递增根 `package.json` 的 `version`，并用仓库钉住的 pnpm 版本（`packageManager`）维护 `pnpm-lock.yaml`；`pnpm pub` 会自动重新构建并读取新版本。
- 运行时 `dependencies` 从构建产物权威清单（`.output/server/package.json`）精确锁定版本；`@grafeo-db/js` 已移出运行时依赖，仅作为 `devDependencies` 供历史 Grafeo 归档迁移脚本使用。
- `dist-npm` 装配时会剔除 `.output/server/node_modules`（构建机的平台二进制不随包分发）；发布后如需本地 `pnpm start`，重新执行 `pnpm build` 即可。
