import { deleteTask } from '../../utils/task-service/store'
import { requireString } from '../../utils/validate'

/** 删除任务 */
export default defineEventHandler((event) => {
  const taskId = getRouterParam(event, 'taskId')
  const q = getQuery(event)
  const workspacePath = requireString(q.workspacePath, { field: 'workspacePath', min: 1 })
  return { success: deleteTask(workspacePath, taskId!) }
})
