import { getRun, updateRunStatus } from '../../../utils/workflow-service/runs-store'
import { evaluateRun } from '../../../utils/workflow-service/scheduler'

/** 确认启动（pending-confirm → running）；agent 发起的 run 需人确认后才 spawn */
export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id')
  const existing = getRun(id!)
  if (!existing) throw createError({ statusCode: 404, statusMessage: 'Run 不存在' })
  if (existing.status !== 'pending-confirm') {
    throw createError({ statusCode: 400, statusMessage: `当前状态 ${existing.status}，仅 pending-confirm 可确认` })
  }
  const run = updateRunStatus(id!, 'running')
  // 确认即派发：调度器立即评估就绪阶段
  evaluateRun(id!)
  return { success: true, run }
})
