import { getProjectById, updateProject } from '../../utils/task-service/projects-store'
import { optionalString, optionalBool } from '../../utils/validate'

/** 更新项目（名称/描述/归档） */
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, statusMessage: '缺少项目 ID' })
  const project = getProjectById(id)
  if (!project) throw createError({ statusCode: 404, statusMessage: '项目不存在' })
  const body = await readJsonBody<Record<string, unknown>>(event)
  const updated = updateProject(id, {
    name: optionalString(body.name, { field: 'name', min: 1, max: 100 }),
    description: optionalString(body.description, { field: 'description', max: 2000 }),
    ...(optionalBool(body.archived, 'archived') === true ? { status: 'archived' as const } : {})
  })
  return { success: true, project: updated }
})
