import { listProjects, listTasks } from '../../utils/task-service/store'
import { syncProjectsFromSessions } from '../../utils/task-service/project-discovery'
import { optionalBool } from '../../utils/validate'

/** 项目列表（含任务状态分布聚合）；默认先从会话 cwd 自动识别补建项目 */
export default defineEventHandler((event) => {
  const q = getQuery(event)
  if (optionalBool(q.sync, 'sync') !== false) {
    syncProjectsFromSessions({ minSessions: 2 })
  }
  const projects = listProjects({ includeArchived: true })
  return {
    success: true,
    projects: projects.map((p) => {
      const { summary } = listTasks({ projectId: p.id }, { limit: 1 })
      return { ...p, taskSummary: summary }
    })
  }
})
