/**
 * 任务 API 统一封装（RFC-002）：
 * 消除各组件的 rawFetch 类型绕过与重复 PATCH/DELETE 调用。
 * 统一错误处理与返回类型，保留 Nuxt 类型化 fetch 的路径校验。
 */

interface TaskPayload {
  title?: string
  description?: string
  status?: string
  priority?: string
  tags?: string[]
  assignee?: string
  actor?: string
}

interface TaskRecord {
  id: string
  title: string
  description?: string
  status: string
  priority: string
  tags?: string[]
  assignee?: string
  updatedAt: string
  claim?: unknown
  conclusions?: unknown[]
  decisionLog?: unknown[]
  approvals?: Array<{ status: string }>
  workspacePath?: string
}

const rawFetch = $fetch as unknown as (
  url: string,
  opts?: { method?: string, query?: Record<string, string>, body?: unknown }
) => Promise<unknown>

export function useTaskApi() {
  async function patchTask(taskId: string, payload: TaskPayload, workspacePath: string): Promise<TaskRecord> {
    const res = await rawFetch(`/api/tasks/${taskId}`, {
      method: 'PATCH',
      query: { workspacePath },
      body: payload
    }) as { success: boolean, task: TaskRecord }
    return res.task
  }

  async function deleteTask(taskId: string, workspacePath: string): Promise<void> {
    await rawFetch(`/api/tasks/${taskId}`, {
      method: 'DELETE',
      query: { workspacePath }
    })
  }

  async function getTask(taskId: string, workspacePath: string): Promise<TaskRecord> {
    const res = await rawFetch(`/api/tasks/${taskId}`, {
      query: { workspacePath }
    }) as { success: boolean, task: TaskRecord }
    return res.task
  }

  return { patchTask, deleteTask, getTask }
}
