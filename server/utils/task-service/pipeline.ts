/**
 * 任务管道纯逻辑（自 dsh-workspace-tasks store/pipeline.ts 移植）。
 * 无宿主 IO，node:test 直测。
 */
import type {
  ProjectTask,
  SummaryReportOptions,
  SummaryReportSection,
  TaskClaim
} from './types'

export const DEFAULT_LEASE_MINUTES = 60
export const MIN_LEASE_MINUTES = 1
export const MAX_LEASE_MINUTES = 240

/** 认领锁惰性判定：租约未过期即活跃。now 可注入便于测试。 */
export function isClaimActive(claim: TaskClaim | undefined, now: Date = new Date()): boolean {
  if (!claim) return false
  const leaseEnd = new Date(claim.leaseUntil).getTime()
  if (Number.isNaN(leaseEnd)) return false
  return leaseEnd > now.getTime()
}

/** 规范化租约分钟数：缺省用默认值，越界收敛到 [MIN, MAX] */
export function normalizeLeaseMinutes(input?: number): number {
  if (typeof input !== 'number' || !Number.isFinite(input)) return DEFAULT_LEASE_MINUTES
  const rounded = Math.floor(input)
  return Math.min(MAX_LEASE_MINUTES, Math.max(MIN_LEASE_MINUTES, rounded))
}

/** 停滞检测：in_progress 超过 staleHours 无新检查点即停滞（与租约互补） */
export function isTaskStale(task: ProjectTask, staleHours: number, now: Date = new Date()): boolean {
  if (task.status !== 'in_progress') return false
  if (!Number.isFinite(staleHours) || staleHours <= 0) return false
  const lastActivity = task.history?.[0]?.at ?? task.updatedAt
  const lastMs = new Date(lastActivity).getTime()
  if (Number.isNaN(lastMs)) return false
  return now.getTime() - lastMs > staleHours * 3_600_000
}

export function getTaskDependencyStatus(
  task: ProjectTask,
  allTasks: ProjectTask[]
): { isReady: boolean, unfulfilledDeps: string[] } {
  if (!task.dependsOn || task.dependsOn.length === 0) {
    return { isReady: true, unfulfilledDeps: [] }
  }
  const taskMap = new Map<string, ProjectTask>()
  for (const t of allTasks) taskMap.set(t.id, t)
  const unfulfilledDeps: string[] = []
  for (const depId of task.dependsOn) {
    const depTask = taskMap.get(depId)
    if (!depTask || depTask.status !== 'done') unfulfilledDeps.push(depId)
  }
  return { isReady: unfulfilledDeps.length === 0, unfulfilledDeps }
}

/**
 * 已就绪 = 未完成、未被闸门票拟挂起（blocked = 等人批红，agent 不可领取）
 * 且依赖全部 done。
 */
export function isTaskReady(task: ProjectTask, allTasks: ProjectTask[]): boolean {
  if (task.status === 'done' || task.status === 'archived' || task.status === 'blocked') return false
  return getTaskDependencyStatus(task, allTasks).isReady
}

const PRIORITY_WEIGHT: Record<string, number> = { P0: 3, P1: 2, P2: 1 }

/**
 * 就绪任务列表：排除 done/archived、依赖未满足、被【他人】活跃锁定的任务；
 * 排序 P0 > P1 > P2，再按创建时间升序。
 */
export function getReadyTasks(
  tasks: ProjectTask[],
  opts?: { owner?: string, now?: Date }
): ProjectTask[] {
  const now = opts?.now ?? new Date()
  const readyList = tasks.filter((task) => {
    if (!isTaskReady(task, tasks)) return false
    if (isClaimActive(task.claim, now) && task.claim!.owner !== opts?.owner) return false
    return true
  })
  return readyList.sort((a, b) => {
    const weightA = PRIORITY_WEIGHT[a.priority] ?? 0
    const weightB = PRIORITY_WEIGHT[b.priority] ?? 0
    if (weightA !== weightB) return weightB - weightA
    return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  })
}

/** 状态计数汇总（不含筛选，反映范围全集） */
export function computeSummary(tasks: ProjectTask[]) {
  const summary = {
    total: tasks.length,
    todo: 0,
    inProgress: 0,
    review: 0,
    done: 0,
    blocked: 0,
    archived: 0
  }
  for (const t of tasks) {
    if (t.status === 'todo') summary.todo++
    else if (t.status === 'in_progress') summary.inProgress++
    else if (t.status === 'review') summary.review++
    else if (t.status === 'done') summary.done++
    else if (t.status === 'blocked') summary.blocked++
    else if (t.status === 'archived') summary.archived++
  }
  return summary
}

/**
 * 交付总结报告生成器（Markdown，自插件版移植）。
 */
export function generateWorkspaceSummaryReport(
  tasks: ProjectTask[],
  scopeTitle?: string,
  options?: SummaryReportOptions
): string {
  const now = new Date().toISOString().replace('T', ' ').substring(0, 19)

  const requestedIds = new Set((options?.taskIds ?? []).map(id => id.trim()).filter(Boolean))
  let activeTasks = tasks.filter(t => t.status !== 'archived')
  if (requestedIds.size > 0) activeTasks = activeTasks.filter(t => requestedIds.has(t.id))
  if (options?.since?.trim()) {
    const sinceMs = Date.parse(options.since.trim())
    if (Number.isNaN(sinceMs)) throw new Error('\'since\' must be a valid date/time string')
    activeTasks = activeTasks.filter((t) => {
      const ts = Date.parse(t.updatedAt)
      return !Number.isNaN(ts) && ts >= sinceMs
    })
  }
  const requestedSections = new Set<SummaryReportSection>(
    options?.sections && options.sections.length > 0
      ? options.sections
      : ['deliverables', 'insights', 'completed', 'pending']
  )
  const total = activeTasks.length
  const doneTasks = activeTasks.filter(t => t.status === 'done')
  const inProgressTasks = activeTasks.filter(t => t.status === 'in_progress')
  const reviewTasks = activeTasks.filter(t => t.status === 'review')
  const todoTasks = activeTasks.filter(t => t.status === 'todo')
  const blockedTasks = activeTasks.filter(t => t.status === 'blocked')

  const deliverableMap = new Map<string, string[]>()
  const allInsights: Array<{ insight: string, taskId: string }> = []
  for (const t of activeTasks) {
    for (const c of t.conclusions || []) {
      for (const d of c.deliverables || []) {
        const trimmed = d.trim()
        if (!trimmed) continue
        const list = deliverableMap.get(trimmed) || []
        if (!list.includes(t.id)) list.push(t.id)
        deliverableMap.set(trimmed, list)
      }
      for (const i of c.insights || []) {
        const trimmed = i.trim()
        if (trimmed) allInsights.push({ insight: trimmed, taskId: t.id })
      }
    }
  }

  const lines: string[] = []
  lines.push(`# 🚀 工作区交付与工程总结报告`)
  lines.push(`> **生成时间**: ${now}  `)
  if (scopeTitle) lines.push(`> **范围**: \`${scopeTitle}\`  `)
  lines.push(
    `> **统计概览**: 共 **${total}** 个任务 | ✅ 已完成 **${doneTasks.length}** | ⚡ 进行中 **${inProgressTasks.length}** | 🔍 审查 **${reviewTasks.length}** | 📋 待办 **${todoTasks.length}** | 🔒 阻塞 **${blockedTasks.length}**\n`
  )

  if (requestedSections.has('deliverables')) {
    lines.push(`## 📦 核心产出交付物 (Deliverables)`)
    if (deliverableMap.size === 0) {
      lines.push(`*暂无已登记的交付物文件。*\n`)
    } else {
      for (const [filePath, taskIds] of deliverableMap.entries()) {
        lines.push(`- \`${filePath}\` *(关联任务: ${taskIds.join(', ')})*`)
      }
      lines.push('')
    }
  }

  if (requestedSections.has('insights')) {
    lines.push(`## 💡 经验沉淀与避坑心得 (Consolidated Insights)`)
    if (allInsights.length === 0) {
      lines.push(`*暂无已沉淀的避坑经验。*\n`)
    } else {
      allInsights.forEach((item, idx) => {
        lines.push(`${idx + 1}. **[${item.taskId}]** ${item.insight}`)
      })
      lines.push('')
    }
  }

  if (requestedSections.has('completed')) {
    lines.push(`## ✅ 已完成任务清单 (Completed Tasks)`)
    if (doneTasks.length === 0) {
      lines.push(`*暂无已完成任务。*\n`)
    } else {
      for (const t of doneTasks) {
        const tagStr = t.tags && t.tags.length > 0 ? ` \`[${t.tags.join(' | ')}]\`` : ''
        lines.push(`### [${t.priority}] ${t.id}: ${t.title}${tagStr}`)
        if (t.description) lines.push(`${t.description}\n`)
        if (t.conclusions && t.conclusions.length > 0) {
          lines.push(`- **执行结论**:`)
          for (const c of t.conclusions) {
            lines.push(`  - **摘要**: ${c.summary}`)
            if (c.deliverables && c.deliverables.length > 0) {
              lines.push(`  - **交付文件**: ${c.deliverables.map(d => `\`${d}\``).join(', ')}`)
            }
          }
        }
        lines.push('')
      }
    }
  }

  const pendingTasks = [...inProgressTasks, ...reviewTasks, ...todoTasks, ...blockedTasks]
  if (requestedSections.has('pending') && pendingTasks.length > 0) {
    lines.push(`## ⏳ 待处理任务 (Pending Tasks)`)
    for (const t of pendingTasks) {
      const tagStr = t.tags && t.tags.length > 0 ? ` \`[${t.tags.join(' | ')}]\`` : ''
      const depStr = t.dependsOn && t.dependsOn.length > 0 ? ` *(依赖: ${t.dependsOn.join(', ')})*` : ''
      lines.push(
        `- **[${t.status.toUpperCase()}]** [${t.priority}] **${t.id}**: ${t.title}${tagStr}${depStr}`
      )
    }
    lines.push('')
  }

  return lines.join('\n')
}
