import { listRuns } from '../../utils/workflow-service/runs-store'
import { optionalString } from '../../utils/validate'

/** Run 列表（可按 workflowId 过滤） */
export default defineEventHandler((event) => {
  const q = getQuery(event)
  const workflowId = optionalString(q.workflowId, { field: 'workflowId', max: 100 })
  return { success: true, runs: listRuns(workflowId) }
})
