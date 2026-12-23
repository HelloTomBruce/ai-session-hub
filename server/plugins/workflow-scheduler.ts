import { startScheduler } from '../utils/workflow-service/scheduler'

/**
 * 工作流调度器（RFC-003 W3）：启动时常驻——崩溃恢复 + 事件驱动 evaluateRun。
 */
export default defineNitroPlugin(() => {
  startScheduler()
})
