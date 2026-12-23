import { probeAllExecutors } from '../../utils/workflow-service/executors/executor-registry'

/** 执行器探测（dev 进程有完整权限，实测 pi/dsh/claude/codex 可用性） */
export default defineEventHandler(async () => {
  return { success: true, executors: await probeAllExecutors() }
})
