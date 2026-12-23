import { getProjectById } from '../../../utils/task-service/projects-store'
import { getProjectOverview } from '../../../utils/task-service/overview'

/** 项目进展速览：任务分布/pending 审批/最近决策/相关会话 */
export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, statusMessage: '缺少项目 ID' })
  const project = getProjectById(id)
  if (!project) throw createError({ statusCode: 404, statusMessage: '项目不存在' })
  return { success: true, overview: getProjectOverview(project) }
})
