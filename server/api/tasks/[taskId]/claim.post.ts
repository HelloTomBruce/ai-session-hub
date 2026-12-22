import { ClaimConflictError, claimTask } from '../../../utils/task-service/store'
import { requireString, optionalString } from '../../../utils/validate'

/** 认领任务（租约锁） */
export default defineEventHandler(async (event) => {
  const taskId = getRouterParam(event, 'taskId')
  const q = getQuery(event)
  const workspacePath = requireString(q.workspacePath, { field: 'workspacePath', min: 1 })
  const body = await readJsonBody<Record<string, unknown>>(event).catch((): Record<string, unknown> => ({}))
  try {
    const result = claimTask(workspacePath, taskId!, {
      owner: requireString(body.owner ?? body.assignee, { field: 'owner', min: 1, max: 100 }),
      sessionHint: optionalString(body.sessionHint, { field: 'sessionHint', max: 200 }),
      leaseMinutes: typeof body.leaseMinutes === 'number' ? body.leaseMinutes : undefined,
      actor: optionalString(body.actor, { field: 'actor', max: 100 }) ?? 'human'
    })
    if (!result.ok) {
      throw createError({ statusCode: 409, statusMessage: 'Conflict', message: `已被 ${result.claim?.owner} 认领（租约至 ${result.claim?.leaseUntil}）`, data: { claim: result.claim } })
    }
    return { success: true, task: result.task }
  } catch (err) {
    if (err instanceof ClaimConflictError) {
      throw createError({ statusCode: 409, statusMessage: 'Conflict', message: err.message, data: { claim: err.claim } })
    }
    throw err
  }
})
