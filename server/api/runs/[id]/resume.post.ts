import { resumeRun } from '../../../utils/workflow-service/scheduler'

/** 恢复 Run（立即重评） */
export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id')
  const run = resumeRun(id!)
  if (!run) throw createError({ statusCode: 400, statusMessage: '仅 paused 状态可恢复' })
  return { success: true, run }
})
