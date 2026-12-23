/**
 * 任务事件总线（RFC-002 §12.3）：工作流调度器（RFC-003）的 DAG 放行与
 * 批红闸门放行均依赖此处事件，全程事件驱动、不轮询。
 *
 * 设计要点（沿用插件版钩子模式）：
 * - 监听器同步调用、异常隔离（不影响主流程），异步工作由监听方 fire-and-forget
 * - 事件只含 ID 引用不含快照，消费方经 task-service 自查
 * - approval-resolved 是批红闸门的唯一放行通道（REST 批红端点必须触发）
 */
import { logger } from '../logger'

export interface TaskEventData {
  projectId?: string
  workspacePath: string
  taskId: string
}

export type TaskEvent
  = | ({ type: 'created' } & TaskEventData)
    | ({ type: 'updated', field: string } & TaskEventData)
    | ({ type: 'done' } & TaskEventData)
    | ({ type: 'deleted' } & TaskEventData)
    | ({ type: 'approval-resolved', approved: boolean, optionId?: string } & TaskEventData)

type TaskEventListener = (event: TaskEvent) => void

const listeners = new Set<TaskEventListener>()

export function onTaskEvent(listener: TaskEventListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function emitTaskEvent(event: TaskEvent): void {
  for (const listener of listeners) {
    try {
      listener(event)
    } catch (err) {
      // 事件消费方异常绝不上抛：调度器/通知器的失败不能阻塞任务主流程
      logger.error('[task-service] onTaskEvent listener error:', err)
    }
  }
}

/** 测试辅助：清空监听器（仅测试使用） */
export function clearTaskEventListenersForTest(): void {
  listeners.clear()
}
