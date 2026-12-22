/**
 * workspace_task MCP 工具（RFC-002 §4）：向所有接入 session-hub MCP 的 agent 工具
 * 暴露工作区任务看板。action 集合与 dsh-workspace-tasks 插件版对齐 + 项目维度扩展。
 *
 * 与插件版的差异：
 * - 存储在 session-hub SQLite（经 task-service），跨工具共享同一张看板
 * - workspacePath 必传（MCP 无状态端点拿不到调用方 cwd），由协议规约 agent 携带
 * - 新增 platform/sessionId 显式会话关联线索（L1，装饰性可悬挂）
 * - 新增 create_project / list_projects / get_project_overview
 * - 不暴露审批 resolve——批红只能由人经前端完成（审批不能自批）
 */
import path from 'node:path'
import { getHubDb } from '../../db'
import { mcpLogger } from '../../mcp-logger'
import {
  ClaimConflictError,
  addConclusion,
  addDecision,
  addTraceRef,
  archiveTask,
  claimTask,
  createProject,
  createTask,
  createTasks,
  deleteTask,
  ensureProjectForWorkspace,
  exportSummaryReport,
  getProjectById,
  getProjectByPath,
  getReadyTasksForScope,
  getTask,
  listDecisions,
  listProjects,
  listTasks,
  releaseTask,
  requestApproval,
  supersedeDecision,
  updateTask
} from '../../task-service/store'
import { toTaskSummary } from '../../task-service/task-summary'
import type { normalizeRunTarget, Project, ProjectTask, TaskStatus } from '../../task-service/types'

import type { McpToolDefinition } from '../tool-types'

const MAX_LIST_LIMIT = 500
const DEFAULT_LIST_LIMIT = 50
const DEFAULT_READY_LIMIT = 20
const DEFAULT_HISTORY_LIMIT = 50
const OVERVIEW_SESSION_LIMIT = 5

const ACTIONS = [
  'list', 'get_ready_tasks', 'create', 'update', 'conclude', 'claim', 'release',
  'record_decision', 'request_approval', 'get_task_history', 'link_trace',
  'export_report', 'archive', 'delete',
  'create_project', 'list_projects', 'get_project_overview'
] as const

type Action = (typeof ACTIONS)[number]

function clampLimit(value: unknown, defaultValue: number): number {
  if (value === undefined || value === null || !Number.isFinite(Number(value))) return defaultValue
  return Math.min(MAX_LIST_LIMIT, Math.max(1, Math.trunc(Number(value))))
}

function requireString(args: Record<string, unknown>, field: string, action: string): string {
  const v = args[field]
  if (typeof v !== 'string' || !v.trim()) {
    throw new Error(`Missing required '${field}' for action "${action}"`)
  }
  return v.trim()
}

function optionalString(args: Record<string, unknown>, field: string): string | undefined {
  const v = args[field]
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function normalizeWorkspacePath(args: Record<string, unknown>): string {
  const ws = optionalString(args, 'workspacePath')
  if (!ws) {
    throw new Error(
      'Missing required \'workspacePath\'（当前项目的根目录绝对路径）。MCP 端点拿不到你的 cwd，请显式传入。'
    )
  }
  return path.resolve(ws)
}

/** scope 决定任务域：projectId 优先，否则 workspacePath */
function resolveScope(args: Record<string, unknown>): { workspacePath?: string, projectId?: string } {
  const projectId = optionalString(args, 'projectId')
  if (projectId) {
    const project = getProjectById(projectId)
    if (!project) throw new Error(`Project ${projectId} not found`)
    return { projectId }
  }
  return { workspacePath: normalizeWorkspacePath(args) }
}

/** 认领者标识：base@<session短码> 区分并行会话；sessionId 由 agent 显式传入 */
function deriveOwner(args: Record<string, unknown>): { owner: string, sessionHint?: string } {
  const sessionId = optionalString(args, 'sessionId')
  const short = sessionId ? sessionId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) : ''
  const base = optionalString(args, 'assignee') || 'agent'
  return { owner: short ? `${base}@${short}` : base, ...(sessionId ? { sessionHint: sessionId } : {}) }
}

function conflictResponse(action: string, taskId: string, err: ClaimConflictError) {
  return {
    ok: false,
    action,
    conflict: true,
    taskId,
    claim: err.claim,
    message: `Task ${taskId} is actively claimed by "${err.claim.owner}" (lease until ${err.claim.leaseUntil}). Back off — do NOT work on it; call get_ready_tasks and pick another one.`
  }
}

/** create/update 时解析项目：projectName+projectPath 显式创建，否则仅提示不静默建 */
function resolveProjectForCreate(args: Record<string, unknown>, workspacePath: string): Project {
  const projectName = optionalString(args, 'projectName')
  const projectPath = optionalString(args, 'projectPath')
  const existing = getProjectByPath(workspacePath)
  if (existing) return existing
  if (projectName || projectPath) {
    return createProject({
      name: projectName || path.basename(workspacePath),
      rootPath: projectPath || workspacePath
    })
  }
  // 兜底：无显式项目信息时按工作区路径挂接（保持「任务必有归属」）
  return ensureProjectForWorkspace(workspacePath)
}

function taskView(task: ProjectTask, detail?: string): ProjectTask | ReturnType<typeof toTaskSummary> {
  return detail === 'full' ? task : toTaskSummary(task)
}

/** 项目相关会话：sessions_cache.cwd 前缀匹配 root_path（L3 聚合，动态关联不落外键） */
function projectSessions(rootPath: string, limit = OVERVIEW_SESSION_LIMIT) {
  const conn = getHubDb()
  if (!conn) return { count: 0, recent: [] }
  const count = (conn.prepare('SELECT COUNT(*) AS n FROM sessions_cache WHERE cwd LIKE ?').get(`${rootPath}%`) as { n: number }).n
  const recent = conn
    .prepare('SELECT id, platform, title, updated_at FROM sessions_cache WHERE cwd LIKE ? ORDER BY updated_at DESC LIMIT ?')
    .all(`${rootPath}%`, limit) as Array<{ id: string, platform: string, title: string, updated_at: number }>
  return {
    count,
    recent: recent.map(s => ({
      sessionId: s.id,
      platform: s.platform,
      title: s.title,
      updatedAt: new Date(s.updated_at).toISOString()
    }))
  }
}

function parseTasksInput(args: Record<string, unknown>): Array<Record<string, unknown>> | undefined {
  const raw = args.tasks
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  return raw.filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
}

function buildRunTarget(args: Record<string, unknown>): ReturnType<typeof normalizeRunTarget> {
  const kind = optionalString(args, 'runTarget')
  if (!kind || kind === 'default') return undefined
  const sessionId = optionalString(args, 'runSessionId')
  if (kind === 'new') return { kind: 'new' }
  if (kind === 'session') {
    if (!sessionId) throw new Error('runTarget="session" requires runSessionId')
    return { kind: 'session', sessionId }
  }
  return undefined
}

export const WorkspaceTaskTool: McpToolDefinition = {
  name: 'workspace_task',
  wrapsUntrusted: true,
  description: `Manage project tasks on the shared cross-tool task board (stored in session-hub SQLite, visible to every agent tool connected to this MCP).

Actions:
- list: search/page tasks with summary metrics. Filters: search (all space-separated tokens must match across id/title/description/tags/assignee/conclusions/decisions/approvals), status/statuses, priority, tags (ALL required), assignee (substring), updatedSince, hasPendingApproval, readyOnly, includeArchived, limit (default 50, max 500)/offset. Prefer filtered queries to save tokens; results are compact summaries, pass detail:"full" for complete objects.
- get_ready_tasks: tasks whose dependencies are satisfied and not actively claimed by another session.
- create: single task (title/description/priority/tags/dependsOn) or batch via tasks[]. Optionally pass projectName(+projectPath) to create/attach a project; otherwise the task attaches to the project mapped from workspacePath.
- update: change status (todo/in_progress/review/done/blocked/archived), title, description, priority, tags, assignee, dependsOn, runTarget. status="in_progress" auto-claims with a lease (leaseMinutes 1-240, default 60); conflict returns a structured response — back off and pick another ready task.
- conclude: finish a task with summary + deliverables[] + insights[]; auto-transitions to done. Pass platform+sessionId so the execution session can be linked (decorative, dangling-safe). Optionally targetStatus:"review".
- claim / release: explicit lease lock management; re-claim as same owner renews (keeps claimedAt).
- record_decision: append immutable decision (decisionTitle + rationale, self-contained); supersedeDecisionId replaces an old decision via chain — never rewrite.
- request_approval: escalate to human (approvalTitle + approvalDetail + options ≥2). Task turns blocked; STOP after calling — do NOT poll or wait. Resolution happens only via the human on the task board (agents can never self-approve).
- get_task_history: append-only checkpoint log + decision log, paged (limit/offset), filter by field (comma-separated prefixes e.g. "status,claim"), since.
- link_trace: read-only cross-workspace reference {refWorkspacePath, refTaskId, refNote}, dangling-safe.
- export_report: Markdown delivery summary; sections (deliverables/insights/completed/pending), since, taskIds, or outputPath to write to file.
- archive / delete: archive or remove a task.
- create_project: create project {name, rootPath}.
- list_projects: all projects with task-count aggregates.
- get_project_overview: project progress at a glance — task status distribution, pending approvals, recent decisions, related sessions (via cwd prefix match), recent conclusions.

Scope: pass workspacePath (your project root, absolute) for task actions, or projectId for project-scoped actions. Claim/conclude/record_decision accept platform+sessionId (your current tool and session id) for session-task linkage — always pass them when available.`,
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: [...ACTIONS], description: 'Action to perform' },
      workspacePath: { type: 'string', description: 'Project root absolute path (required for task actions; MCP cannot see your cwd)' },
      projectId: { type: 'string', description: 'Project id — alternative scope for list/get_ready_tasks/get_project_overview' },
      taskId: { type: 'string', description: 'Task ID (e.g. TASK-001), required for update/conclude/claim/release/record_decision/get_task_history/link_trace/archive/delete' },
      title: { type: 'string', description: 'Task title, required for create' },
      description: { type: 'string', description: 'Task description or acceptance criteria (Markdown)' },
      status: { type: 'string', enum: ['todo', 'in_progress', 'review', 'done', 'blocked', 'archived'], description: 'Task status (list filter / update target)' },
      priority: { type: 'string', enum: ['P0', 'P1', 'P2'], description: 'Task priority' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Categorical tags; list filter requires ALL' },
      assignee: { type: 'string', description: 'Assignee; list filter is substring; also the base of claim owner' },
      dependsOn: { type: 'array', items: { type: 'string' }, description: 'Prerequisite task IDs (same workspace)' },
      tasks: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, description: { type: 'string' }, priority: { type: 'string', enum: ['P0', 'P1', 'P2'] }, tags: { type: 'array', items: { type: 'string' } }, assignee: { type: 'string' }, dependsOn: { type: 'array', items: { type: 'string' } } }, required: ['title'] }, description: 'Batch creation items' },
      summary: { type: 'string', description: 'Execution conclusion summary, required for conclude' },
      deliverables: { type: 'array', items: { type: 'string' }, description: 'Produced file paths' },
      insights: { type: 'array', items: { type: 'string' }, description: 'Key findings / caveats' },
      targetStatus: { type: 'string', enum: ['done', 'review'], description: 'conclude: target status, default done' },
      platform: { type: 'string', description: 'Your tool platform (e.g. claude/codex/pi) for session-task linkage' },
      sessionId: { type: 'string', description: 'Your current session id for session-task linkage (decorative, dangling-safe)' },
      decisionTitle: { type: 'string', description: 'Decision title, required for record_decision' },
      rationale: { type: 'string', description: 'Self-contained decision rationale, required for record_decision' },
      alternatives: { type: 'array', items: { type: 'string' }, description: 'Rejected alternatives' },
      actor: { type: 'string', description: 'Actor identifier snapshot (e.g. "agent" or user name)' },
      supersedeDecisionId: { type: 'string', description: 'Decision ID being superseded' },
      refWorkspacePath: { type: 'string', description: 'link_trace: referenced workspace path' },
      refTaskId: { type: 'string', description: 'link_trace: referenced task id' },
      refNote: { type: 'string', description: 'link_trace: why referenced' },
      leaseMinutes: { type: 'number', description: 'Claim lease minutes (default 60, 1-240)' },
      approvalTitle: { type: 'string', description: 'request_approval: question title' },
      approvalDetail: { type: 'string', description: 'request_approval: background' },
      options: { type: 'array', items: { type: 'string' }, description: 'request_approval: ≥2 concrete choices for the human' },
      runTarget: { type: 'string', enum: ['new', 'session'], description: 'Run destination metadata (new = fresh session per dispatch; session = pinned runSessionId)' },
      runSessionId: { type: 'string', description: 'Pinned session id for runTarget="session"' },
      projectName: { type: 'string', description: 'create: project display name (creates/attaches project)' },
      projectPath: { type: 'string', description: 'create: project root if different from workspacePath' },
      detail: { type: 'string', enum: ['summary', 'full'], description: 'Task view verbosity, default summary' },
      search: { type: 'string', description: 'list: all space-separated tokens must match' },
      statuses: { type: 'array', items: { type: 'string', enum: ['todo', 'in_progress', 'review', 'done', 'blocked', 'archived'] }, description: 'list: match any status' },
      updatedSince: { type: 'string', description: 'list: updatedAt lower bound (ISO)' },
      hasPendingApproval: { type: 'boolean', description: 'list: filter by pending approval' },
      readyOnly: { type: 'boolean', description: 'list: dependencies satisfied and not claimed by others' },
      includeArchived: { type: 'boolean', description: 'list: false excludes archived (default true)' },
      limit: { type: 'number', description: 'Page size (list 50 / ready 20 / history 50 defaults, max 500)' },
      offset: { type: 'number', description: 'Page offset' },
      field: { type: 'string', description: 'get_task_history: comma-separated checkpoint field prefixes' },
      since: { type: 'string', description: 'get_task_history/export_report: lower bound (ISO)' },
      sections: { type: 'array', items: { type: 'string', enum: ['deliverables', 'insights', 'completed', 'pending'] }, description: 'export_report sections' },
      taskIds: { type: 'array', items: { type: 'string' }, description: 'export_report: restrict to task ids' },
      outputPath: { type: 'string', description: 'export_report: write Markdown to file instead of inline' }
    },
    required: ['action']
  },

  async handler({ args, name, startTime }) {
    const action = (args.action as Action) || ('' as Action)
    try {
      const result = await dispatch(action, args)
      mcpLogger.addLog({
        type: 'tool',
        name,
        params: args,
        status: 'success',
        durationMs: Date.now() - startTime,
        responsePreview: typeof result.message === 'string' ? result.message : action
      })
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
    } catch (err) {
      // 业务错误也走结构化响应而非异常：agent 需要可读的失败原因（记录日志后返回）
      const message = err instanceof Error ? err.message : String(err)
      mcpLogger.addLog({
        type: 'tool',
        name,
        params: args,
        status: 'error',
        durationMs: Date.now() - startTime,
        error: message
      })
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: false, action, error: message }, null, 2) }],
        isError: true
      }
    }
  }
}

function respond(action: Action, payload: Record<string, unknown>) {
  return { ok: true, action, ...payload }
}

function toListResultPayload(scope: { workspacePath?: string, projectId?: string }, args: Record<string, unknown>) {
  const statuses = Array.isArray(args.statuses) ? (args.statuses as TaskStatus[]) : undefined
  const result = listTasks(scope, {
    ...(optionalString(args, 'search') ? { search: optionalString(args, 'search') } : {}),
    ...(optionalString(args, 'status') ? { status: optionalString(args, 'status') as TaskStatus } : {}),
    ...(statuses && statuses.length > 0 ? { statuses } : {}),
    ...(optionalString(args, 'priority') ? { priority: optionalString(args, 'priority') as 'P0' | 'P1' | 'P2' } : {}),
    ...(Array.isArray(args.tags) && args.tags.length > 0 ? { tags: args.tags as string[] } : {}),
    ...(optionalString(args, 'assignee') ? { assignee: optionalString(args, 'assignee') } : {}),
    ...(optionalString(args, 'updatedSince') ? { updatedSince: optionalString(args, 'updatedSince') } : {}),
    ...(typeof args.hasPendingApproval === 'boolean' ? { hasPendingApproval: args.hasPendingApproval } : {}),
    ...(args.readyOnly === true ? { readyOnly: true, readyOnlyOwner: deriveOwner(args).owner } : {}),
    ...(args.includeArchived === false ? { includeArchived: false } : {}),
    limit: clampLimit(args.limit, DEFAULT_LIST_LIMIT),
    offset: typeof args.offset === 'number' ? args.offset : 0
  })
  return result
}

async function dispatch(action: Action, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  // ---- 项目动作（无需 workspacePath） ----
  if (action === 'list_projects') {
    const projects = listProjects({ includeArchived: args.includeArchived !== false })
    const withStats = projects.map((p) => {
      const { summary } = listTasks({ projectId: p.id }, { limit: 1 })
      return { ...p, taskTotal: summary.total, statusSummary: summary }
    })
    return respond(action, { count: withStats.length, projects: withStats })
  }

  if (action === 'create_project') {
    const name = requireString(args, 'name', action)
    const rootPath = requireString(args, 'rootPath', action)
    if (getProjectByPath(path.resolve(rootPath))) {
      return { ok: false, action, error: `Project already exists for ${path.resolve(rootPath)}` }
    }
    const project = createProject({ name, rootPath, description: optionalString(args, 'description') })
    return respond(action, { message: `Project ${project.id} (${project.name}) created`, project })
  }

  // ---- 以下动作需要任务域 scope ----
  const scope = resolveScope(args)
  const detail = optionalString(args, 'detail')

  if (action === 'list') {
    const result = toListResultPayload(scope, args)
    return respond(action, {
      summary: result.summary,
      total: result.total,
      matched: result.matched,
      returned: result.tasks.length,
      offset: result.offset,
      limit: result.limit,
      hasMore: result.hasMore,
      detail: detail || 'summary',
      tasks: result.tasks.map(t => taskView(t, detail)),
      ...(result.hasMore ? { message: `Page has ${result.tasks.length} of ${result.matched} matched; use offset for more.` } : {})
    })
  }

  if (action === 'get_ready_tasks') {
    const owner = deriveOwner(args).owner
    const ready = getReadyTasksForScope(scope, { owner })
    const limit = clampLimit(args.limit, DEFAULT_READY_LIMIT)
    const offset = typeof args.offset === 'number' ? args.offset : 0
    const page = ready.slice(offset, offset + limit)
    return respond(action, {
      count: ready.length,
      returned: page.length,
      offset,
      limit,
      hasMore: offset + page.length < ready.length,
      detail: detail || 'summary',
      tasks: page.map(t => taskView(t, detail)),
      message: ready.length > 0
        ? `${ready.length} ready task(s). Claim one (action=claim with platform+sessionId) before working on it.`
        : 'No ready tasks (dependencies unmet or actively claimed by other sessions).'
    })
  }

  if (action === 'get_project_overview') {
    let project: Project | undefined
    if (scope.projectId) project = getProjectById(scope.projectId)
    else project = getProjectByPath(scope.workspacePath!)
    if (!project) throw new Error('Project not found for the given scope')
    const { summary } = listTasks({ projectId: project.id }, { limit: 1 })
    const pending = listTasks({ projectId: project.id }, { hasPendingApproval: true, includeArchived: false })
    const decisions = listTasks({ projectId: project.id }, { limit: MAX_LIST_LIMIT })
      .tasks.flatMap(t => (t.decisionLog ?? []).slice(0, 2).map(d => ({ taskId: t.id, ...d })))
      .slice(0, 5)
    const sessions = projectSessions(project.rootPath)
    const report = listTasks({ projectId: project.id }, { limit: MAX_LIST_LIMIT })
      .tasks.flatMap(t => (t.conclusions ?? []).slice(0, 1).map(c => ({ taskId: t.id, ...c })))
      .slice(0, 5)
    return respond(action, {
      project: { id: project.id, name: project.name, rootPath: project.rootPath, status: project.status },
      taskSummary: summary,
      pendingApprovals: pending.tasks.map(t => ({
        taskId: t.id,
        title: t.title,
        approvals: (t.approvals ?? []).filter(a => a.status === 'pending')
      })),
      recentDecisions: decisions,
      recentConclusions: report,
      sessions,
      message: `Project "${project.name}": ${summary.done}/${summary.total} done, ${summary.inProgress} in progress, ${summary.blocked} blocked, ${pending.tasks.length} pending approval(s), ${sessions.count} related session(s).`
    })
  }

  const workspacePath = scope.workspacePath ?? ''

  if (action === 'create') {
    const batch = parseTasksInput(args)
    const runTarget = buildRunTarget(args)
    resolveProjectForCreate(args, workspacePath)
    if (batch) {
      const created = createTasks(workspacePath, batch.map(item => ({
        title: String(item.title ?? ''),
        description: typeof item.description === 'string' ? item.description : undefined,
        priority: (item.priority as 'P0' | 'P1' | 'P2') ?? undefined,
        tags: Array.isArray(item.tags) ? (item.tags as string[]) : undefined,
        assignee: typeof item.assignee === 'string' ? item.assignee : undefined,
        dependsOn: Array.isArray(item.dependsOn) ? (item.dependsOn as string[]) : undefined,
        ...(runTarget ? { runTarget } : {})
      })), { actor: optionalString(args, 'actor') })
      return respond(action, {
        message: `Batch created: ${created.map(t => `${t.id} ("${t.title}")`).join(', ')}`,
        detail: detail || 'summary',
        tasks: created.map(t => taskView(t, detail))
      })
    }
    const title = requireString(args, 'title', action)
    const task = createTask(workspacePath, {
      title,
      description: optionalString(args, 'description'),
      priority: (optionalString(args, 'priority') as 'P0' | 'P1' | 'P2') ?? undefined,
      tags: Array.isArray(args.tags) ? (args.tags as string[]) : undefined,
      assignee: optionalString(args, 'assignee'),
      dependsOn: Array.isArray(args.dependsOn) ? (args.dependsOn as string[]) : undefined,
      ...(runTarget ? { runTarget } : {})
    }, { actor: optionalString(args, 'actor') })
    return respond(action, {
      message: `Created task ${task.id} ("${task.title}")`,
      detail: detail || 'summary',
      task: taskView(task, detail)
    })
  }

  if (action === 'export_report') {
    const sections = Array.isArray(args.sections) ? (args.sections as ('deliverables' | 'insights' | 'completed' | 'pending')[]) : undefined
    const since = optionalString(args, 'since')
    const taskIds = Array.isArray(args.taskIds) ? (args.taskIds as string[]) : undefined
    const outputPath = optionalString(args, 'outputPath')
    if (outputPath) {
      // 写文件走动态 import，保持 handler 纯内存路径可测
      const fs = await import('node:fs/promises')
      const reportPath = path.resolve(workspacePath || process.cwd(), outputPath)
      await fs.mkdir(path.dirname(reportPath), { recursive: true })
      // export_report 需要任务内容；scope workspace 优先
      const reportScope = scope.workspacePath ? scope : { workspacePath: undefined }
      const report = exportReport(reportScope, optionalString(args, 'projectName'), { sections, since, taskIds })
      await fs.writeFile(reportPath, report, 'utf-8')
      const bytes = Buffer.byteLength(report, 'utf8')
      return respond(action, {
        reportPath,
        bytes,
        preview: report.slice(0, 600),
        message: `Report saved to ${reportPath} (${bytes} bytes).`
      })
    }
    const report = exportReport(scope, optionalString(args, 'projectName'), { sections, since, taskIds })
    return respond(action, { report })
  }

  const taskId = requireString(args, 'taskId', action)
  const task = getTask(workspacePath, taskId)
  if (!task) throw new Error(`Task ${taskId} not found in ${workspacePath}`)

  if (action === 'update') {
    try {
      const updated = updateTask(workspacePath, taskId, {
        title: optionalString(args, 'title'),
        description: optionalString(args, 'description'),
        status: optionalString(args, 'status') as TaskStatus | undefined,
        priority: optionalString(args, 'priority') as 'P0' | 'P1' | 'P2' | undefined,
        tags: Array.isArray(args.tags) ? (args.tags as string[]) : undefined,
        assignee: optionalString(args, 'assignee'),
        dependsOn: Array.isArray(args.dependsOn) ? (args.dependsOn as string[]) : undefined,
        runTarget: buildRunTarget(args) ?? (optionalString(args, 'runTarget') === 'default' ? null : undefined)
      }, {
        claimOwner: deriveOwner(args).owner,
        sessionHint: deriveOwner(args).sessionHint,
        leaseMinutes: typeof args.leaseMinutes === 'number' ? args.leaseMinutes : undefined,
        actor: optionalString(args, 'actor')
      })
      return respond(action, {
        message: `Updated task ${taskId}${updated?.claim ? ` (claimed by ${updated.claim.owner}, lease until ${updated.claim.leaseUntil})` : ''}`,
        detail: detail || 'summary',
        task: updated ? taskView(updated, detail) : undefined
      })
    } catch (err) {
      if (err instanceof ClaimConflictError) return conflictResponse(action, taskId, err)
      throw err
    }
  }

  if (action === 'claim') {
    const { owner, sessionHint } = deriveOwner(args)
    const result = claimTask(workspacePath, taskId, {
      owner,
      sessionHint,
      leaseMinutes: typeof args.leaseMinutes === 'number' ? args.leaseMinutes : undefined,
      actor: optionalString(args, 'actor')
    })
    if (!result.ok) {
      if (result.reason === 'not-found') throw new Error(`Task ${taskId} not found in ${workspacePath}`)
      return conflictResponse(action, taskId, new ClaimConflictError(taskId, result.claim!))
    }
    return respond(action, {
      message: `Claimed task ${taskId} as "${owner}" (lease until ${result.task.claim?.leaseUntil}). Re-claim before expiry to renew.`,
      detail: detail || 'summary',
      task: taskView(result.task, detail)
    })
  }

  if (action === 'release') {
    const { owner } = deriveOwner(args)
    const result = releaseTask(workspacePath, taskId, { owner, actor: optionalString(args, 'actor') })
    if (!result.ok) {
      if (result.reason === 'not-found') throw new Error(`Task ${taskId} not found in ${workspacePath}`)
      return conflictResponse(action, taskId, new ClaimConflictError(taskId, result.claim!))
    }
    return respond(action, { message: `Released claim on task ${taskId}.`, detail: detail || 'summary', task: taskView(result.task, detail) })
  }

  if (action === 'conclude') {
    const summaryText = requireString(args, 'summary', action)
    const updated = addConclusion(workspacePath, taskId, {
      summary: summaryText,
      deliverables: Array.isArray(args.deliverables) ? (args.deliverables as string[]) : undefined,
      insights: Array.isArray(args.insights) ? (args.insights as string[]) : undefined,
      actor: optionalString(args, 'actor'),
      platform: optionalString(args, 'platform'),
      sessionId: optionalString(args, 'sessionId'),
      targetStatus: optionalString(args, 'targetStatus') === 'review' ? 'review' : undefined
    })
    return respond(action, {
      message: `Concluded task ${taskId} (status: ${updated?.status}). Related sessions of this project: use get_project_overview.`,
      detail: detail || 'summary',
      task: updated ? taskView(updated, detail) : undefined
    })
  }

  if (action === 'record_decision') {
    const decisionTitle = requireString(args, 'decisionTitle', action)
    const rationale = requireString(args, 'rationale', action)
    const input = {
      title: decisionTitle,
      rationale,
      alternatives: Array.isArray(args.alternatives) ? (args.alternatives as string[]) : undefined,
      actor: optionalString(args, 'actor'),
      sessionId: optionalString(args, 'sessionId')
    }
    const supersedeId = optionalString(args, 'supersedeDecisionId')
    const record = supersedeId
      ? supersedeDecision(workspacePath, taskId, supersedeId, input)
      : addDecision(workspacePath, taskId, input)
    if (!record) {
      throw new Error(supersedeId
        ? `Decision ${supersedeId} not found (or already superseded) on task ${taskId}`
        : `Task ${taskId} not found`)
    }
    return respond(action, {
      decisionId: record.id,
      message: `Recorded decision ${record.id} on ${taskId}: "${record.title}"${supersedeId ? ` (supersedes ${supersedeId})` : ''}`,
      decision: record
    })
  }

  if (action === 'request_approval') {
    const approvalTitle = requireString(args, 'approvalTitle', action)
    const options = Array.isArray(args.options) ? (args.options as string[]).filter(o => o?.trim()) : []
    if (options.length < 2) throw new Error('request_approval requires options with at least 2 non-empty choices')
    const result = requestApproval(workspacePath, taskId, {
      title: approvalTitle,
      detail: optionalString(args, 'approvalDetail'),
      options,
      actor: optionalString(args, 'actor')
    })
    if (!result.ok) {
      const reasonText: Record<string, string> = {
        'not-found': `Task ${taskId} not found`,
        'pending-exists': 'An approval request is already pending on this task — do not duplicate.',
        'invalid': 'options must contain at least 2 non-empty choices'
      }
      return { ok: false, action, error: reasonText[result.reason] ?? result.reason }
    }
    return respond(action, {
      approval: result.approval,
      message: `Approval ${result.approval.id} submitted — task is now blocked. STOP working on it and do NOT poll; the human resolves it on the session-hub task board.`
    })
  }

  if (action === 'get_task_history') {
    const checkpoints = (getTask(workspacePath, taskId)?.history ?? [])
      .filter((cp) => {
        const filters = (optionalString(args, 'field') ?? '').split(',').map(f => f.trim().toLowerCase()).filter(Boolean)
        if (filters.length > 0) {
          const f = cp.field.toLowerCase()
          if (!filters.some(w => f === w || f.startsWith(`${w}.`))) return false
        }
        const since = optionalString(args, 'since')
        if (since) {
          const ts = Date.parse(cp.at)
          const sinceMs = Date.parse(since)
          if (!Number.isNaN(ts) && !Number.isNaN(sinceMs) && ts < sinceMs) return false
        }
        return true
      })
      .map(cp => ({
        ...cp,
        from: cp.from.length > 240 ? `${cp.from.slice(0, 240)}…` : cp.from,
        to: cp.to.length > 240 ? `${cp.to.slice(0, 240)}…` : cp.to
      }))
    const decisions = listDecisions(workspacePath, taskId)
    const limit = clampLimit(args.limit, DEFAULT_HISTORY_LIMIT)
    const offset = typeof args.offset === 'number' ? args.offset : 0
    const cpPage = checkpoints.slice(offset, offset + limit)
    const decPage = decisions.slice(offset, offset + limit)
    return respond(action, {
      taskId,
      checkpoints: cpPage,
      decisions: decPage,
      checkpointTotal: checkpoints.length,
      decisionTotal: decisions.length,
      offset,
      limit,
      hasMore: { checkpoints: offset + cpPage.length < checkpoints.length, decisions: offset + decPage.length < decisions.length }
    })
  }

  if (action === 'link_trace') {
    const refWorkspacePath = requireString(args, 'refWorkspacePath', action)
    const refTaskId = requireString(args, 'refTaskId', action)
    const updated = addTraceRef(workspacePath, taskId, {
      workspacePath: refWorkspacePath,
      taskId: refTaskId,
      note: optionalString(args, 'refNote')
    })
    return respond(action, {
      message: `Linked trace ${refTaskId}@${refWorkspacePath} to ${taskId}`,
      detail: detail || 'summary',
      task: updated ? taskView(updated, detail) : undefined
    })
  }

  if (action === 'archive') {
    const archived = archiveTask(workspacePath, taskId, optionalString(args, 'actor'))
    return respond(action, {
      message: `Task ${taskId} archived.`,
      detail: detail || 'summary',
      task: archived ? taskView(archived, detail) : undefined
    })
  }

  if (action === 'delete') {
    const removed = deleteTask(workspacePath, taskId)
    return respond(action, {
      message: removed ? `Task ${taskId} deleted.` : `Task ${taskId} not found.`,
      deleted: removed
    })
  }

  throw new Error(`Unknown action "${action}"`)
}

function exportReport(
  scope: { workspacePath?: string, projectId?: string },
  scopeTitle?: string,
  options?: { sections?: string[], since?: string, taskIds?: string[] }
): string {
  return exportSummaryReport(scope, scopeTitle, options as Parameters<typeof exportSummaryReport>[2])
}
