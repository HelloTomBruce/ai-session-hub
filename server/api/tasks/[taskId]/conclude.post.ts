import { addConclusion } from '../../../utils/task-service/store'
import { requireString, optionalString, requireStringArray } from '../../../utils/validate'

/** 结单（默认转 done；targetStatus=review 供人工复核） */
export default defineEventHandler(async (event) => {
  const taskId = getRouterParam(event, 'taskId')
  const q = getQuery(event)
  const workspacePath = requireString(q.workspacePath, { field: 'workspacePath', min: 1 })
  const body = await readJsonBody<Record<string, unknown>>(event)
  const task = addConclusion(workspacePath, taskId!, {
    summary: requireString(body.summary, { field: 'summary', min: 1, max: 20000 }),
    deliverables: Array.isArray(body.deliverables) ? requireStringArray(body.deliverables, { field: 'deliverables', maxItems: 100 }) : undefined,
    insights: Array.isArray(body.insights) ? requireStringArray(body.insights, { field: 'insights', maxItems: 100 }) : undefined,
    source: optionalString(body.source, { field: 'source', max: 10, oneOf: ['agent', 'engine', 'human'] }) as 'agent' | 'engine' | 'human' | undefined,
    targetStatus: optionalString(body.targetStatus, { field: 'targetStatus', max: 10, oneOf: ['done', 'review'] }) === 'review' ? 'review' : undefined,
    actor: optionalString(body.actor, { field: 'actor', max: 100 }) ?? 'human'
  })
  if (!task) throw createError({ statusCode: 404, statusMessage: '任务不存在' })
  return { success: true, task }
})
