import { getProjectTaskSummaries } from '../../utils/task-service/store'
import { listProjects } from '../../utils/task-service/projects-store'

/**
 * 项目列表（含任务状态分布聚合，单条 GROUP BY）。
 * 不做会话识别副作用——识别走 POST /api/projects/discover（显式/前端按钮/启动钩子）。
 */
export default defineEventHandler(() => {
  const projects = listProjects({ includeArchived: true })
  const summaries = getProjectTaskSummaries()
  return {
    success: true,
    projects: projects.map(p => ({ ...p, taskSummary: summaries[p.id] ?? {
      total: 0, todo: 0, inProgress: 0, review: 0, done: 0, blocked: 0, archived: 0
    } }))
  }
})
