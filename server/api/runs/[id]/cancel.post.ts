import { cancelRun } from '../../../utils/workflow-service/scheduler'

/** 取消 Run（kill 运行中进程树；pending 阶段取消；已完成保留；任务释放租约） */
export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id')
  const run = cancelRun(id!)
  if (!run) throw createError({ statusCode: 404, statusMessage: 'Run 不存在' })
  return { success: true, run }
})
