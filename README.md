# AI Session Hub 🚀

<div align="center">

**极简、高效的多源 AI 编码会话聚合、智能检索、效能诊断与知识资产沉淀中枢**

[![TypeScript](https://img.shields.io/badge/TypeScript-6.0+-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Nuxt](https://img.shields.io/badge/Nuxt-4.x-00DC82?logo=nuxt&logoColor=white)](https://nuxt.com/)
[![Nuxt UI](https://img.shields.io/badge/Nuxt_UI-v4-00DC82?logo=nuxt&labelColor=020420)](https://ui.nuxt.com)
[![SQLite FTS5](https://img.shields.io/badge/SQLite-FTS5_Fulltext-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/fts5.html)
[![MCP](https://img.shields.io/badge/MCP-SSE_Supported-9B51E0)](https://modelcontextprotocol.io/)

[功能特性](#-核心功能特性) • [插件生态](#-插件化架构与生态) • [快速开始](#-快速开始) • [安全边界](#-本地访问与安全边界) • [声明式零代码扩展](#-接入自定义-agent零代码) • [MCP 服务](#-内置-mcp-sse-服务)

</div>

---

## 🌟 项目简介

随着日常开发中引入多种 AI Coding Agent（如 **Claude Code**, **Pi CLI**, **OpenCode**, **Codex**, **AGY / Antigravity**, **WorkBuddy** 等），开发者往往面临会话割裂、历史知识难以检索、方案决策分散、缺乏效能复盘等痛点。

**AI Session Hub** 是一个专为开发者设计的本地会话管理与知识提炼中枢：
- 聚合多端 Agent 的会话数据，提供统一的浏览、编辑、标签与批量导出能力；
- 内置 **SQLite FTS5 + 中英文智能分词** 全文检索，毫秒级定位跨工具的对话、思维链与代码修改轨迹；
- 依托 LLM 驱动的 **会话效能诊断** 与 **Map-Reduce 知识提炼（ADR 架构决策）**；
- 采用 **Monorepo 独立插件化架构**，支持 npm 模块化扩展与零代码声明式接入；
- 内置 **MCP 服务端**（Streamable HTTP 推荐，旧版 SSE 已弃用），可作为各 Agent 的共享知识源。

---

## 🎯 核心功能特性

### 1. 🗂️ 多源会话统一管理
- **多平台无缝聚合**：统一接入 Pi、Claude Code、OpenCode、Codex、AGY、WorkBuddy 等平台会话。
- **动态配置驱动**：顶部平台 Tab、统计卡片与会话徽章完全根据插件的启用状态与元数据动态渲染。
- **会话批量操作**：支持按平台快速筛选、多选批量删除、批量打标签、批量导出为 JSON 或 Markdown 格式。
- **标题智能提取**：支持智能识别 Agent 自动生成的 AI 标题（如 Claude `ai-title`）与自定义重命名。

### 2. 🔍 全库智能全文检索 (FTS5 + 中英文分词)
- **毫秒级跨端检索**：支持对海量会话内容、思考过程（Thinking）、工具调用入参与返回结果、工作目录及标签进行多维全文搜索。
- **智能分词与高亮**：基于 `Intl.Segmenter` 实现高质量中英文混合分词，关键词智能黄色高亮显示。
- **双视图随心切换**：
  - **按会话聚合 (Group by Session)**：展示每个匹配会话下的命中间隙与匹配次数，便于快速理清上下文。
  - **全部平铺 (Flat Message List)**：逐条查看命中消息并支持一键精准锚点定位。

### 3. 🧠 思考路径与会话效能诊断 (AI Diagnosis)
- **完整思维链展示**：提取 Agent 的深层推导依据（Thinking Process）与工具调用执行记录。
- **AI 量化评估**：从直接推进度（Directness）、决策合理性（Soundness）、周转效率（Turn Velocity）及动作密度等多维度量化打分（S / A / B / C 评级）。
- **扣分归因与处方建议**：精准检测思路修正/返工、搜索过于密集、多轮拉扯等摩擦事件，并给出改进建议。
- **流式报告生成与缓存**：支持自定义配置 LLM Provider，覆盖四类调用规范 —— **OpenAI Chat Completions / OpenAI Responses**、**Anthropic Messages（Claude）**、**Google Gemini（generateContent）**、**OpenAI 兼容端点**（DeepSeek / Kimi / 智谱 / Ollama / vLLM / 自建网关）；设置页提供协议默认端点与示例模型，并支持**一键连通性自检**（先测再存，失败原因直接回显），诊断结果本地持久化。

### 4. 📚 知识提炼与 ADR 架构资产归档 (Distill & Harvest)
- **Map-Reduce 跨会话提炼**：多选历史会话后流式生成综合复盘报告（完成工作、关键技术决策、排坑避坑要点、未竟待办）。
- **结构化 ADR 架构决策提炼**：自动识别技术选型、上下文与后果，支持一键批量归档至「知识资产库」。
- **知识资产中心**：集中检索已沉淀的 ADR，支持多格式全量导出。

### 5. 🔌 内置 MCP 服务端（Streamable HTTP 推荐，SSE 已弃用）
- 内置 `/api/mcp/streamable` 端点（Streamable HTTP，推荐），支持 Model Context Protocol (MCP) 标准协议。
- `/api/mcp/sse`（旧版 SSE）**已弃用**：保留兼容但响应头带 `Deprecation` / `Sunset: 2027-06-30` / `Link: rel="successor-version"`；新客户端一律接 Streamable HTTP。
- OpenCode、AGY、Claude Code、Codex、Cursor 等现代客户端使用 Streamable HTTP 地址；仅支持旧版 SSE 的客户端（如 Pi）请尽快迁移，Sunset 后该端点可能移除。
- 可在 Claude Code、Cursor、AGY、OpenCode 等工具中直接配置 Session Hub 作为 MCP 服务器，实现跨 Agent 知识联动。

---

## 📦 插件化架构与生态

项目基于 **pnpm workspace monorepo** 架构，将核心规范与各个 Agent 适配器完全解耦为独立的 npm 插件包：

```
session-hub/
├── packages/
│   ├── core/                  # @session-hub/core: 插件基类、类型定义与统一生命周期规范
│   ├── plugin-pi/             # @session-hub/plugin-pi: Pi CLI 插件
│   ├── plugin-claude/         # @session-hub/plugin-claude: Claude Code 插件
│   ├── plugin-opencode/       # @session-hub/plugin-opencode: OpenCode CLI 插件
│   ├── plugin-codex/          # @session-hub/plugin-codex: Codex App 插件
│   ├── plugin-agy/            # @session-hub/plugin-agy: Antigravity (AGY) 插件
│   ├── plugin-workbuddy/      # @session-hub/plugin-workbuddy: WorkBuddy 插件
│   └── plugin-zcode/          # @session-hub/plugin-zcode: ZCode 桌面端与 CLI 插件
├── app/                       # Nuxt 4 前端界面与交互层
├── server/                    # Nitro 后端引擎、PluginManager 与 SQLite 缓存层
└── pnpm-workspace.yaml
```

### 插件包一览

| 插件包 | 目标平台 | 数据格式 | 说明 |
| :--- | :--- | :--- | :--- |
| **`@session-hub/core`** | 基础核心 | - | 插件 Manifest、统一会话类型与生命周期接口 |
| **`@session-hub/plugin-pi`** | Pi CLI | JSONL | 支持树状分支会话、Thinking 与 Skill 解析 |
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

- 数据目录默认 `~/.session-hub`，可用 `HUB_HOME`（绝对路径）覆盖
- 监听地址与端口用 `HOST` / `PORT` 覆盖；跨出本机必须配 `HUB_TOKEN`（见「本地访问与安全边界」）
- 伴随 CLI：`hub gotcha [关键词]` / `hub recall` / `hub search` / `hub harvest` / `hub status`
- 环境变量样例见包内 `.env.example`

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

4. **构建生产版本**
   ```bash
   pnpm build
   node .output/server/index.mjs
   ```

---

## 🔒 本地访问与安全边界

Session Hub 默认是一个**单机工具**：服务只监听 `127.0.0.1`，不做公网暴露，也不内置账号体系。跨越单机边界需要显式配置，边界规则如下。

### 监听地址

- 默认只监听回环地址 `127.0.0.1`，局域网内其他机器无法直连。
- 需要让同网段的机器访问时，用 `HUB_HOST` 覆盖监听地址（例如 `HUB_HOST=0.0.0.0`）。跨出回环地址时**必须同时设置 `HUB_TOKEN`**：本机会话数据里包含代码、思维链与可能的凭据痕迹，无鉴权的局域网暴露等同于泄露。

```bash
HUB_HOST=0.0.0.0 HUB_TOKEN="$(openssl rand -hex 32)" pnpm dev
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

- 默认数据目录为 `~/.session-hub`（SQLite 存储 `session-hub.db`：会话缓存、记忆图谱与向量索引；`plugins/` 声明式插件与 `cache/` 均在此目录下）。
- 用 `HUB_HOME` 覆盖数据目录即可与日常数据隔离，测试与演示场景推荐指向临时目录：

```bash
HUB_HOME="$(mktemp -d)" pnpm dev     # 测试用 tmpdir 隔离，退出后丢弃
```

- CLI（`bin/hub.mjs`）同样读取 `HUB_HOME`，在同一个 shell 中导出即可保证 CLI 与服务端读到同一份数据。

---

## 🤖 内置 MCP SSE 服务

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
dependencies 从构建产物权威清单精确锁定，平台原生二进制由用户端 optionalDependencies 解析；
`dist-npm` 装配时会剔除 `.output/server/node_modules`（构建机的平台二进制不随包分发），
发布后如需本地 `pnpm start`，重新执行 `pnpm build` 即可。
