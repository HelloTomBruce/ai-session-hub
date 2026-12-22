import { addDecision, supersedeDecision } from '../../../utils/task-service/store'
import { requireString, optionalString, optionalStringArray } from '../../../utils/validate'

/** 记录决策 / supersede 旧决策 */
export default defineEventHandler(async (event) => {
  const taskId = getRouterParam(event, 'taskId')
  const q = getQuery(event)
  const workspacePath = requireString(q.workspacePath, { field: 'workspacePath', min: 1 })
  const body = await readJsonBody<Record<string, unknown>>(event)
  const input = {
    title: requireString(body.title, { field: 'title', min: 1, max: 300 }),
    rationale: requireString(body.rationale, { field: 'rationale', min: 1, max: 20000 }),
    alternatives: optionalStringArray(body.alternatives, { field: 'alternatives', maxItems: 50 }),
    actor: optionalString(body.actor, { field: 'actor', max: 100 }) ?? 'human'
  }
  const supersedeId = optionalString(body.supersedeDecisionId, { field: 'supersedeDecisionId', max: 100 })
  const record = supersedeId
    ? supersedeDecision(workspacePath, taskId!, supersedeId, input)
    : addDecision(workspacePath, taskId!, input)
  if (!record) throw createError({ statusCode: 404, statusMessage: '任务或决策不存在（或已被取代）' })
  return { success: true, decision: record }
})
