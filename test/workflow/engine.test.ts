/**
 * W2 测试（RFC-003 §13.7）：runs 持久化、确认流、mock executor 派发闭环、
 * 引擎代写结论（SOP 兜底）、correlate 三分支。
 */
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'w2-test-'))
process.env.HUB_HOME = tmpHome

const { createWorkflow } = await import('../../server/utils/workflow-service/store')
const { createRun, getRun, updateRunStatus, listRuns } = await import('../../server/utils/workflow-service/runs-store')
const { dispatchStage, ENGINE_CLAIM_OWNER } = await import('../../server/utils/workflow-service/engine')
const { registerExecutor } = await import('../../server/utils/workflow-service/executors/executor-registry')
const { registerWorkflowGateListeners } = await import('../../server/utils/workflow-service/gates')
const { clearTaskEventListenersForTest } = await import('../../server/utils/task-service/events')

const WS = path.join(tmpHome, `ws-${process.pid}-${Date.now()}`)

let wf: { stages: Array<{ id: string, taskId?: string, title: string }>, id: string }

beforeEach(() => {
  clearTaskEventListenersForTest()
  registerWorkflowGateListeners()
})

// 建 2 阶段无闸门工作流（一次建，各测试复用）
function ensureWorkflow(): void {
  if (!wf) {
    const r = createWorkflow(WS, {
      name: 'w2-flow',
      stages: [
        { id: 'stage-1', title: 'W2 阶段一' },
        { id: 'stage-2', title: 'W2 阶段二', dependsOn: ['stage-1'] }
      ]
    })
    wf = { id: r.workflow.id, stages: r.workflow.stages }
  }
}

/** 可编程 mock executor：回执队列 */
function mockExecutor(id: string, receipts: Array<{ ok: boolean, lastError?: string }>): { calls: Array<{ taskId: string, pack: string }> } {
  const calls: Array<{ taskId: string, pack: string }> = []
  let i = 0
  registerExecutor({
    id,
    probe: async () => ({ available: true, version: 'mock' }),
    run: async (stage, pack) => {
      calls.push({ taskId: stage.taskId, pack })
      const receipt = receipts[Math.min(i, receipts.length - 1)]
      i++
      return { ...receipt, durationMs: 1 }
    }
  })
  return { calls }
}

test('runs 持久化：create/get/list/confirm 状态机', async () => {
  ensureWorkflow()
  const run = createRun({ workflowId: wf.id })
  assert.equal(run.status, 'pending-confirm')
  assert.equal(run.stages!.length, 2)

  // agent 发起 → 人确认 → running
  assert.equal(listRuns(wf.id).length, 1)
  const confirmed = updateRunStatus(run.id, 'running')
  assert.equal(confirmed!.status, 'running')
  assert.ok(confirmed!.startedAt)

  // 终态
  updateRunStatus(run.id, 'done')
  assert.equal(getRun(run.id)!.status, 'done')
})

test('派发闭环：mock executor ok → 引擎 conclude（task done）→ stage done', async () => {
  ensureWorkflow()
  const { calls } = mockExecutor('mock-ok', [{ ok: true }])
  const run = createRun({ workflowId: wf.id, status: 'running' })
  const stageRun = run.stages!.find(st => st.stageId === 'stage-1')!

  await dispatchStage(stageRun, { executorId: 'mock-ok', timeoutMs: 5000 })

  const after = getRun(run.id)!.stages!.find(st => st.stageId === 'stage-1')!
  assert.equal(after.status, 'done')
  assert.equal(calls.length, 1)
  // ContextPack 应包含任务 ID 与规约
  assert.ok(calls[0]!.pack.includes('TASK-'), '上下文包应含 taskId')
  assert.ok(calls[0]!.pack.includes('完成后必须执行'), '上下文包应含行为规约')
})

test('SOP 兜底：agent 未 conclude → 引擎代写 review 结论', async () => {
  ensureWorkflow()
  // mock ok 但 agent 不写任何东西（测试直接 conclude 不了——派发前任务还是 todo）
  const { calls } = mockExecutor('mock-no-sop', [{ ok: true }])
  void calls
  const run = createRun({ workflowId: wf.id, status: 'running' })
  const stageRun = run.stages!.find(st => st.stageId === 'stage-1')!
  await dispatchStage(stageRun, { executorId: 'mock-no-sop', timeoutMs: 5000 })

  const { getTask } = await import('../../server/utils/task-service/store')
  const task = getTask(WS, stageRun.taskId)!
  assert.equal(task.status, 'review', '引擎代写结论置 review')
  assert.equal(task.conclusions![0].source, 'engine', '来源标记 engine')
})

test('claim 闭环：派发前引擎认领、回执后释放', async () => {
  ensureWorkflow()
  mockExecutor('mock-claim', [{ ok: true }])
  const run = createRun({ workflowId: wf.id, status: 'running' })
  const stageRun = run.stages!.find(st => st.stageId === 'stage-1')!
  await dispatchStage(stageRun, { executorId: 'mock-claim', timeoutMs: 5000 })
  const { getTask } = await import('../../server/utils/task-service/store')
  const task = getTask(WS, stageRun.taskId)!
  // conclude 置 review 会释放锁 → 回执后不应残留引擎锁
  assert.ok(!task.claim || task.claim.owner !== ENGINE_CLAIM_OWNER, '回执后不应残留引擎租约')
})

test('执行器来源对齐：插件 headless 声明自动派生（含启用要求）', async () => {
  const { availableExecutorIds, getExecutor, runWithExecutor }
    = await import('../../server/utils/workflow-service/executors/executor-registry')
  const ids = availableExecutorIds()
  // 声明了 headless 的 CLI 插件（pi/dsh/claude/codex/opencode）必须出现在执行器清单
  for (const id of ['pi', 'dsh', 'claude', 'codex', 'opencode']) {
    assert.ok(ids.includes(id), `declared plugin ${id} 应派生为执行器`)
    assert.ok(getExecutor(id), `${id} 应可获取`)
  }
  // 无 headless 声明的插件（workbuddy 桌面端）不应出现
  assert.ok(!ids.includes('workbuddy'), '桌面端插件不应派生为执行器')
  // 未注册的执行器调用报错
  await assert.rejects(
    () => runWithExecutor('nonexistent-cli', { runId: 'r', stageRunId: 'sr', taskId: 't', title: 'x', cwd: WS }, '', { timeoutMs: 1000, permission: 'workspace-write', onLog: () => {} })
  )
})

test('回执失败 → stageRun failed + lastError（W3 决策重试/降级）', async () => {
  ensureWorkflow()
  mockExecutor('mock-fail', [{ ok: false, lastError: 'boom' }])
  const run = createRun({ workflowId: wf.id, status: 'running' })
  const stageRun = run.stages!.find(st => st.stageId === 'stage-2')!
  await dispatchStage(stageRun, { executorId: 'mock-fail', timeoutMs: 5000 })
  const after = getRun(run.id)!.stages!.find(st => st.stageId === 'stage-2')!
  assert.equal(after.status, 'failed')
  assert.equal(after.lastError, 'boom')
})
