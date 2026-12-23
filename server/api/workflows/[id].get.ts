import { getWorkflowById, getWorkflowStageStates } from '../../utils/workflow-service/store'

/** 单工作流 DAG 状态视图 */
export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, statusMessage: '缺少工作流 ID' })
  const workflow = getWorkflowById(id)
  if (!workflow) throw createError({ statusCode: 404, statusMessage: '工作流不存在' })
  const { stages, workspacePath } = getWorkflowStageStates(workflow)
  return { success: true, workflow, stages, workspacePath }
})
