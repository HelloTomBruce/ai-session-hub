import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  computeSummary,
  generateWorkspaceSummaryReport,
  getReadyTasks,
  isClaimActive,
  isTaskReady,
  isTaskStale,
  normalizeLeaseMinutes
} from '../../server/utils/task-service/pipeline'
import type { ProjectTask } from '../../server/utils/task-service/types'

function mkTask(partial: Partial<ProjectTask> & { id: string }): ProjectTask {
  return {
    title: `task ${partial.id}`,
    status: 'todo',
    priority: 'P1',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    conclusions: [],
    ...partial
  }
}

test('isClaimActive: 惰性租约判定', () => {
  const now = new Date('2026-12-22T10:00:00.000Z')
  assert.equal(isClaimActive(undefined, now), false)
  assert.equal(
    isClaimActive({ owner: 'a', claimedAt: 'x', leaseUntil: '2026-12-22T10:00:01.000Z' }, now),
    true
  )
  assert.equal(
    isClaimActive({ owner: 'a', claimedAt: 'x', leaseUntil: '2026-12-22T09:59:59.000Z' }, now),
    false
  )
  assert.equal(isClaimActive({ owner: 'a', claimedAt: 'x', leaseUntil: 'not-a-date' }, now), false)
})

test('normalizeLeaseMinutes: 缺省与越界收敛', () => {
  assert.equal(normalizeLeaseMinutes(), 60)
  assert.equal(normalizeLeaseMinutes(Number.NaN), 60)
  assert.equal(normalizeLeaseMinutes(0), 1)
  assert.equal(normalizeLeaseMinutes(999), 240)
  assert.equal(normalizeLeaseMinutes(30.9), 30)
})

test('依赖就绪判定与排序', () => {
  const a = mkTask({ id: 'TASK-001', status: 'done' })
  const b = mkTask({ id: 'TASK-002', dependsOn: ['TASK-001'] })
  const c = mkTask({ id: 'TASK-003', dependsOn: ['TASK-001', 'TASK-002'], priority: 'P0' })
  const d = mkTask({ id: 'TASK-004', dependsOn: ['TASK-009'] })

  assert.equal(isTaskReady(b, [a, b, c, d]), true)
  assert.equal(isTaskReady(c, [a, b, c, d]), false)
  assert.equal(isTaskReady(d, [a, b, c, d]), false)
  assert.equal(isTaskReady(a, [a, b, c, d]), false, 'done 任务不算就绪')

  const ready = getReadyTasks([c, d, b, a], { owner: 'agent@x' })
  assert.deepEqual(ready.map(t => t.id), ['TASK-002'])
})

test('他人活跃锁排除；本人锁不排除', () => {
  const t1 = mkTask({
    id: 'TASK-001',
    claim: { owner: 'other', claimedAt: 'x', leaseUntil: '2999-01-01T00:00:00.000Z' }
  })
  const t2 = mkTask({
    id: 'TASK-002',
    claim: { owner: 'me', claimedAt: 'x', leaseUntil: '2999-01-01T00:00:00.000Z' }
  })
  const ready = getReadyTasks([t1, t2], { owner: 'me' })
  assert.deepEqual(ready.map(t => t.id), ['TASK-002'])
})

test('isTaskStale: 停滞检测', () => {
  const now = new Date('2026-12-22T12:00:00.000Z')
  const stale = mkTask({
    id: 'TASK-001',
    status: 'in_progress',
    updatedAt: '2026-12-22T06:00:00.000Z'
  })
  const fresh = mkTask({
    id: 'TASK-002',
    status: 'in_progress',
    history: [{ at: '2026-12-22T11:30:00.000Z', field: 'status', from: '', to: '' }],
    updatedAt: '2026-12-22T06:00:00.000Z'
  })
  const todo = mkTask({ id: 'TASK-003' })
  assert.equal(isTaskStale(stale, 5, now), true)
  assert.equal(isTaskStale(fresh, 5, now), false, '以最新检查点为准')
  assert.equal(isTaskStale(todo, 5, now), false, '仅 in_progress 参与停滞判定')
})

test('computeSummary 状态计数', () => {
  const summary = computeSummary([
    mkTask({ id: '1', status: 'todo' }),
    mkTask({ id: '2', status: 'in_progress' }),
    mkTask({ id: '3', status: 'in_progress' }),
    mkTask({ id: '4', status: 'done' }),
    mkTask({ id: '5', status: 'blocked' }),
    mkTask({ id: '6', status: 'archived' })
  ])
  assert.deepEqual(summary, {
    total: 6, todo: 1, inProgress: 2, review: 0, done: 1, blocked: 1, archived: 1
  })
})

test('报告生成：交付物聚合与分区过滤', () => {
  const tasks = [
    mkTask({
      id: 'TASK-001',
      status: 'done',
      conclusions: [
        {
          id: 'c1',
          summary: 'done work',
          deliverables: ['src/a.ts', 'src/b.ts'],
          insights: ['坑一'],
          completedAt: '2026-12-02T00:00:00.000Z'
        }
      ]
    }),
    mkTask({ id: 'TASK-002', status: 'todo', dependsOn: ['TASK-001'] })
  ]
  const report = generateWorkspaceSummaryReport(tasks, '/tmp/ws')
  assert.ok(report.includes('src/a.ts'))
  assert.ok(report.includes('坑一'))
  assert.ok(report.includes('TASK-002'))

  const onlyPending = generateWorkspaceSummaryReport(tasks, undefined, { sections: ['pending'] })
  assert.ok(onlyPending.includes('待处理任务'))
  assert.ok(!onlyPending.includes('src/a.ts'))
})
