import { deleteWorkflow } from '../../utils/workflow-service/store'

/** 删除工作流记录（阶段任务保留） */
export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, statusMessage: '缺少工作流 ID' })
  return { success: deleteWorkflow(id) }
})
