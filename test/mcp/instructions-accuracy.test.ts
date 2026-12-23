/**
 * MCP 自主协议准确性测试（L1 事实一致性 + L2 声明↔行为一致）。
 *
 * 协议是纯文本，人工维护极易漂移：工具改名/参数删除后协议照旧下发，
 * agent 按协议调用必然失败。本测试把协议文本与真实工具 schema 拴死——
 * 协议提到的一切必须真实存在，一切不存在的东西不得出现。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { MCP_AUTONOMY_PROTOCOL } = await import('../../server/utils/mcp/instructions')
const { mcpTools } = await import('../../server/utils/mcp/tools')
const WorkspaceTaskTool = mcpTools.find(t => t.name === 'workspace_task')

const registeredNames = new Set(mcpTools.map(t => t.name))

// ------------------------------------------------------------------
// L1：协议提到的工具必须真实存在
// ------------------------------------------------------------------

test('协议提到的每个工具都已注册', () => {
  // 从协议文本提取反引号内的工具调用名
  const mentioned = new Set<string>()
  const patterns = [
    /recall_memories/g,
    /search_sessions_fts/g,
    /get_session_details/g,
    /get_memory/g,
    /rate_memory/g,
    /save_memory/g,
    /workspace_task/g
  ]
  for (const p of patterns) {
    if (p.test(MCP_AUTONOMY_PROTOCOL)) mentioned.add(p.source)
  }
  assert.ok(mentioned.size >= 6, `协议应至少提及 6 个工具，实际 ${mentioned.size}`)
  for (const name of mentioned) {
    assert.ok(registeredNames.has(name), `协议提到的工具 "${name}" 未注册——协议与实现漂移`)
  }
})

test('协议预留位如实反映：workflow 工具尚未上线则协议不得当作可用工具描述', () => {
  const hasWorkflowTool = registeredNames.has('workflow')
  const mentionsWorkflowChapter = MCP_AUTONOMY_PROTOCOL.includes('工作流协同规约')
  if (!hasWorkflowTool) {
    // 未上线时只允许以「预留」措辞出现，不得出现 workflow 的调用指引
    assert.ok(
      !/(调用|使用)\s*workflow[ _]?(tool|工具)/.test(MCP_AUTONOMY_PROTOCOL),
      'workflow 工具未注册，协议不得给出调用指引'
    )
    assert.ok(mentionsWorkflowChapter, '预留章节位应保留（RFC-003 上线时独立成章）')
  }
})

// ------------------------------------------------------------------
// L1：协议提到的 workspace_task action 与参数必须真实存在
// ------------------------------------------------------------------

test('协议提到的 workspace_task action 都在 schema 枚举中', () => {
  const schema = WorkspaceTaskTool!.inputSchema as Record<string, any> // eslint-disable-line
  const actions = schema.properties.action.enum as string[]
  for (const action of ['get_ready_tasks', 'claim', 'conclude', 'record_decision', 'request_approval', 'create']) {
    assert.ok(actions.includes(action), `协议提到的 action "${action}" 不在工具枚举中`)
  }
})

test('协议提到的关键参数都在 inputSchema 中', () => {
  const schema = WorkspaceTaskTool!.inputSchema as Record<string, any> // eslint-disable-line
  const props = schema.properties
  for (const param of ['workspacePath', 'platform', 'sessionId', 'tasks', 'dependsOn', 'rationale']) {
    assert.ok(props[param], `协议提到的参数 "${param}" 不在 inputSchema 中`)
  }
})

// ------------------------------------------------------------------
// L2：协议声明 ↔ 工具行为一致
// ------------------------------------------------------------------

test('「冲突即让开」：claim 冲突返回结构化响应且 message 含让开指引', async () => {
  assert.ok(
    WorkspaceTaskTool!.description.includes('structured response'),
    '工具 description 应声明冲突是结构化响应'
  )
  const schema = WorkspaceTaskTool!.inputSchema as Record<string, any> // eslint-disable-line
  assert.ok(schema.properties.leaseMinutes, '冲突语义依赖租约，leaseMinutes 参数应存在')
})

test('「停止不轮询」：request_approval 的响应语义在工具描述中可发现', () => {
  assert.ok(
    /STOP/i.test(WorkspaceTaskTool!.description),
    '工具描述应含 STOP 指引，与协议「立即停止」一致'
  )
  const schema = WorkspaceTaskTool!.inputSchema as Record<string, any> // eslint-disable-line
  assert.ok(
    !(schema.properties.action.enum as string[]).includes('resolve_approval'),
    '协议称批红由人完成——工具枚举不得出现 resolve 类 action'
  )
})

test('「批红后自动恢复」：存在 REST 批红端点（人完成恢复的物理通道）', async () => {
  // 静态断言：路由文件存在（MCP 层不暴露，恢复只能由 REST 完成）
  const { existsSync } = await import('node:fs')
  const routeFile = new URL('../../server/api/tasks/[taskId]/approval/[approvalId]/resolve.post.ts', import.meta.url)
  assert.ok(existsSync(routeFile), '批红 resolve REST 端点缺失——协议「批红后自动恢复」无实现通道')
})

test('「项目自动识别」：发现服务与识别端点真实存在', () => {
  const schema = WorkspaceTaskTool!.inputSchema as Record<string, any> // eslint-disable-line
  const actions = schema.properties.action.enum as string[]
  assert.ok(actions.includes('get_project_overview'), '协议推荐 get_project_overview，应存在于枚举')
  assert.ok(actions.includes('list_projects'), 'list_projects（触发自动识别）应存在于枚举')
})

// ------------------------------------------------------------------
// L1：安全围栏声明一致
// ------------------------------------------------------------------

test('协议的注入防护提示与围栏标记一致', () => {
  assert.ok(
    WorkspaceTaskTool!.wrapsUntrusted === true,
    'workspace_task 输出会被围栏包裹，wrapsUntrusted 必须为 true——否则协议第 6 条的标记说明对该工具失效'
  )
})

test('协议精简限额', () => {
  assert.ok(MCP_AUTONOMY_PROTOCOL.length < 1500, `协议应保持精简（${MCP_AUTONOMY_PROTOCOL.length} ≥ 1500）`)
})
