/**
 * workspace_task MCP 工具测试：schema 结构、handler 分发、结构化冲突响应、
 * summary/full 视图裁剪、批红 resolve 不可达。
 */
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-task-tool-'))
process.env.HUB_HOME = tmpHome

const { WorkspaceTaskTool } = await import('../../server/utils/mcp/tools/workspace-task')
const { clearTaskEventListenersForTest } = await import('../../server/utils/task-service/events')

const WS = path.join(tmpHome, `ws-${process.pid}-${Date.now()}`)

function call(args: Record<string, unknown>) {
  return WorkspaceTaskTool.handler({
    args: { workspacePath: WS, ...args },
    name: 'workspace_task',
    startTime: Date.now()
  })
}

function payload(res: { content: Array<{ type: string, text: string }> }): any { // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(res.content[0]!.type, 'text')
  return JSON.parse(res.content[0]!.text)
}

beforeEach(() => {
  clearTaskEventListenersForTest()
})

test('schema：action 枚举完整且不暴露审批 resolve', () => {
  const schema = WorkspaceTaskTool.inputSchema as Record<string, Record<string, unknown>>
  const actions = ((schema.properties!.action as Record<string, unknown>).enum ?? []) as string[]
  for (const a of ['list', 'create', 'update', 'conclude', 'claim', 'release', 'record_decision', 'request_approval', 'get_ready_tasks', 'get_task_history', 'link_trace', 'export_report', 'archive', 'delete', 'create_project', 'list_projects', 'get_project_overview']) {
    assert.ok(actions.includes(a), `missing action ${a}`)
  }
  assert.ok(!actions.includes('resolve_approval'), '审批 resolve 绝不能暴露给 agent')
  assert.ok(!actions.includes('resolve'), '审批 resolve 绝不能暴露给 agent')
  assert.equal((schema.required as string[])[0], 'action')
  assert.equal(WorkspaceTaskTool.name, 'workspace_task')
  assert.equal(WorkspaceTaskTool.wrapsUntrusted, true, '任务内容可能携带注入，出口需围栏')
})

test('缺 workspacePath 返回可读错误而非崩溃', async () => {
  const res = await WorkspaceTaskTool.handler({ args: { action: 'list' }, name: 'workspace_task', startTime: Date.now() })
  const payloadJson = JSON.parse(res.content[0]!.text)
  assert.equal((res as { isError?: boolean }).isError, true)
  assert.ok(payloadJson.error.includes('workspacePath'))
})

test('create + list + summary 视图裁剪', async () => {
  const created = payload(await call({
    action: 'create',
    title: 'implement feature X',
    description: 'a'.repeat(300),
    priority: 'P0',
    tags: ['feat']
  }))
  assert.ok(created.ok)
  assert.match(created.task.id, /^TASK-\d+$/)
  assert.equal(created.task.priority, 'P0')
  assert.ok(!created.task.description, 'summary 视图不返回 description 全文')
  assert.ok(created.task.descriptionPreview.length <= 161, 'description 截断为预览')

  const listed = payload(await call({ action: 'list', search: 'feature', priority: 'P0' }))
  assert.equal(listed.matched, 1)
  const full = payload(await call({ action: 'list', search: 'feature', detail: 'full' }))
  assert.ok(full.tasks[0].description.startsWith('aaa'), 'full 视图返回 description 全文')
})

test('claim 冲突返回结构化响应（正常分支非异常）', async () => {
  payload(await call({ action: 'create', title: 'lease' }))
  const id = payload(await call({ action: 'list', search: 'lease' })).tasks[0].id
  const r1 = payload(await call({ action: 'claim', taskId: id, sessionId: 'sess-aaaa1111', platform: 'claude' }))
  assert.ok(r1.ok)
  assert.ok(r1.task.claim.owner.startsWith('agent@sessaaaa'), 'owner 含 sessionId 短码')
  assert.equal(r1.task.claim.sessionHint, 'sess-aaaa1111', '会话关联线索落盘')

  const r2 = payload(await call({ action: 'claim', taskId: id, sessionId: 'sess-bbbb2222' }))
  assert.equal(r2.ok, false)
  assert.equal(r2.conflict, true, '冲突是结构化响应而非 isError')
  assert.ok(r2.message.includes('Back off'))
  assert.equal(r2.claim.owner.startsWith('agent@sessaaaa'), true)
})

test('conclude 带 platform/sessionId 并默认转 done', async () => {
  payload(await call({ action: 'create', title: 'to conclude' }))
  const id = payload(await call({ action: 'list', search: 'to conclude' })).tasks[0].id
  await call({ action: 'claim', taskId: id, sessionId: 'sess-cccc3333', platform: 'codex' })
  const r = payload(await call({
    action: 'conclude',
    taskId: id,
    summary: 'did the thing',
    deliverables: ['src/x.ts'],
    insights: ['insight-1'],
    platform: 'codex',
    sessionId: 'sess-cccc3333'
  }))
  assert.equal(r.task.status, 'done')
  assert.ok(!r.task.claim, 'conclude 释放锁')
  assert.equal(r.task.latestConclusion.summary, 'did the thing')
})

test('get_ready_tasks 排除他人锁定的任务', async () => {
  payload(await call({ action: 'create', title: 'ready-a' }))
  payload(await call({ action: 'create', title: 'ready-b' }))
  const a = payload(await call({ action: 'list', search: 'ready-a' })).tasks[0].id
  await call({ action: 'claim', taskId: a, sessionId: 'sess-zzzz9999' })
  const ready = payload(await call({ action: 'get_ready_tasks', sessionId: 'other-session' }))
  const ids = (ready.tasks as Array<{ id: string }>).map(t => t.id)
  assert.ok(!ids.includes(a), '他人锁定任务不在就绪列表')
  assert.ok(ids.length >= 1)
})

test('request_approval 后任务 blocked；resolve 动作不可达', async () => {
  payload(await call({ action: 'create', title: 'needs approval' }))
  const id = payload(await call({ action: 'list', search: 'needs approval' })).tasks[0].id
  const r = payload(await call({
    action: 'request_approval',
    taskId: id,
    approvalTitle: 'delete data?',
    options: ['archive first', 'keep']
  }))
  assert.ok(r.ok)
  assert.ok(r.message.includes('STOP'), '响应内置「发起即停」提示')
  assert.equal(r.approval.status, 'pending')

  const detail = payload(await call({ action: 'list', search: 'needs approval', detail: 'full' }))
  assert.equal(detail.tasks[0].status, 'blocked')

  // 单选项被拒
  const bad = payload(await call({ action: 'request_approval', taskId: id, approvalTitle: 'dup', options: ['only-one'] }))
  assert.equal(bad.ok, false)
})

test('get_project_overview 聚合任务统计', async () => {
  payload(await call({ action: 'create', title: 'ov task', priority: 'P1' }))
  const r = payload(await call({ action: 'get_project_overview' }))
  assert.ok(r.ok)
  assert.ok(r.project.rootPath === WS)
  assert.ok(r.taskSummary.total >= 1)
  assert.ok(typeof r.sessions.count === 'number')
  assert.ok(Array.isArray(r.recentDecisions))
})

test('record_decision + supersede 链', async () => {
  payload(await call({ action: 'create', title: 'decision task' }))
  const id = payload(await call({ action: 'list', search: 'decision task' })).tasks[0].id
  const d1 = payload(await call({ action: 'record_decision', taskId: id, decisionTitle: 'use X', rationale: 'fast' }))
  assert.ok(d1.decisionId)
  const d2 = payload(await call({
    action: 'record_decision', taskId: id,
    decisionTitle: 'use Y', rationale: 'safer', supersedeDecisionId: d1.decisionId
  }))
  assert.ok(d2.ok)
  const hist = payload(await call({ action: 'get_task_history', taskId: id }))
  assert.ok(hist.decisions.length >= 2)
  assert.ok((hist.decisions as Array<{ supersededBy?: string }>).some(d => d.supersededBy === d2.decisionId))
})

test('批量创建 + 导出报告', async () => {
  const r = payload(await call({
    action: 'create',
    tasks: [{ title: 'batch-1', priority: 'P2' }, { title: 'batch-2' }]
  }))
  assert.equal(r.tasks.length, 2)
  const report = payload(await call({ action: 'export_report', sections: ['pending'] }))
  assert.ok(report.report.includes('待处理任务'))
})
