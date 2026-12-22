/**
 * 任务/项目存储层（RFC-002 §3）：唯一写路径。
 *
 * 铁律（AGENTS.md §5）：
 * - SQLite 连接只经 getHubDb()，禁止自开 Database
 * - 多步写入全部 db.transaction 包裹（读-改-写 JSON 列在事务内完成）
 * - 认领租约惰性过期（读路径判定，无定时器）
 * - append-only 日志（决策/检查点/审批/结论）为 JSON 列，保持与插件 types 同构
 */
import crypto from 'node:crypto'
import path from 'node:path'
import { getHubDb } from '../db'
import { logger } from '../logger'
import { emitTaskEvent } from './events'
import {
  computeSummary,
  generateWorkspaceSummaryReport,
  getReadyTasks,
  isClaimActive,
  isTaskReady,
  normalizeLeaseMinutes
} from './pipeline'
import { normalizeRunTarget } from './types'
import type {
  ApprovalRequest,
  DecisionRecord,
  Project,
  ProjectTask,
  RunTarget,
  SummaryReportOptions,
  TaskClaim,
  TaskConclusion,
  TaskListOptions,
  TaskListResult,
  TaskStatus,
  WorkspaceTasksSummary
} from './types'

/** 认领冲突：任务被他人活跃锁定——正常分支而非系统错误，工具层转结构化响应 */
export class ClaimConflictError extends Error {
  taskId: string
  claim: TaskClaim
  constructor(taskId: string, claim: TaskClaim) {
    super(`Task ${taskId} is actively claimed by ${claim.owner} (lease until ${claim.leaseUntil})`)
    this.name = 'ClaimConflictError'
    this.taskId = taskId
    this.claim = claim
  }
}

// ---------------------------------------------------------------------------
// 行映射
// ---------------------------------------------------------------------------

interface TaskRow {
  id: string
  workspace_path: string
  project_id: string | null
  title: string
  description: string | null
  status: TaskStatus
  priority: string
  tags: string
  assignee: string | null
  depends_on: string
  run_target: string | null
  claim: string | null
  conclusions: string
  decision_log: string
  history: string
  trace_refs: string
  approvals: string
  meta: string
  created_at: string
  updated_at: string
}

function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

function rowToTask(row: TaskRow): ProjectTask {
  const task: ProjectTask = {
    id: row.id,
    title: row.title,
    description: row.description || undefined,
    status: row.status,
    priority: (row.priority as ProjectTask['priority']) || 'P1',
    tags: parseJson<string[]>(row.tags, []),
    assignee: row.assignee || undefined,
    dependsOn: parseJson<string[]>(row.depends_on, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    conclusions: parseJson<TaskConclusion[]>(row.conclusions, []),
    decisionLog: parseJson<DecisionRecord[]>(row.decision_log, []),
    history: parseJson(row.history, [] as ProjectTask['history']),
    traceRefs: parseJson(row.trace_refs, [] as ProjectTask['traceRefs']),
    approvals: parseJson<ApprovalRequest[]>(row.approvals, []),
    meta: parseJson<Record<string, unknown>>(row.meta, {})
  }
  const runTarget = normalizeRunTarget(parseJson<unknown>(row.run_target, undefined))
  if (runTarget) task.runTarget = runTarget
  const claim = parseJson<TaskClaim | null>(row.claim, null)
  if (claim && claim.owner) task.claim = claim
  return task
}

function taskToRowValues(task: ScopedTask) {
  return {
    id: task.id,
    workspace_path: task.workspacePath,
    project_id: task.projectId ?? null,
    title: task.title,
    description: task.description ?? '',
    status: task.status,
    priority: task.priority,
    tags: JSON.stringify(task.tags ?? []),
    assignee: task.assignee ?? '',
    depends_on: JSON.stringify(task.dependsOn ?? []),
    run_target: task.runTarget ? JSON.stringify(task.runTarget) : null,
    claim: task.claim ? JSON.stringify(task.claim) : null,
    conclusions: JSON.stringify(task.conclusions ?? []),
    decision_log: JSON.stringify(task.decisionLog ?? []),
    history: JSON.stringify(task.history ?? []),
    trace_refs: JSON.stringify(task.traceRefs ?? []),
    approvals: JSON.stringify(task.approvals ?? []),
    meta: JSON.stringify(task.meta ?? {}),
    created_at: task.createdAt,
    updated_at: task.updatedAt
  }
}

/** 内部携带 scope 字段的完整任务视图（scope 不落库，由行连接而来） */
type ScopedTask = ProjectTask & { workspacePath: string, projectId?: string | null }

function stripScope(task: ScopedTask): ProjectTask {
  const { workspacePath: _wp, projectId: _pid, ...rest } = task
  void _wp
  void _pid
  return rest
}

// ---------------------------------------------------------------------------
// 连接获取
// ---------------------------------------------------------------------------

function db() {
  const conn = getHubDb()
  if (!conn) throw new Error('[task-service] SQLite 连接不可用（getHubDb 返回 null）')
  return conn
}

function normalizePath(p: string): string {
  return path.resolve(p)
}

// ---------------------------------------------------------------------------
// 项目（最小集，M3 扩展 REST/overview）
// ---------------------------------------------------------------------------

function nowIso(): string {
  return new Date().toISOString()
}

function shortHash(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 8)
}

export function createProject(input: {
  name: string
  rootPath: string
  description?: string
  source?: 'auto' | 'manual'
}): Project {
  const rootPath = normalizePath(input.rootPath)
  const conn = db()
  const existing = getProjectByPath(rootPath)
  if (existing) return existing
  const now = nowIso()
  const project: Project = {
    id: `proj-${shortHash(rootPath)}`,
    name: input.name.trim() || path.basename(rootPath) || 'root',
    rootPath,
    description: input.description,
    status: 'active',
    createdAt: now,
    updatedAt: now
  }
  conn
    .prepare(
      `INSERT INTO projects (id, name, root_path, description, status, created_at, updated_at)
       VALUES (@id, @name, @rootPath, @description, @status, @createdAt, @updatedAt)`
    )
    .run({
      id: project.id,
      name: project.name,
      rootPath: project.rootPath,
      description: project.description ?? '',
      status: project.status,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt
    })
  logger.info(`[task-service] project created ${project.id} (${project.rootPath})`)
  return project
}

interface ProjectRow {
  id: string
  name: string
  root_path: string
  description: string | null
  status: string
  source?: string
  created_at: string
  updated_at: string
}

function rowToProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    rootPath: row.root_path,
    description: row.description || undefined,
    status: row.status === 'archived' ? 'archived' : 'active',
    source: row.source === 'auto' ? 'auto' : 'manual',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export function getProjectByPath(rootPath: string): Project | undefined {
  const row = db()
    .prepare(`SELECT * FROM projects WHERE root_path = ?`)
    .get(normalizePath(rootPath)) as ProjectRow | undefined
  return row ? rowToProject(row) : undefined
}

export function getProjectById(id: string): Project | undefined {
  const row = db().prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as ProjectRow | undefined
  return row ? rowToProject(row) : undefined
}

/** 更新项目（名称/描述/归档） */
export function updateProject(
  id: string,
  patch: { name?: string, description?: string, status?: 'active' | 'archived' }
): Project {
  const conn = db()
  const row = conn.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as ProjectRow | undefined
  if (!row) throw new Error(`Project ${id} not found`)
  const next: Project = {
    ...rowToProject(row),
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.description !== undefined ? { description: patch.description } : {}),
    ...(patch.status !== undefined ? { status: patch.status } : {}),
    updatedAt: nowIso()
  }
  conn
    .prepare(`UPDATE projects SET name = @name, description = @description, status = @status, updated_at = @updated_at WHERE id = @id`)
    .run({
      id: next.id,
      name: next.name,
      description: next.description ?? '',
      status: next.status,
      updated_at: next.updatedAt
    })
  return next
}

export function listProjects(opts?: { includeArchived?: boolean }): Project[] {
  const rows = db()
    .prepare(
      opts?.includeArchived === false
        ? `SELECT * FROM projects WHERE status = 'active' ORDER BY updated_at DESC`
        : `SELECT * FROM projects ORDER BY updated_at DESC`
    )
    .all() as ProjectRow[]
  return rows.map(rowToProject)
}

/**
 * 按工作区路径拿项目：存在即返回，不存在按 basename 建项目（幂等）。
 * 迁移与 store 内部使用——对 agent 不静默建项目（工具层自行提示）。
 */
export function ensureProjectForWorkspace(workspacePath: string): Project {
  const rootPath = normalizePath(workspacePath)
  return getProjectByPath(rootPath) ?? createProject({ name: path.basename(rootPath), rootPath })
}

// ---------------------------------------------------------------------------
// 任务读取
// ---------------------------------------------------------------------------

const SELECT_TASKS_BY_WORKSPACE = `SELECT * FROM tasks WHERE workspace_path = ? ORDER BY created_at ASC`
const SELECT_TASKS_BY_PROJECT = `SELECT * FROM tasks WHERE project_id = ? ORDER BY created_at ASC`
const SELECT_TASKS_ALL = `SELECT * FROM tasks ORDER BY created_at ASC`

function loadScopedTasks(scope: {
  workspacePath?: string
  projectId?: string
}): ScopedTask[] {
  const conn = db()
  let rows: TaskRow[]
  if (scope.workspacePath) {
    rows = conn.prepare(SELECT_TASKS_BY_WORKSPACE).all(normalizePath(scope.workspacePath)) as TaskRow[]
  } else if (scope.projectId) {
    rows = conn.prepare(SELECT_TASKS_BY_PROJECT).all(scope.projectId) as TaskRow[]
  } else {
    rows = conn.prepare(SELECT_TASKS_ALL).all() as TaskRow[]
  }
  return rows.map((row) => {
    const task = rowToTask(row) as ScopedTask
    task.workspacePath = row.workspace_path
    task.projectId = row.project_id
    return task
  })
}

function getScopedTask(workspacePath: string, taskId: string): ScopedTask | undefined {
  const conn = db()
  const row = conn
    .prepare(`SELECT * FROM tasks WHERE id = ? AND workspace_path = ?`)
    .get(taskId, normalizePath(workspacePath)) as TaskRow | undefined
  if (!row) return undefined
  const task = rowToTask(row) as ScopedTask
  task.workspacePath = row.workspace_path
  task.projectId = row.project_id
  return task
}

function searchMatches(task: ProjectTask, search: string): boolean {
  const tokens = search
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  if (tokens.length === 0) return true
  const haystacks: string[] = [
    task.id,
    task.title,
    task.description ?? '',
    (task.tags ?? []).join(' '),
    task.assignee ?? ''
  ]
  for (const c of task.conclusions ?? []) {
    haystacks.push(c.summary, (c.deliverables ?? []).join(' '), (c.insights ?? []).join(' '))
  }
  for (const d of task.decisionLog ?? []) {
    haystacks.push(d.title, d.rationale)
  }
  for (const a of task.approvals ?? []) {
    haystacks.push(a.title, a.detail ?? '')
  }
  const text = haystacks.join(' ').toLowerCase()
  return tokens.every(t => text.includes(t))
}

function filterTasks(tasks: ScopedTask[], opts: TaskListOptions, claimOwner?: string): ScopedTask[] {
  const sinceMs = opts.updatedSince?.trim() ? Date.parse(opts.updatedSince.trim()) : null
  return tasks.filter((task) => {
    if (opts.search && !searchMatches(task, opts.search)) return false
    if (opts.status && task.status !== opts.status) return false
    if (opts.statuses && opts.statuses.length > 0 && !opts.statuses.includes(task.status)) return false
    if (opts.priority && task.priority !== opts.priority) return false
    if (opts.tags && opts.tags.length > 0) {
      const taskTags = (task.tags ?? []).map(t => t.toLowerCase())
      const wanted = opts.tags.map(t => t.toLowerCase())
      if (!wanted.every(t => taskTags.includes(t))) return false
    }
    if (opts.assignee?.trim()) {
      const assignee = (task.assignee ?? '').toLowerCase()
      if (!assignee.includes(opts.assignee.trim().toLowerCase())) return false
    }
    if (sinceMs !== null) {
      const ts = Date.parse(task.updatedAt)
      if (Number.isNaN(ts) || ts < sinceMs) return false
    }
    if (typeof opts.hasPendingApproval === 'boolean') {
      const has = (task.approvals ?? []).some(a => a.status === 'pending')
      if (has !== opts.hasPendingApproval) return false
    }
    if (opts.readyOnly) {
      if (!isTaskReady(task, tasks)) return false
      if (isClaimActive(task.claim) && task.claim!.owner !== claimOwner) return false
    }
    if (opts.includeArchived === false && task.status === 'archived') return false
    return true
  })
}

export function listTasks(
  scope: { workspacePath?: string, projectId?: string },
  opts: TaskListOptions & { readyOnlyOwner?: string, withWorkspace?: boolean } = {}
): TaskListResult {
  const { readyOnlyOwner, withWorkspace, ...filters } = opts
  const all = loadScopedTasks(scope)
  const summary: WorkspaceTasksSummary = computeSummary(all)
  const matched = filterTasks(all, filters, readyOnlyOwner)
  const limit = typeof filters.limit === 'number' && Number.isFinite(filters.limit)
    ? Math.max(1, Math.trunc(filters.limit))
    : null
  const offset = typeof filters.offset === 'number' && Number.isFinite(filters.offset)
    ? Math.max(0, Math.trunc(filters.offset))
    : 0
  const page = limit !== null ? matched.slice(offset, offset + limit) : matched.slice(offset)
  return {
    tasks: (withWorkspace ? page : page.map(stripScope)) as ProjectTask[],
    summary,
    total: all.length,
    matched: matched.length,
    offset,
    limit,
    hasMore: limit !== null ? offset + page.length < matched.length : false
  }
}

export function getReadyTasksForScope(
  scope: { workspacePath?: string, projectId?: string },
  opts?: { owner?: string }
): ProjectTask[] {
  const all = loadScopedTasks(scope)
  return getReadyTasks(all, { owner: opts?.owner }).map(t => stripScope(t as ScopedTask))
}

export function getTask(workspacePath: string, taskId: string): ProjectTask | undefined {
  const task = getScopedTask(workspacePath, taskId)
  return task ? stripScope(task) : undefined
}

export function getHistory(workspacePath: string, taskId: string): ProjectTask['history'] {
  return getScopedTask(workspacePath, taskId)?.history ?? []
}

export function listDecisions(workspacePath: string, taskId: string): DecisionRecord[] {
  return getScopedTask(workspacePath, taskId)?.decisionLog ?? []
}

export function exportSummaryReport(
  scope: { workspacePath?: string, projectId?: string },
  scopeTitle?: string,
  options?: SummaryReportOptions
): string {
  const all = loadScopedTasks(scope).map(stripScope)
  return generateWorkspaceSummaryReport(all, scopeTitle, options)
}

// ---------------------------------------------------------------------------
// 任务写入
// ---------------------------------------------------------------------------

function allocateTaskId(conn: ReturnType<typeof db>, workspacePath: string): string {
  const rows = conn
    .prepare(`SELECT id FROM tasks WHERE workspace_path = ?`)
    .all(workspacePath) as Array<{ id: string }>
  let max = 0
  for (const { id } of rows) {
    const m = /^TASK-(\d+)$/.exec(id)
    if (m) max = Math.max(max, parseInt(m[1]!, 10))
  }
  return `TASK-${String(max + 1).padStart(3, '0')}`
}

function recordCheckpoint(task: ProjectTask, field: string, from: unknown, to: unknown, actor?: string): void {
  task.history = task.history ?? []
  task.history.unshift({
    at: nowIso(),
    field,
    from: JSON.stringify(from ?? ''),
    to: JSON.stringify(to ?? ''),
    ...(actor ? { actor } : {})
  })
}

export interface CreateTaskInput {
  title: string
  description?: string
  priority?: ProjectTask['priority']
  tags?: string[]
  assignee?: string
  dependsOn?: string[]
  runTarget?: RunTarget
}

export function createTask(
  workspacePath: string,
  input: CreateTaskInput,
  opts?: { actor?: string }
): ProjectTask {
  return createTasks(workspacePath, [input], opts)[0]!
}

export function createTasks(
  workspacePath: string,
  inputs: CreateTaskInput[],
  opts?: { actor?: string }
): ProjectTask[] {
  if (inputs.length === 0) return []
  const conn = db()
  const wsPath = normalizePath(workspacePath)
  const project = ensureProjectForWorkspace(wsPath)
  const run = conn.transaction((): ScopedTask[] => {
    const created: ScopedTask[] = []
    const now = nowIso()
    for (const input of inputs) {
      if (!input.title?.trim()) throw new Error('Task title is required')
      const task: ScopedTask = {
        id: allocateTaskId(conn, wsPath),
        workspacePath: wsPath,
        projectId: project.id,
        title: input.title.trim(),
        description: input.description,
        status: 'todo',
        priority: input.priority ?? 'P1',
        tags: input.tags ?? [],
        assignee: input.assignee,
        dependsOn: input.dependsOn ?? [],
        createdAt: now,
        updatedAt: now,
        conclusions: [],
        decisionLog: [],
        history: [],
        traceRefs: [],
        approvals: [],
        ...(input.runTarget ? { runTarget: input.runTarget } : {}),
        meta: {}
      }
      recordCheckpoint(task, 'created', '', task.title, opts?.actor)
      conn
        .prepare(
          `INSERT INTO tasks (
             id, workspace_path, project_id, title, description, status, priority, tags, assignee,
             depends_on, run_target, claim, conclusions, decision_log, history, trace_refs, approvals,
             meta, created_at, updated_at
           ) VALUES (
             @id, @workspace_path, @project_id, @title, @description, @status, @priority, @tags, @assignee,
             @depends_on, @run_target, @claim, @conclusions, @decision_log, @history, @trace_refs, @approvals,
             @meta, @created_at, @updated_at
           )`
        )
        .run(taskToRowValues(task))
      created.push(task)
    }
    return created
  })
  const created = run()
  for (const t of created) {
    emitTaskEvent({ type: 'created', projectId: project.id, workspacePath: wsPath, taskId: t.id })
  }
  return created.map(stripScope)
}

export interface UpdateTaskInput {
  title?: string
  description?: string
  status?: TaskStatus
  priority?: ProjectTask['priority']
  tags?: string[]
  assignee?: string
  dependsOn?: string[]
  runTarget?: RunTarget | null
}

/**
 * 更新任务。status→in_progress 时自动认领（可能抛 ClaimConflictError）；
 * status→todo/review/done/archived 自动释放锁；blocked 保留锁（等人拍板不被抢）。
 */
export function updateTask(
  workspacePath: string,
  taskId: string,
  patch: UpdateTaskInput,
  opts?: { claimOwner?: string, sessionHint?: string, leaseMinutes?: number, actor?: string }
): ProjectTask | undefined {
  const conn = db()
  const wsPath = normalizePath(workspacePath)
  const project = ensureProjectForWorkspace(wsPath)
  let becameDone = false
  const run = conn.transaction((): ScopedTask | undefined => {
    const task = getScopedTask(wsPath, taskId)
    if (!task) return undefined
    const actor = opts?.actor

    // in_progress 自动认领：先验锁再落变更
    if (patch.status === 'in_progress') {
      if (isClaimActive(task.claim) && task.claim!.owner !== opts?.claimOwner) {
        throw new ClaimConflictError(taskId, task.claim!)
      }
      const minutes = normalizeLeaseMinutes(opts?.leaseMinutes)
      const now = new Date()
      task.claim = {
        owner: opts?.claimOwner ?? 'agent',
        ...(opts?.sessionHint ? { sessionHint: opts.sessionHint } : {}),
        claimedAt: now.toISOString(),
        leaseUntil: new Date(now.getTime() + minutes * 60_000).toISOString()
      }
      recordCheckpoint(task, 'claim', '', task.claim.owner, actor)
    }

    if (patch.title !== undefined && patch.title !== task.title) {
      recordCheckpoint(task, 'title', task.title, patch.title, actor)
      task.title = patch.title
    }
    if (patch.description !== undefined && patch.description !== task.description) {
      task.description = patch.description
    }
    if (patch.priority !== undefined && patch.priority !== task.priority) {
      recordCheckpoint(task, 'priority', task.priority, patch.priority, actor)
      task.priority = patch.priority
    }
    if (patch.tags !== undefined) {
      recordCheckpoint(task, 'tags', task.tags, patch.tags, actor)
      task.tags = patch.tags
    }
    if (patch.assignee !== undefined && patch.assignee !== task.assignee) {
      recordCheckpoint(task, 'assignee', task.assignee, patch.assignee, actor)
      task.assignee = patch.assignee
    }
    if (patch.dependsOn !== undefined) {
      recordCheckpoint(task, 'dependsOn', task.dependsOn, patch.dependsOn, actor)
      task.dependsOn = patch.dependsOn
    }
    if (patch.runTarget !== undefined) {
      // RunTarget | null：null = 清除回默认路由
      const next = normalizeRunTarget(patch.runTarget)
      if (JSON.stringify(next ?? null) !== JSON.stringify(task.runTarget ?? null)) {
        recordCheckpoint(task, 'runTarget', task.runTarget ?? 'default', next ?? 'default', actor)
        if (next) task.runTarget = next
        else delete task.runTarget
      }
    }
    if (patch.status !== undefined && patch.status !== task.status) {
      recordCheckpoint(task, 'status', task.status, patch.status, actor)
      task.status = patch.status
      // 锁语义：todo/review/done/archived 自动释放；blocked 保留
      if (['todo', 'review', 'done', 'archived'].includes(patch.status)) {
        if (task.claim) {
          recordCheckpoint(task, 'claim', task.claim.owner, '', actor)
          delete task.claim
        }
      }
      if (patch.status === 'done') becameDone = true
    }
    task.updatedAt = nowIso()
    conn
      .prepare(
        `UPDATE tasks SET
           title = @title, description = @description, status = @status, priority = @priority,
           tags = @tags, assignee = @assignee, depends_on = @depends_on, run_target = @run_target,
           claim = @claim, history = @history, updated_at = @updated_at
         WHERE id = @id AND workspace_path = @workspace_path`
      )
      .run(taskToRowValues(task))
    return task
  })
  const resultTask = run()
  if (!resultTask) return undefined
  const event = { projectId: project.id, workspacePath: wsPath, taskId }
  emitTaskEvent({ type: 'updated', field: patch.status ? 'status' : 'task', ...event })
  if (becameDone) emitTaskEvent({ type: 'done', ...event })
  return stripScope(resultTask)
}

// ---------------------------------------------------------------------------
// 认领 / 释放
// ---------------------------------------------------------------------------

export function claimTask(
  workspacePath: string,
  taskId: string,
  opts: { owner: string, sessionHint?: string, leaseMinutes?: number, actor?: string }
): { ok: true, task: ProjectTask } | { ok: false, reason: 'not-found' | 'conflict', claim?: TaskClaim } {
  const conn = db()
  const wsPath = normalizePath(workspacePath)
  const project = ensureProjectForWorkspace(wsPath)
  const run = conn.transaction((): { ok: true, task: ScopedTask } | { ok: false, reason: 'not-found' | 'conflict', claim?: TaskClaim } => {
    const task = getScopedTask(wsPath, taskId)
    if (!task) {
      return { ok: false, reason: 'not-found' }
    }
    if (isClaimActive(task.claim) && task.claim!.owner !== opts.owner) {
      return { ok: false, reason: 'conflict', claim: task.claim }
    }
    const minutes = normalizeLeaseMinutes(opts.leaseMinutes)
    const now = new Date()
    const renewed = task.claim && task.claim.owner === opts.owner
    task.claim = {
      owner: opts.owner,
      ...(opts.sessionHint ? { sessionHint: opts.sessionHint } : {}),
      // 同 owner 续租：保留 claimedAt；新认领：重置
      claimedAt: renewed ? task.claim!.claimedAt : now.toISOString(),
      leaseUntil: new Date(now.getTime() + minutes * 60_000).toISOString()
    }
    recordCheckpoint(task, renewed ? 'claim.renew' : 'claim', '', task.claim.owner, opts.actor)
    task.updatedAt = nowIso()
    conn
      .prepare(`UPDATE tasks SET claim = @claim, history = @history, updated_at = @updated_at
                WHERE id = @id AND workspace_path = @workspace_path`)
      .run(taskToRowValues(task))
    return { ok: true, task }
  })
  const outcome = run()
  if (outcome.ok) emitTaskEvent({ type: 'updated', field: 'claim', projectId: project.id, workspacePath: wsPath, taskId })
  return outcome
}

export function releaseTask(
  workspacePath: string,
  taskId: string,
  opts: { owner: string, actor?: string }
): { ok: true, task: ProjectTask } | { ok: false, reason: 'not-found' | 'conflict', claim?: TaskClaim } {
  const conn = db()
  const wsPath = normalizePath(workspacePath)
  const project = ensureProjectForWorkspace(wsPath)
  const run = conn.transaction((): { ok: true, task: ScopedTask } | { ok: false, reason: 'not-found' | 'conflict', claim?: TaskClaim } => {
    const task = getScopedTask(wsPath, taskId)
    if (!task) {
      return { ok: false, reason: 'not-found' }
    }
    if (task.claim && task.claim.owner !== opts.owner) {
      return { ok: false, reason: 'conflict', claim: task.claim }
    }
    if (task.claim) {
      recordCheckpoint(task, 'claim', task.claim.owner, '', opts.actor)
      delete task.claim
    }
    task.updatedAt = nowIso()
    conn
      .prepare(`UPDATE tasks SET claim = @claim, history = @history, updated_at = @updated_at
                WHERE id = @id AND workspace_path = @workspace_path`)
      .run(taskToRowValues(task))
    return { ok: true, task }
  })
  const outcome = run()
  if (outcome.ok) emitTaskEvent({ type: 'updated', field: 'claim', projectId: project.id, workspacePath: wsPath, taskId })
  return outcome
}

// ---------------------------------------------------------------------------
// 结论 / 决策 / 审批 / 痕迹
// ---------------------------------------------------------------------------

export interface ConcludeInput {
  summary: string
  deliverables?: string[]
  insights?: string[]
  source?: TaskConclusion['source']
  /** RFC-002 §12.2：engine 代写结论置 review；默认 done（行为不变） */
  targetStatus?: 'done' | 'review'
  actor?: string
  platform?: string
  sessionId?: string
}

export function addConclusion(
  workspacePath: string,
  taskId: string,
  input: ConcludeInput
): ProjectTask | undefined {
  const conn = db()
  const wsPath = normalizePath(workspacePath)
  const project = ensureProjectForWorkspace(wsPath)
  let becameDone = false
  const run = conn.transaction((): ScopedTask | undefined => {
    const task = getScopedTask(wsPath, taskId)
    if (!task) return undefined
    const conclusion: TaskConclusion = {
      id: `CONC-${shortHash(`${taskId}:${nowIso()}:${input.summary.slice(0, 32)}`)}`,
      summary: input.summary,
      completedAt: nowIso(),
      ...(input.deliverables?.length ? { deliverables: input.deliverables } : {}),
      ...(input.insights?.length ? { insights: input.insights } : {}),
      ...(input.source ? { source: input.source } : { source: 'agent' })
    }
    task.conclusions = [conclusion, ...(task.conclusions ?? [])]
    recordCheckpoint(task, 'conclusion', '', conclusion.id, input.actor)
    const target: TaskStatus = input.targetStatus === 'review' ? 'review' : 'done'
    if (task.status !== target) {
      recordCheckpoint(task, 'status', task.status, target, input.actor)
      task.status = target
      if (target === 'done') becameDone = true
      if (task.claim && ['done', 'review'].includes(target)) {
        recordCheckpoint(task, 'claim', task.claim.owner, '', input.actor)
        delete task.claim
      }
    }
    task.updatedAt = nowIso()
    conn
      .prepare(`UPDATE tasks SET conclusions = @conclusions, status = @status, claim = @claim,
                history = @history, updated_at = @updated_at
                WHERE id = @id AND workspace_path = @workspace_path`)
      .run(taskToRowValues(task))
    return task
  })
  const resultTask = run()
  if (!resultTask) return undefined
  const event = { projectId: project.id, workspacePath: wsPath, taskId }
  emitTaskEvent({ type: 'updated', field: 'conclusion', ...event })
  if (becameDone) emitTaskEvent({ type: 'done', ...event })
  return stripScope(resultTask)
}

export interface DecisionInput {
  title: string
  rationale: string
  alternatives?: string[]
  actor?: string
  sessionId?: string
}

function buildDecision(input: DecisionInput): DecisionRecord {
  return {
    id: `DEC-${shortHash(`${input.title}:${nowIso()}`)}`,
    title: input.title,
    rationale: input.rationale,
    ...(input.alternatives?.length ? { alternatives: input.alternatives } : {}),
    actor: input.actor ?? 'agent',
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    decidedAt: nowIso()
  }
}

export function addDecision(
  workspacePath: string,
  taskId: string,
  input: DecisionInput
): DecisionRecord | undefined {
  const conn = db()
  const wsPath = normalizePath(workspacePath)
  ensureProjectForWorkspace(wsPath)
  let record: DecisionRecord | undefined = undefined
  const run = conn.transaction(() => {
    const task = getScopedTask(wsPath, taskId)
    if (!task) return undefined
    record = buildDecision(input)
    task.decisionLog = [record, ...(task.decisionLog ?? [])]
    recordCheckpoint(task, 'decision', '', record.id, input.actor)
    task.updatedAt = nowIso()
    conn
      .prepare(`UPDATE tasks SET decision_log = @decision_log, history = @history, updated_at = @updated_at
                WHERE id = @id AND workspace_path = @workspace_path`)
      .run(taskToRowValues(task))
  })
  run()
  return record
}

/** 旧决策只能被新决策取代（supersede 链），正文永不改写 */
export function supersedeDecision(
  workspacePath: string,
  taskId: string,
  supersedeDecisionId: string,
  input: DecisionInput
): DecisionRecord | undefined {
  const conn = db()
  const wsPath = normalizePath(workspacePath)
  ensureProjectForWorkspace(wsPath)
  let record: DecisionRecord | undefined = undefined
  const run = conn.transaction(() => {
    const task = getScopedTask(wsPath, taskId)
    if (!task) return
    const old = (task.decisionLog ?? []).find(d => d.id === supersedeDecisionId)
    // 已被取代的决策不能再被取代：链头唯一
    if (!old || old.supersededBy) return undefined
    record = buildDecision(input)
    old.supersededBy = record.id
    task.decisionLog = [record, ...(task.decisionLog ?? [])]
    recordCheckpoint(task, 'decision.supersede', supersedeDecisionId, record.id, input.actor)
    task.updatedAt = nowIso()
    conn
      .prepare(`UPDATE tasks SET decision_log = @decision_log, history = @history, updated_at = @updated_at
                WHERE id = @id AND workspace_path = @workspace_path`)
      .run(taskToRowValues(task))
  })
  run()
  return record
}

export function requestApproval(
  workspacePath: string,
  taskId: string,
  input: { title: string, detail?: string, options: string[], actor?: string }
):
  | { ok: true, approval: ApprovalRequest, task: ProjectTask }
  | { ok: false, reason: 'not-found' | 'pending-exists' | 'invalid' } {
  const conn = db()
  const wsPath = normalizePath(workspacePath)
  const project = ensureProjectForWorkspace(wsPath)
  const run = conn.transaction(():
    | { ok: true, approval: ApprovalRequest, task: ScopedTask }
    | { ok: false, reason: 'not-found' | 'pending-exists' | 'invalid' } => {
    const task = getScopedTask(wsPath, taskId)
    if (!task) return { ok: false, reason: 'not-found' }
    const labels = (input.options ?? []).map(o => o?.trim()).filter(Boolean)
    if (labels.length < 2) return { ok: false, reason: 'invalid' }
    if ((task.approvals ?? []).some(a => a.status === 'pending')) {
      return { ok: false, reason: 'pending-exists' }
    }
    const approval: ApprovalRequest = {
      id: `APR-${shortHash(`${taskId}:${input.title}:${nowIso()}`)}`,
      title: input.title.trim(),
      ...(input.detail ? { detail: input.detail } : {}),
      options: labels.map((label, i) => ({ id: `opt-${i + 1}`, label })),
      status: 'pending',
      resumeStatus: task.status === 'blocked' ? 'in_progress' : task.status,
      createdAt: nowIso()
    }
    task.approvals = [approval, ...(task.approvals ?? [])]
    // 票拟即挂起：任务转 blocked（若尚未 blocked），保留锁等待人拍板
    if (task.status !== 'blocked') {
      recordCheckpoint(task, 'status', task.status, 'blocked', input.actor)
      task.status = 'blocked'
    }
    recordCheckpoint(task, 'approval', '', approval.id, input.actor)
    task.updatedAt = nowIso()
    conn
      .prepare(`UPDATE tasks SET approvals = @approvals, status = @status, history = @history,
                updated_at = @updated_at WHERE id = @id AND workspace_path = @workspace_path`)
      .run(taskToRowValues(task))
    return { ok: true, approval, task }
  })
  const outcome = run()
  if (outcome.ok) {
    emitTaskEvent({
      type: 'updated',
      field: 'approval',
      projectId: project.id,
      workspacePath: wsPath,
      taskId
    })
    return { ok: true, approval: outcome.approval, task: stripScope(outcome.task) }
  }
  return outcome
}

/**
 * 批红（仅 REST/人调用，MCP 工具层不暴露——审批不能自批）。
 * 批准：审批转 approved + 自动落一条 DecisionRecord（含选中选项原话）+ 任务恢复 resumeStatus；
 * 驳回：转 rejected、任务保持 blocked。
 */
export function resolveApproval(
  workspacePath: string,
  taskId: string,
  approvalId: string,
  input: { approved: boolean, optionId?: string, note?: string, actor?: string }
):
  | { ok: true, approval: ApprovalRequest, task: ProjectTask, decision?: DecisionRecord }
  | { ok: false, reason: 'not-found' | 'not-pending' | 'invalid-option' } {
  const conn = db()
  const wsPath = normalizePath(workspacePath)
  const project = ensureProjectForWorkspace(wsPath)
  const run = conn.transaction(():
    | { ok: true, approval: ApprovalRequest, task: ScopedTask, decision?: DecisionRecord }
    | { ok: false, reason: 'not-found' | 'not-pending' | 'invalid-option' } => {
    const task = getScopedTask(wsPath, taskId)
    if (!task) return { ok: false, reason: 'not-found' }
    const approval = (task.approvals ?? []).find(a => a.id === approvalId)
    if (!approval || approval.status !== 'pending') {
      return { ok: false, reason: 'not-pending' }
    }
    let decision: DecisionRecord | undefined
    if (input.approved) {
      const option = approval.options.find(o => o.id === input.optionId)
      if (!option) return { ok: false, reason: 'invalid-option' }
      decision = buildDecision({
        title: approval.title,
        rationale: `批红选项：${option.label}${input.note ? `（备注：${input.note}）` : ''}`,
        actor: input.actor ?? 'human'
      })
      task.decisionLog = [decision, ...(task.decisionLog ?? [])]
      approval.status = 'approved'
      approval.resolvedOptionId = option.id
      approval.decisionId = decision.id
      // 恢复到请求前状态（通常 in_progress）
      recordCheckpoint(task, 'status', task.status, approval.resumeStatus, input.actor)
      task.status = approval.resumeStatus
    } else {
      approval.status = 'rejected'
    }
    approval.resolvedAt = nowIso()
    if (input.note) approval.resolveNote = input.note
    recordCheckpoint(task, 'approval.resolve', approval.id, approval.status, input.actor)
    task.updatedAt = nowIso()
    conn
      .prepare(`UPDATE tasks SET approvals = @approvals, decision_log = @decision_log,
                status = @status, history = @history, updated_at = @updated_at
                WHERE id = @id AND workspace_path = @workspace_path`)
      .run(taskToRowValues(task))
    return { ok: true, approval, task, ...(decision ? { decision } : {}) }
  })
  const outcome = run()
  if (!outcome.ok) return outcome
  emitTaskEvent({
    type: 'approval-resolved',
    approved: input.approved,
    optionId: input.optionId,
    projectId: project.id,
    workspacePath: wsPath,
    taskId
  })
  return { ok: true, approval: outcome.approval, task: stripScope(outcome.task), decision: outcome.decision }
}

export function addTraceRef(
  workspacePath: string,
  taskId: string,
  ref: { workspacePath: string, taskId: string, note?: string }
): ProjectTask | undefined {
  const conn = db()
  const wsPath = normalizePath(workspacePath)
  ensureProjectForWorkspace(wsPath)
  const run = conn.transaction((): ScopedTask | undefined => {
    const task = getScopedTask(wsPath, taskId)
    if (!task) return undefined
    task.traceRefs = task.traceRefs ?? []
    task.traceRefs.push({
      workspacePath: normalizePath(ref.workspacePath),
      taskId: ref.taskId,
      ...(ref.note ? { note: ref.note } : {})
    })
    recordCheckpoint(task, 'traceRef', '', `${ref.taskId}@${normalizePath(ref.workspacePath)}`)
    task.updatedAt = nowIso()
    conn
      .prepare(`UPDATE tasks SET trace_refs = @trace_refs, history = @history, updated_at = @updated_at
                WHERE id = @id AND workspace_path = @workspace_path`)
      .run(taskToRowValues(task))
    return task
  })
  const resultTask = run()
  return resultTask ? stripScope(resultTask) : undefined
}

// ---------------------------------------------------------------------------
// 归档 / 删除（删除必须级联清理 JSON 列，无孤儿行）
// ---------------------------------------------------------------------------

export function archiveTask(workspacePath: string, taskId: string, actor?: string): ProjectTask | undefined {
  return updateTask(workspacePath, taskId, { status: 'archived' }, { actor })
}

export function deleteTask(workspacePath: string, taskId: string): boolean {
  const conn = db()
  const wsPath = normalizePath(workspacePath)
  const result = conn
    .prepare(`DELETE FROM tasks WHERE id = ? AND workspace_path = ?`)
    .run(taskId, wsPath)
  return result.changes > 0
}
