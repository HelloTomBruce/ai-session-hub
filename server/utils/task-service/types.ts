/**
 * 工作区任务类型契约（自 dsh-workspace-tasks 插件 store/types.ts 移植）。
 *
 * 移植原则：与插件版语义完全同构，保证 SOP 与工具参数集平移；
 * 差异点均标注 RFC 编号：
 * - ProjectTask.meta：RFC-003 前瞻（工作流 stage/run 反向引用，透传存取）
 * - TaskConclusion.source：RFC-002 §12.2（agent/engine/human 来源标记）
 *
 * 本文件保持纯类型与纯函数，无宿主 IO。
 */

export type TaskStatus = 'todo' | 'in_progress' | 'review' | 'done' | 'blocked' | 'archived'
export type TaskPriority = 'P0' | 'P1' | 'P2'

/**
 * 续跑目的地（沿用插件语义；session-hub 侧仅作元数据保存，派发由各宿主自行实现）。
 */
export type RunTarget = { kind: 'new' } | { kind: 'session', sessionId: string }

/** 宽松校验并归一化 runTarget：非法输入返回 undefined（调用方决定丢弃或忽略） */
export function normalizeRunTarget(value: unknown): RunTarget | undefined {
  if (!value || typeof value !== 'object') return undefined
  const v = value as { kind?: unknown, sessionId?: unknown }
  if (v.kind === 'new') return { kind: 'new' }
  if (v.kind === 'session' && typeof v.sessionId === 'string' && v.sessionId.trim()) {
    return { kind: 'session', sessionId: v.sessionId.trim() }
  }
  return undefined
}

/** 结论来源（RFC-002 §12.2）：engine = 工作流引擎代写，UI 徽标区分、默认不自动 done */
export type ConclusionSource = 'agent' | 'engine' | 'human'

export interface TaskConclusion {
  id: string
  summary: string
  deliverables?: string[]
  insights?: string[]
  completedAt: string
  source?: ConclusionSource
}

/** 过程检查点：任务字段变更的 append-only 事件记录 */
export interface TaskCheckpoint {
  at: string
  field: string
  from: string
  to: string
  actor?: string
}

/**
 * 跨工作区痕迹引用：只读引用另一个工作区的任务，可悬挂（dangling），绝不阻塞读写。
 */
export interface TraceRef {
  workspacePath: string
  taskId: string
  note?: string
  resolved?: { title: string, latestSummary?: string, dangling?: true }
}

/**
 * 决策记录：自包含、append-only、不可原地改写，只能被 supersede。
 * sessionId 仅为装饰性溯源线索，可悬挂，绝不作为读取依赖。
 */
export interface DecisionRecord {
  id: string
  title: string
  rationale: string
  alternatives?: string[]
  actor?: string
  sessionId?: string
  supersededBy?: string
  decidedAt: string
}

/**
 * 任务认领锁：多 Agent 会话并行时防止同时认领同一任务。
 * 租约过期后在读取路径惰性判定释放（无定时器）。owner 为自由文本
 * （如 "agent@a1b2c3d4" 或工作流引擎的 "workflow-engine"，RFC-002 §12.4）。
 */
export interface TaskClaim {
  owner: string
  sessionHint?: string
  claimedAt: string
  /** ISO 时间，过期即视为释放 */
  leaseUntil: string
}

export interface ApprovalOption {
  id: string
  label: string
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected'

/**
 * 决策请求（票拟→批红）：任务随即转入 blocked 挂起（零消耗），等待人批红。
 * 批准后自动落一条 DecisionRecord；驳回不落决策。同一任务同时至多一条 pending。
 * resolve 只能由人经 REST 完成——MCP 工具层不暴露（审批不能自批）。
 */
export interface ApprovalRequest {
  id: string
  title: string
  detail?: string
  options: ApprovalOption[]
  status: ApprovalStatus
  resumeStatus: TaskStatus
  resolvedOptionId?: string
  resolveNote?: string
  decisionId?: string
  createdAt: string
  resolvedAt?: string
}

export interface ProjectTask {
  id: string
  title: string
  description?: string
  status: TaskStatus
  priority: TaskPriority
  tags?: string[]
  assignee?: string
  dependsOn?: string[]
  createdAt: string
  updatedAt: string
  conclusions: TaskConclusion[]
  decisionLog?: DecisionRecord[]
  history?: TaskCheckpoint[]
  traceRefs?: TraceRef[]
  claim?: TaskClaim
  approvals?: ApprovalRequest[]
  runTarget?: RunTarget
  /** RFC-002 §12.1：自由扩展列（工作流引擎写 runId/stageId 等），任务服务透传不感知 */
  meta?: Record<string, unknown>
}

export interface Project {
  id: string
  name: string
  /** 项目根目录绝对路径（归一化），唯一 */
  rootPath: string
  description?: string
  status: 'active' | 'archived'
  /** auto = 从会话 cwd 自动识别；manual = 用户/agent 显式创建（缺省 manual 兼容旧行） */
  source?: 'auto' | 'manual'
  createdAt: string
  updatedAt: string
}

export interface WorkspaceTasksSummary {
  total: number
  todo: number
  inProgress: number
  review: number
  done: number
  blocked: number
  archived: number
}

/**
 * 任务摘要：默认返回给 Agent 的精简视图（不含 description 全文、检查点、决策正文、审批明细）。
 * 需要完整数据时传 detail: "full"。
 */
export interface TaskSummary {
  id: string
  title: string
  status: TaskStatus
  priority: TaskPriority
  descriptionPreview?: string
  tags?: string[]
  assignee?: string
  dependsOn?: string[]
  createdAt: string
  updatedAt: string
  claim?: TaskClaim
  runTarget?: RunTarget
  conclusionCount: number
  latestConclusion?: { id: string, summary: string, completedAt: string }
  decisionCount: number
  pendingApprovalCount: number
  traceRefCount?: number
}

export interface TaskListOptions {
  search?: string
  status?: TaskStatus
  statuses?: TaskStatus[]
  priority?: TaskPriority
  tags?: string[]
  assignee?: string
  updatedSince?: string
  hasPendingApproval?: boolean
  readyOnly?: boolean
  claimOwner?: string
  includeArchived?: boolean
  limit?: number
  offset?: number
}

export interface TaskListResult {
  tasks: ProjectTask[]
  summary: WorkspaceTasksSummary
  total: number
  matched: number
  offset: number
  limit: number | null
  hasMore: boolean
}

export type SummaryReportSection = 'deliverables' | 'insights' | 'completed' | 'pending'

export interface SummaryReportOptions {
  sections?: SummaryReportSection[]
  since?: string
  taskIds?: string[]
}
