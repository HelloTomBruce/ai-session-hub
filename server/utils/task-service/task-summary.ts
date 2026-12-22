/**
 * 任务摘要投影（自插件 task-summary.ts 移植）：
 * 完整 ProjectTask → 精简 TaskSummary，剥离会持续增长的内容。
 */
import type { ProjectTask, TaskSummary } from './types'

const DESCRIPTION_PREVIEW_MAX_CHARS = 160

export function toTaskSummary(task: ProjectTask): TaskSummary {
  const description = task.description?.trim()
  const descriptionPreview
    = description && description.length > DESCRIPTION_PREVIEW_MAX_CHARS
      ? `${description.slice(0, DESCRIPTION_PREVIEW_MAX_CHARS)}…`
      : description
  const latestConclusion = task.conclusions?.[0]

  return {
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority,
    ...(descriptionPreview ? { descriptionPreview } : {}),
    ...(task.tags && task.tags.length > 0 ? { tags: [...task.tags] } : {}),
    ...(task.assignee ? { assignee: task.assignee } : {}),
    ...(task.dependsOn && task.dependsOn.length > 0 ? { dependsOn: [...task.dependsOn] } : {}),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    ...(task.claim ? { claim: { ...task.claim } } : {}),
    ...(task.runTarget ? { runTarget: { ...task.runTarget } } : {}),
    conclusionCount: task.conclusions?.length ?? 0,
    ...(latestConclusion
      ? {
          latestConclusion: {
            id: latestConclusion.id,
            summary: latestConclusion.summary,
            completedAt: latestConclusion.completedAt
          }
        }
      : {}),
    decisionCount: task.decisionLog?.length ?? 0,
    pendingApprovalCount: (task.approvals ?? []).filter(a => a.status === 'pending').length,
    ...(task.traceRefs && task.traceRefs.length > 0 ? { traceRefCount: task.traceRefs.length } : {})
  }
}
