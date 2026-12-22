import { listProjects, listTasks } from '../../utils/task-service/store'

/** 项目列表（含任务状态分布聚合） */
export default defineEventHandler(() => {
  const projects = listProjects({ includeArchived: true })
  return {
    success: true,
    projects: projects.map((p) => {
      const { summary } = listTasks({ projectId: p.id }, { limit: 1 })
      return { ...p, taskSummary: summary }
    })
  }
})
