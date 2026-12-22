import { resolveApproval } from '../../../../../utils/task-service/store'
import { requireString, requireBool, optionalString } from '../../../../../utils/validate'

/**
 * 批红（仅人经前端调用；MCP 工具层不暴露 resolve——审批不能自批）。
 * 批准自动落 DecisionRecord 并恢复任务状态；触发 approval-resolved 事件
 * （工作流闸门放行的唯一通道，RFC-002 §12.3）。
 */
export default defineEventHandler(async (event) => {
  const taskId = getRouterParam(event, 'taskId')
  const approvalId = getRouterParam(event, 'approvalId')
  const q = getQuery(event)
  const workspacePath = requireString(q.workspacePath, { field: 'workspacePath', min: 1 })
  const body = await readJsonBody<Record<string, unknown>>(event)
  const result = resolveApproval(workspacePath, taskId!, approvalId!, {
    approved: requireBool(body.approved, 'approved'),
    optionId: optionalString(body.optionId, { field: 'optionId', max: 100 }),
    note: optionalString(body.note, { field: 'note', max: 2000 }),
    actor: optionalString(body.actor, { field: 'actor', max: 100 }) ?? 'human'
  })
  if (!result.ok) {
    const messages: Record<string, string> = {
      'not-found': '审批不存在',
      'not-pending': '该审批已处理或不存在',
      'invalid-option': '必须选择一个有效选项'
    }
    throw createError({ statusCode: 400, statusMessage: messages[result.reason] ?? result.reason })
  }
  return { success: true, approval: result.approval, task: result.task, decision: result.decision }
})
