import { createProject, getProjectByPath } from '../../utils/task-service/projects-store'
import { requireString, optionalString } from '../../utils/validate'

/** 创建项目 */
export default defineEventHandler(async (event) => {
  const body = await readJsonBody<Record<string, unknown>>(event)
  const name = requireString(body.name, { field: 'name', min: 1, max: 100 })
  const rootPath = requireString(body.rootPath, { field: 'rootPath', min: 1 })
  const existing = getProjectByPath(rootPath)
  if (existing) {
    throw createError({ statusCode: 409, statusMessage: 'Conflict', message: `项目已存在: ${existing.id}` })
  }
  const project = createProject({ name, rootPath, description: optionalString(body.description, { field: 'description', max: 2000 }) })
  return { success: true, project }
})
