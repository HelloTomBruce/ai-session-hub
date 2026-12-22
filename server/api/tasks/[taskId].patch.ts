import { ClaimConflictError, updateTask } from '../../utils/task-service/store'
import { requireString, optionalString } from '../../utils/validate'
import { normalizeRunTarget } from '../../utils/task-service/types'
import type { TaskStatus } from '../../utils/task-service/types'

/** 更新任务（状态流转自动认领/释放锁） */
export default defineEventHandler(async (event) => {
  const taskId = getRouterParam(event, 'taskId')
  const q = getQuery(event)
  const workspacePath = requireString(q.workspacePath, { field: 'workspacePath', min: 1 })
  const body = await readJsonBody<Record<string, unknown>>(event)
  try {
    const task = updateTask(workspacePath, taskId!, {
      title: optionalString(body.title, { field: 'title', min: 1, max: 300 }),
      description: optionalString(body.description, { field: 'description', max: 20000 }),
      status: optionalString(body.status, { field: 'status', max: 20, oneOf: ['todo', 'in_progress', 'review', 'done', 'blocked', 'archived'] }) as TaskStatus | undefined,
      priority: optionalString(body.priority, { field: 'priority', max: 2, oneOf: ['P0', 'P1', 'P2'] }) as 'P0' | 'P1' | 'P2' | undefined,
      tags: Array.isArray(body.tags) ? (body.tags as string[]).map(String) : undefined,
      assignee: optionalString(body.assignee, { field: 'assignee', max: 100 }),
      dependsOn: Array.isArray(body.dependsOn) ? (body.dependsOn as string[]).map(String) : undefined,
      runTarget: body.runTarget === null ? null : normalizeRunTarget(body.runTarget)
    }, {
      claimOwner: optionalString(body.claimOwner, { field: 'claimOwner', max: 100 }) ?? 'web',
      leaseMinutes: typeof body.leaseMinutes === 'number' ? body.leaseMinutes : undefined,
      actor: optionalString(body.actor, { field: 'actor', max: 100 }) ?? 'human'
    })
    if (!task) throw createError({ statusCode: 404, statusMessage: '任务不存在' })
    return { success: true, task }
  } catch (err) {
    if (err instanceof ClaimConflictError) {
      throw createError({ statusCode: 409, statusMessage: 'Conflict', message: err.message, data: { claim: err.claim } })
    }
    throw err
  }
})
