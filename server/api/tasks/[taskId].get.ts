import { getTask } from '../../utils/task-service/store'
import { requireString } from '../../utils/validate'

/** 单任务完整详情（含结论/决策/审批/检查点/痕迹） */
export default defineEventHandler((event) => {
  const taskId = getRouterParam(event, 'taskId')
  const q = getQuery(event)
  const workspacePath = requireString(q.workspacePath, { field: 'workspacePath', min: 1 })
  const task = getTask(workspacePath, taskId!)
  if (!task) throw createError({ statusCode: 404, statusMessage: '任务不存在' })
  return { success: true, task }
})
