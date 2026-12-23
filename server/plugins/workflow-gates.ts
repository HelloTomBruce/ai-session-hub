import { registerWorkflowGateListeners } from '../utils/workflow-service/gates'

/**
 * 工作流闸门联动监听器（RFC-003 W1）：服务进程启动时常驻挂载。
 * 闸门逻辑见 workflow-service/gates.ts。
 */
export default defineNitroPlugin(() => {
  registerWorkflowGateListeners()
})
