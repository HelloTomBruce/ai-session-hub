/**
 * task-service store 集成测试：经 HUB_HOME 隔离的独立 SQLite。
 * 注意：必须在 import db/store 之前设置 HUB_HOME（hubHome 防呆会在 node:test 下拒绝真实目录）。
 */
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { TaskEvent } from '../../server/utils/task-service/events'

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'task-store-test-'))
process.env.HUB_HOME = tmpHome

const { createTask, createTasks, listTasks, getTask, updateTask, claimTask, releaseTask, addConclusion, addDecision, supersedeDecision, requestApproval, resolveApproval, addTraceRef, archiveTask, deleteTask, ClaimConflictError } = await import(
  '../../server/utils/task-service/store'
)
const { listProjects, getProjectByPath, ensureProjectForWorkspace } = await import(
  '../../server/utils/task-service/projects-store'
)
const { onTaskEvent, clearTaskEventListenersForTest } = await import(
  '../../server/utils/task-service/events'
)

// 每次测试进程用独立 workspace 目录：同一 HUB_HOME 重跑不互相污染
const WS = path.join(tmpHome, `workspace-${process.pid}-${Date.now()}`)

beforeEach(() => {
  clearTaskEventListenersForTest()
})

test('createTask: 编号按 workspace 域自增 + 自动建项目', () => {
  const t1 = createTask(WS, { title: 'first' })
  const t2 = createTask(WS, { title: 'second', priority: 'P0' })
  assert.equal(t1.id, 'TASK-001')
  assert.equal(t2.id, 'TASK-002')
  const project = getProjectByPath(WS)
  assert.ok(project)
  assert.equal(t1.status, 'todo')
  const list = listTasks({ workspacePath: WS })
  assert.equal(list.total, 2)
  assert.equal(list.summary.todo, 2)
})

test('updateTask: 状态流转记录检查点 + done 释放锁 + done 事件', async () => {
  const events: TaskEvent[] = []
  onTaskEvent(e => events.push(e))
  createTask(WS, { title: 'flow' })
  const claimed = updateTask(WS, 'TASK-001', { status: 'in_progress' }, { claimOwner: 'me' })
  assert.ok(claimed.claim)
  assert.equal(claimed.claim!.owner, 'me')

  const done = updateTask(WS, 'TASK-001', { status: 'done' })
  assert.ok(!done.claim, 'done 应自动释放锁')
  assert.ok(done.history!.some(h => h.field === 'status'))
  assert.ok(events.some(e => e.type === 'done' && e.taskId === 'TASK-001'))
})

test('认领租约：冲突拒绝、同 owner 续租、他人不能释放', () => {
  const leaseTask = createTask(WS, { title: 'lease' })
  const tid = leaseTask.id
  const r1 = claimTask(WS, tid, { owner: 'agent@a', leaseMinutes: 30 })
  assert.ok(r1.ok)
  const conflict = claimTask(WS, tid, { owner: 'agent@b' })
  assert.equal(conflict.ok, false)
  assert.equal((conflict as { reason: string }).reason, 'conflict')
  const renew = claimTask(WS, tid, { owner: 'agent@a', leaseMinutes: 60 })
  assert.ok(renew.ok)
  assert.equal(
    (renew as { task: { claim: { claimedAt: string } } }).task.claim.claimedAt,
    (r1 as { task: { claim: { claimedAt: string } } }).task.claim.claimedAt,
    '同 owner 续租保留 claimedAt'
  )
  const releaseOther = releaseTask(WS, tid, { owner: 'agent@b' })
  assert.equal(releaseOther.ok, false)
  const releaseSelf = releaseTask(WS, tid, { owner: 'agent@a' })
  assert.ok(releaseSelf.ok)
})

test('in_progress 自动认领冲突抛 ClaimConflictError', () => {
  const t = createTask(WS, { title: 'conflict' })
  claimTask(WS, t.id, { owner: 'other' })
  assert.throws(
    () => updateTask(WS, t.id, { status: 'in_progress' }, { claimOwner: 'me' }),
    ClaimConflictError
  )
})

test('conclude: 默认 done、targetStatus=review 时置 review、source 标记', () => {
  const ta = createTask(WS, { title: 'conclude agent' })
  const tb = createTask(WS, { title: 'conclude engine' })
  const d = addConclusion(WS, ta.id, {
    summary: 'agent did it',
    deliverables: ['src/x.ts'],
    insights: ['insight']
  })
  assert.equal(d!.status, 'done')
  assert.equal(d!.conclusions[0]!.source, 'agent')

  const r = addConclusion(WS, tb.id, {
    summary: 'engine crafted',
    source: 'engine',
    targetStatus: 'review'
  })
  assert.equal(r!.status, 'review', 'engine 代写结论置 review')
  assert.equal(r!.conclusions[0]!.source, 'engine')

  const list = listTasks({ workspacePath: WS }, { search: 'engine crafted' })
  assert.equal(list.matched, 1, 'search 覆盖结论内容')
})

test('决策 supersede 链：正文不改写、不可二次取代', () => {
  const t = createTask(WS, { title: 'decisions' })
  const d1 = addDecision(WS, t.id, { title: 'use X', rationale: 'because' })
  const d2 = supersedeDecision(WS, t.id, d1!.id, { title: 'use Y', rationale: 'better' })
  assert.ok(d2)
  const again = supersedeDecision(WS, t.id, d1!.id, { title: 'use Z', rationale: 'nope' })
  assert.equal(again, undefined, '已被取代的决策不能再被取代')
  const task = getTask(WS, t.id)!
  assert.equal(task.decisionLog!.length, 2)
  assert.equal(task.decisionLog!.find(x => x.id === d1!.id)!.supersededBy, d2!.id)
  assert.equal(task.decisionLog!.find(x => x.id === d1!.id)!.rationale, 'because', '正文不改写')
})

test('审批票拟→批红：blocked 挂起、批准落决策并恢复、触发 approval-resolved 事件', async () => {
  const events: TaskEvent[] = []
  onTaskEvent(e => events.push(e))
  const t = createTask(WS, { title: 'approval flow' })
  const req = requestApproval(WS, t.id, {
    title: 'delete prod data?',
    options: ['yes, archive first', 'no, keep']
  })
  assert.ok(req.ok)
  assert.equal((req as { task: { status: string } }).task.status, 'blocked')

  const dup = requestApproval(WS, t.id, { title: 'again', options: ['a', 'b'] })
  assert.equal(dup.ok, false, '同一任务至多一条 pending')

  const resolved = resolveApproval(WS, t.id, req.approval.id, {
    approved: true,
    optionId: 'opt-1',
    actor: 'human'
  })
  assert.ok(resolved.ok)
  const rTask = (resolved as { task: { status: string, decisionLog: Array<{ id: string }> } }).task
  assert.equal(rTask.status, 'todo', '恢复请求前状态')
  assert.ok(rTask.decisionLog.length > 0, '批准自动落决策')
  assert.ok(events.some(e => e.type === 'approval-resolved' && e.approved))
})

test('listTasks 过滤与分页', () => {
  for (let i = 0; i < 5; i++) createTask(WS, { title: `bulk ${i}`, tags: ['bulk'] })
  const paged = listTasks({ workspacePath: WS }, { tags: ['bulk'], limit: 2, offset: 0 })
  assert.equal(paged.tasks.length, 2)
  assert.equal(paged.matched, 5)
  assert.equal(paged.hasMore, true)
  const page2 = listTasks({ workspacePath: WS }, { tags: ['bulk'], limit: 2, offset: 2 })
  assert.equal(page2.hasMore, true)
  const page3 = listTasks({ workspacePath: WS }, { tags: ['bulk'], limit: 2, offset: 4 })
  assert.equal(page3.hasMore, false)
})

test('traceRefs 可挂接 + 归档 + 删除', () => {
  const t = createTask(WS, { title: 'trace source' })
  const withRef = addTraceRef(WS, t.id, {
    workspacePath: '/tmp/other-ws',
    taskId: 'TASK-099',
    note: 'related'
  })
  assert.equal(withRef!.traceRefs!.length, 1)
  const archived = archiveTask(WS, t.id)
  assert.equal(archived!.status, 'archived')
  const filtered = listTasks({ workspacePath: WS }, { includeArchived: false })
  assert.ok(!filtered.tasks.some(x => x.id === t.id))
  assert.equal(deleteTask(WS, t.id), true)
  assert.equal(getTask(WS, t.id), undefined)
})

test('createTasks 批量创建', () => {
  const created = createTasks(WS, [
    { title: 'batch a', priority: 'P0' },
    { title: 'batch b' }
  ])
  assert.equal(created.length, 2)
  const linked = createTask(WS, { title: 'batch c', dependsOn: [created[0]!.id] })
  assert.equal(linked.dependsOn![0], created[0]!.id)
})

test('deleteTask 触发 deleted 事件（RFC-003 调度器依赖）', async () => {
  const events: TaskEvent[] = []
  onTaskEvent(e => events.push(e))
  const t = createTask(WS, { title: 'to be deleted' })
  assert.equal(deleteTask(WS, t.id), true)
  assert.ok(events.some(e => e.type === 'deleted' && e.taskId === t.id), '删除必须发 deleted 事件')
})

test('getProjectTaskSummaries 单条聚合', async () => {
  const { getProjectTaskSummaries } = await import('../../server/utils/task-service/store')
  const project = getProjectByPath(WS)!
  const summary = getProjectTaskSummaries()[project.id]
  assert.ok(summary)
  assert.equal(summary.total > 0, true)
  assert.equal(
    summary.total,
    summary.todo + summary.inProgress + summary.review + summary.done + summary.blocked + summary.archived,
    '各状态计数之和等于总数'
  )
})

test('getHistory 输出快照截断（240 上限下沉 store）', async () => {
  const { getHistory } = await import('../../server/utils/task-service/store')
  const t = createTask(WS, { title: 'trunc', description: 'x'.repeat(500) })
  updateTask(WS, t.id, { description: 'y'.repeat(500) })
  const hist = getHistory(WS, t.id) ?? []
  assert.ok(hist.length > 0)
  for (const h of hist) {
    assert.ok(h.from.length <= 241 && h.to.length <= 241, '快照必须截断到 240+省略号')
  }
})

test('ensureProjectForWorkspace 幂等 + listProjects', () => {
  const p1 = ensureProjectForWorkspace(WS)
  const p2 = ensureProjectForWorkspace(WS)
  assert.equal(p1.id, p2.id)
  assert.ok(listProjects().some(p => p.rootPath === WS))
})
