import { getRun } from '../../utils/workflow-service/runs-store'

/** 单 Run 详情（含全部 stageRuns） */
export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id')
  const run = getRun(id!)
  if (!run) throw createError({ statusCode: 404, statusMessage: 'Run 不存在' })
  return { success: true, run }
})
