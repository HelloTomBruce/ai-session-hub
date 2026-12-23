import { pauseRun } from '../../../utils/workflow-service/scheduler'

/** 暂停 Run（不再派发新阶段；运行中的进程不杀） */
export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id')
  const run = pauseRun(id!)
  if (!run) throw createError({ statusCode: 400, statusMessage: '仅 running 状态可暂停' })
  return { success: true, run }
})
