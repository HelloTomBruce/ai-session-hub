import { getHistory, getTask, listDecisions } from '../../../utils/task-service/store'
import { requireString, requireNumber } from '../../../utils/validate'

/** 任务检查点 + 决策日志（最新在前） */
export default defineEventHandler((event) => {
  const taskId = getRouterParam(event, 'taskId')
  const q = getQuery(event)
  const workspacePath = requireString(q.workspacePath, { field: 'workspacePath', min: 1 })
  if (!getTask(workspacePath, taskId!)) throw createError({ statusCode: 404, statusMessage: '任务不存在' })
  const checkpoints = getHistory(workspacePath, taskId!) ?? []
  const limit = requireNumber(q.limit, { field: 'limit', min: 1, max: 500, fallback: 50 })
  const offset = requireNumber(q.offset, { field: 'offset', min: 0, fallback: 0 })
  return {
    success: true,
    checkpoints: checkpoints.slice(offset, offset + limit),
    checkpointTotal: checkpoints.length,
    decisions: listDecisions(workspacePath, taskId!).slice(offset, offset + limit),
    decisionTotal: listDecisions(workspacePath, taskId!).length
  }
})
