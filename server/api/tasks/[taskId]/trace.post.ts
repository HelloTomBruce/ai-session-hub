import { addTraceRef } from '../../../utils/task-service/store'
import { requireString, optionalString } from '../../../utils/validate'

/** 挂接跨工作区痕迹引用 */
export default defineEventHandler(async (event) => {
  const taskId = getRouterParam(event, 'taskId')
  const q = getQuery(event)
  const workspacePath = requireString(q.workspacePath, { field: 'workspacePath', min: 1 })
  const body = await readJsonBody<Record<string, unknown>>(event)
  const task = addTraceRef(workspacePath, taskId!, {
    workspacePath: requireString(body.workspacePath, { field: 'workspacePath', min: 1 }),
    taskId: requireString(body.taskId, { field: 'taskId', min: 1, max: 100 }),
    note: optionalString(body.note, { field: 'note', max: 2000 })
  })
  if (!task) throw createError({ statusCode: 404, statusMessage: '任务不存在' })
  return { success: true, task }
})
