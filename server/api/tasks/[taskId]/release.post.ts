import { releaseTask } from '../../../utils/task-service/store'
import { requireString } from '../../../utils/validate'

/** 释放认领锁 */
export default defineEventHandler(async (event) => {
  const taskId = getRouterParam(event, 'taskId')
  const q = getQuery(event)
  const workspacePath = requireString(q.workspacePath, { field: 'workspacePath', min: 1 })
  const body = await readJsonBody<Record<string, unknown>>(event).catch((): Record<string, unknown> => ({}))
  const result = releaseTask(workspacePath, taskId!, { owner: requireString(body.owner, { field: 'owner', min: 1, max: 100 }) })
  if (!result.ok) {
    throw createError({ statusCode: 409, statusMessage: 'Conflict', message: `锁由 ${result.claim?.owner} 持有，不能释放他人的锁` })
  }
  return { success: true, task: result.task }
})
