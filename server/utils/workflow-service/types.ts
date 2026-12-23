/**
 * 工作流类型契约（RFC-003 §12）：W1 通道 A。
 * 工作流 = 「一组任务 + 依赖边 + 可选闸门」的持久化打包；
 * DAG 放行语义复用 task-service 的 isTaskReady 依赖判定，零新状态机。
 */

export interface WorkflowStage {
  id: string
  /** 引擎建任务后回填；导入既有任务的工作流可直接携带 */
  taskId?: string
  title: string
  description?: string
  priority?: 'P0' | 'P1' | 'P2'
  /** 前驱 stage id（建任务时翻译为 task dependsOn） */
  dependsOn: string[]
  /** 阶段任务 done 后对直接下游任务自动票拟（RFC-002 批红语义） */
  gate?: 'approval'
}

export interface Workflow {
  id: string
  projectId: string
  name: string
  description?: string
  stages: WorkflowStage[]
  status: 'active' | 'done' | 'archived'
  createdAt: string
  updatedAt: string
}

/** 阶段实时状态视图（getWorkflowStageStates 输出） */
export interface WorkflowStageState extends WorkflowStage {
  taskStatus?: string
  ready: boolean
  /** 被闸门票拟阻塞 */
  blockedByApproval: boolean
  /** 任务已被删除（视图降级为 dangling 提示，绝不阻塞读写） */
  dangling: boolean
}

export interface CreateWorkflowInput {
  name: string
  description?: string
  stages: Array<Partial<WorkflowStage> & { title: string }>
}
