import { getRun, updateRunStatus } from '../../../utils/workflow-service/runs-store'

/** 确认启动（pending-confirm → running）；agent 发起的 run 需人确认后才 spawn */
export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id')
  const run = getRun(id!)
  if (!run) throw createError({ statusCode: 404, statusMessage: 'Run 不存在' })
  if (run.status !== 'pending-confirm') {
    throw createError({ statusCode: 400, statusMessage: `当前状态 ${run.status}，仅 pending-confirm 可确认` })
  }
  return { success: true, run: updateRunStatus(id!, 'running') }
})
