import { createRun } from '../../../utils/workflow-service/runs-store'
import { evaluateRun } from '../../../utils/workflow-service/scheduler'
import { getWorkflowById } from '../../../utils/workflow-service/store'
import { optionalString } from '../../../utils/validate'

/** 启动 Run（人工启动跳过确认，创建即 running；agent 启动走 MCP 带 pending-confirm） */
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const workflow = getWorkflowById(id!)
  if (!workflow) throw createError({ statusCode: 404, statusMessage: '工作流不存在' })
  const body = await readJsonBody<Record<string, unknown>>(event).catch((): Record<string, unknown> => ({}))
  const executor = optionalString(body.executor, { field: 'executor', max: 40 })
  const run = createRun({ workflowId: id!, status: 'running' })
  // 人工启动：创建即派发就绪阶段
  evaluateRun(run.id)
  return {
    success: true,
    run,
    ...(executor ? { preferredExecutor: executor, message: 'W3 调度器上线后按 executor 自动派发；当前派发走 dispatch 端点' } : {})
  }
})
