import { requestApproval } from '../../../utils/task-service/store'
import { requireString, optionalString, requireStringArray } from '../../../utils/validate'

/** 发起审批票拟（任务转 blocked 挂起；批红走 /resolve） */
export default defineEventHandler(async (event) => {
  const taskId = getRouterParam(event, 'taskId')
  const q = getQuery(event)
  const workspacePath = requireString(q.workspacePath, { field: 'workspacePath', min: 1 })
  const body = await readJsonBody<Record<string, unknown>>(event)
  const result = requestApproval(workspacePath, taskId!, {
    title: requireString(body.title, { field: 'title', min: 1, max: 300 }),
    detail: optionalString(body.detail, { field: 'detail', max: 20000 }),
    options: requireStringArray(body.options, { field: 'options', maxItems: 10 }),
    actor: optionalString(body.actor, { field: 'actor', max: 100 }) ?? 'human'
  })
  if (!result.ok) {
    const messages: Record<string, string> = {
      'not-found': '任务不存在',
      'pending-exists': '已有待批红审批，不能重复发起',
      'invalid': 'options 至少 2 个非空选项'
    }
    throw createError({ statusCode: 400, statusMessage: messages[result.reason] ?? result.reason })
  }
  return { success: true, approval: result.approval, task: result.task }
})
