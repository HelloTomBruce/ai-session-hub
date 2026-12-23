/**
 * 闸门联动监听器（RFC-003 §12.4）：W1 唯一的新状态逻辑。
 *
 * onTaskEvent done → 找到任务所属的 active 工作流阶段 → 对启用 approval 闸门的
 * 直接下游阶段任务自动票拟（blocked 挂起，RFC-002 批红语义）→ 人批准后任务
 * 恢复 → 下游依赖满足 → isTaskReady 放行。
 *
 * 防抖：requestApproval 的 pending 去重天然防抖——done 事件重复触发时
 * 二次票拟返回 pending-exists，静默跳过。
 * 驳回循环：驳回 → 任务保持 blocked → agent 重新规划 → 重新 conclude →
 * 再次触发 done → 再次票拟（上一轮审批已 resolved，不会被去重拦截）。
 *
 * 注册：经 server/plugins/workflow-gates.ts（nitro 插件）在服务进程启动时挂载，
 * 保证监听器常驻；测试直接调 registerWorkflowGateListeners()。
 */
import { onTaskEvent } from '../task-service/events'
import { getTask, requestApproval } from '../task-service/store'
import { getProjectByPath } from '../task-service/projects-store'
import { logger } from '../logger'
import { listWorkflows, updateWorkflowStatus } from './store'
import type { Workflow, WorkflowStage } from './types'

// 自持的反注册句柄集合：外部清空事件总线后再次调用会重新挂载（幂等性由
// requestApproval 的 pending 去重兜底，不会重复票拟）

/** 找到 taskId 所属的 active 工作流（及其阶段） */
function findStage(workspacePath: string, taskId: string): { workflow: Workflow, stage: WorkflowStage } | undefined {
  const project = getProjectByPath(workspacePath)
  if (!project) return undefined
  for (const wf of listWorkflows(project.id)) {
    if (wf.status !== 'active') continue
    const stage = wf.stages.find(st => st.taskId === taskId)
    if (stage) return { workflow: wf, stage }
  }
  return undefined
}

function handleTaskDone(workspacePath: string, taskId: string): void {
  const found = findStage(workspacePath, taskId)
  if (!found) return
  const { workflow, stage } = found
  const completed = getTask(workspacePath, taskId)

  // 闸门联动：对每个启用了 approval 闸门的直接下游阶段发起票拟
  for (const depStageId of findDownstreamIds(workflow, stage.id)) {
    const downstream = workflow.stages.find(st => st.id === depStageId)
    if (!downstream?.taskId || downstream.gate !== 'approval') continue
    const downstreamTask = getTask(workspacePath, downstream.taskId)
    if (!downstreamTask || ['done', 'archived'].includes(downstreamTask.status)) continue

    const result = requestApproval(workspacePath, downstream.taskId, {
      title: `闸门：「${stage.title}」已完成，是否放行「${downstream.title}」？`,
      detail: `工作流「${workflow.name}」的闸门（stage ${stage.id} → ${downstream.id}）。批准后任务自动恢复并进入就绪队列。`,
      options: ['放行', '不放行，需调整'],
      actor: 'workflow-engine'
    })
    if (result.ok) {
      logger.info(`[workflow-service] gate approval requested: ${downstream.taskId} (gate after ${taskId})`)
    } else if (result.reason === 'pending-exists') {
      // 已有票拟：防抖命中，静默跳过
    } else {
      logger.warn(`[workflow-service] gate approval skipped for ${downstream.taskId}: ${result.reason}`)
    }
  }

  // 全阶段完成 → 工作流 done
  if (completed?.status === 'done' && isWorkflowCompleteById(workflow, workspacePath)) {
    updateWorkflowStatus(workflow.id, 'done')
    logger.info(`[workflow-service] workflow ${workflow.id} done`)
  }
}

function isWorkflowCompleteById(workflow: Workflow, workspacePath: string): boolean {
  return workflow.stages.every(st =>
    st.taskId ? getTask(workspacePath, st.taskId)?.status === 'done' : false
  )
}

function findDownstreamIds(workflow: Workflow, stageId: string): string[] {
  return workflow.stages.filter(st => st.dependsOn.includes(stageId)).map(st => st.id)
}

/** 注册常驻监听器；返回反注册函数（测试用）。幂等：重复调用只挂一次。 */
const ownUnsubscribers = new Set<() => void>()

export function registerWorkflowGateListeners(): () => void {
  const off = onTaskEvent((e) => {
    if (e.type === 'done') {
      handleTaskDone(e.workspacePath, e.taskId)
    } else if (e.type === 'updated' && e.field === 'conclusion') {
      // 重规划路径：已 done 的上游任务再次 conclude（驳回后重新规划）→ 重新票拟
      handleTaskDone(e.workspacePath, e.taskId)
    }
    // deleted：W1 视图层按 dangling 降级展示，无需持久化动作
  })
  ownUnsubscribers.add(off)
  return () => {
    off()
    ownUnsubscribers.delete(off)
  }
}
