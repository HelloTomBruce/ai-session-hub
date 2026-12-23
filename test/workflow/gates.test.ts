/**
 * 工作流 W1 测试（RFC-003 §12.6）：store CRUD/拓扑/依赖翻译 + 闸门联动全链路。
 * 事件监听器直连 events.ts（nitro 插件仅是运行时注册壳）。
 */
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-test-'))
process.env.HUB_HOME = tmpHome

const { createWorkflow, getWorkflowById, getWorkflowStageStates, listWorkflows, updateWorkflowStatus, deleteWorkflow }
  = await import('../../server/utils/workflow-service/store')
const { registerWorkflowGateListeners } = await import('../../server/utils/workflow-service/gates')
const { addConclusion, getTask, resolveApproval }
  = await import('../../server/utils/task-service/store')
const { clearTaskEventListenersForTest } = await import('../../server/utils/task-service/events')

const WS = path.join(tmpHome, `ws-${process.pid}-${Date.now()}`)

beforeEach(() => {
  clearTaskEventListenersForTest()
})

test('createWorkflow: 拓扑序建任务 + 依赖翻译 + taskId 回填', () => {
  const { workflow } = createWorkflow(WS, {
    name: '三阶段接力',
    stages: [
      // 故意乱序传入，验证拓扑解析
      { id: 'stage-3', title: '写集成测试', dependsOn: ['stage-2'] },
      { id: 'stage-1', title: '设计上下文包格式' },
      { id: 'stage-2', title: '实现打包器', dependsOn: ['stage-1'], gate: 'approval', priority: 'P0' }
    ]
  })
  assert.equal(workflow.stages.length, 3)
  // 拓扑序：stage-1 → stage-2 → stage-3
  assert.deepEqual(workflow.stages.map(st => st.id), ['stage-1', 'stage-2', 'stage-3'])
  assert.ok(workflow.stages[0]!.taskId)
  assert.ok(workflow.stages[1]!.taskId)
  // stage-2 的任务 dependsOn = stage-1 的 taskId
  const stage2Task = getTask(WS, workflow.stages[1]!.taskId!)
  assert.deepEqual(stage2Task!.dependsOn, [workflow.stages[0]!.taskId])
  assert.equal(stage2Task!.priority, 'P0')

  // 初始状态：stage-1 就绪（无依赖），stage-2/3 未就绪
  const { stages } = getWorkflowStageStates(workflow)
  assert.equal(stages[0]!.ready, true)
  assert.equal(stages[1]!.ready, false)
  assert.equal(stages[2]!.ready, false)
})

test('循环依赖拒绝', () => {
  assert.throws(
    () => createWorkflow(WS, {
      name: '坏图',
      stages: [
        { id: 'a', title: 'A', dependsOn: ['b'] },
        { id: 'b', title: 'B', dependsOn: ['a'] }
      ]
    }),
    /循环依赖/
  )
})

test('闸门联动全链路：done→票拟→批红→放行→接力完成', async () => {
  registerWorkflowGateListeners()
  const { workflow } = createWorkflow(WS, {
    name: 'gate-flow',
    stages: [
      { id: 'stage-1', title: '阶段一' },
      { id: 'stage-2', title: '阶段二', dependsOn: ['stage-1'], gate: 'approval' },
      { id: 'stage-3', title: '阶段三', dependsOn: ['stage-2'] }
    ]
  })
  const [t1, t2, t3] = workflow.stages.map(st => st.taskId!)

  // stage-1 完成 → gate 触发：stage-2 自动票拟转 blocked
  addConclusion(WS, t1, { summary: 'stage1 done' })
  const stage2Task = getTask(WS, t2)!
  assert.equal(stage2Task.status, 'blocked', '闸门未过时下游挂起')
  assert.ok((stage2Task.approvals ?? []).some(a => a.status === 'pending'))

  // 防抖：重复 conclude 触发 done 不叠加票拟
  const approvalCount = (getTask(WS, t2)!.approvals ?? []).length
  addConclusion(WS, t1, { summary: 'stage1 done again' })
  assert.equal((getTask(WS, t2)!.approvals ?? []).length, approvalCount)

  // 人在前端批准 → 任务恢复 todo → 依赖满足 → 就绪
  const approval = (getTask(WS, t2)!.approvals ?? []).find(a => a.status === 'pending')!
  const resolved = resolveApproval(WS, t2, approval.id, { approved: true, optionId: 'opt-1', actor: 'human' })
  assert.ok(resolved.ok)
  assert.equal(getTask(WS, t2)!.status, 'todo')
  const { stages } = getWorkflowStageStates(workflow)
  assert.equal(stages[1]!.ready, true, '批红后 stage-2 就绪')

  // stage-2 完成（无 gate）→ stage-3 直接就绪
  addConclusion(WS, t2, { summary: 'stage2 done' })
  assert.equal(getTask(WS, t3)!.status, 'todo')
  const states2 = getWorkflowStageStates(workflow)
  assert.equal(states2.stages[2]!.ready, true)

  // stage-3 完成 → 工作流 done
  addConclusion(WS, t3, { summary: 'stage3 done' })
  assert.equal(getWorkflowById(workflow.id)!.status, 'done')
})

test('驳回路径：任务保持 blocked，重新规划后再次票拟', async () => {
  registerWorkflowGateListeners()
  const { workflow } = createWorkflow(WS, {
    name: 'reject-flow',
    stages: [
      { id: 's1', title: 'R1' },
      { id: 's2', title: 'R2', dependsOn: ['s1'], gate: 'approval' }
    ]
  })
  const [t1, t2] = workflow.stages.map(st => st.taskId!)
  addConclusion(WS, t1, { summary: 'done' })
  const approval = (getTask(WS, t2)!.approvals ?? []).find(a => a.status === 'pending')!

  resolveApproval(WS, t2, approval.id, { approved: false, note: '方案不行' })
  assert.equal(getTask(WS, t2)!.status, 'blocked', '驳回后保持阻塞')
  assert.equal((getTask(WS, t2)!.approvals ?? []).find(a => a.id === approval.id)!.status, 'rejected')

  // agent 重新规划 → 重新 conclude → done 事件再触发 → 再次票拟（上一轮已 resolved 不被去重）
  addConclusion(WS, t1, { summary: 're-done with new approach' })
  const reApproval = (getTask(WS, t2)!.approvals ?? []).find(a => a.status === 'pending')
  assert.ok(reApproval, '重新票拟出现')
})

test('工作流 CRUD 与悬空降级', async () => {
  const { workflow } = createWorkflow(WS, { name: 'dangling-flow', stages: [{ title: 'X' }] })
  const { deleteTask } = await import('../../server/utils/task-service/store')
  deleteTask(WS, workflow.stages[0]!.taskId!)
  const { stages } = getWorkflowStageStates(workflow)
  assert.equal(stages[0]!.dangling, true, '任务被删显示悬空，不阻塞')

  assert.equal(listWorkflows().some(w => w.id === workflow.id), true)
  updateWorkflowStatus(workflow.id, 'archived')
  assert.equal(listWorkflows(undefined, { includeArchived: false }).some(w => w.id === workflow.id), false)
  assert.equal(deleteWorkflow(workflow.id), true)
  assert.equal(getWorkflowById(workflow.id), undefined)
})
