/**
 * Run 持久化（RFC-003 §13.1）：workflow_runs + workflow_stage_runs。
 */
import crypto from 'node:crypto'
import { getHubDb } from '../db'
import { logger } from '../logger'
import { getProjectById } from '../task-service/projects-store'
import { getWorkflowById } from './store'
import type { Workflow, WorkflowStage } from './types'

export type RunStatus = 'pending-confirm' | 'running' | 'paused' | 'blocked' | 'done' | 'failed' | 'cancelled'
export type StageRunStatus = 'pending' | 'dispatched' | 'running' | 'done' | 'failed' | 'fallback-pull' | 'cancelled'

export interface StageRun {
  id: string
  runId: string
  stageId: string
  taskId: string
  status: StageRunStatus
  executor?: string
  pid?: number
  attempt: number
  permission: string
  startedAt?: string
  finishedAt?: string
  lastError?: string
  sessionId?: string
  createdAt: string
}

export interface Run {
  id: string
  workflowId: string
  status: RunStatus
  startedAt?: string
  finishedAt?: string
  createdAt: string
  stages?: StageRun[]
}

export interface StageRunPatch {
  status?: StageRunStatus
  executor?: string
  pid?: number
  attempt?: number
  lastError?: string
  sessionId?: string
  startedAt?: string
  finishedAt?: string
}

function hash(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 10)
}

function db() {
  const conn = getHubDb()
  if (!conn) throw new Error('[workflow-service] SQLite 连接不可用')
  return conn
}

function rowToStageRun(row: Record<string, unknown>): StageRun {
  const st = (key: string): string | undefined => {
    const v = row[key]
    return typeof v === 'string' && v ? v : undefined
  }
  return {
    id: row.id as string,
    runId: row.run_id as string,
    stageId: row.stage_id as string,
    taskId: row.task_id as string,
    status: row.status as StageRunStatus,
    attempt: (row.attempt as number) ?? 0,
    permission: (row.permission as string) ?? 'workspace-write',
    createdAt: row.created_at as string,
    ...(st('executor') ? { executor: st('executor') } : {}),
    ...(row.pid ? { pid: row.pid as number } : {}),
    ...(st('started_at') ? { startedAt: st('started_at') } : {}),
    ...(st('finished_at') ? { finishedAt: st('finished_at') } : {}),
    ...(st('last_error') ? { lastError: st('last_error') } : {}),
    ...(st('session_id') ? { sessionId: st('session_id') } : {})
  }
}

function runFromRow(row: Record<string, unknown>): Run {
  return {
    id: row.id as string,
    workflowId: row.workflow_id as string,
    status: row.status as RunStatus,
    createdAt: row.created_at as string,
    ...(row.started_at ? { startedAt: row.started_at as string } : {}),
    ...(row.finished_at ? { finishedAt: row.finished_at as string } : {})
  }
}

function getRunRow(runId: string): Record<string, unknown> | undefined {
  return db().prepare(`SELECT * FROM workflow_runs WHERE id = ?`).get(runId) as Record<string, unknown> | undefined
}

/** 创建 Run + 全部 stageRuns（pending；preferredExecutor 作为各阶段偏好派发器） */
export function createRun(input: { workflowId: string, status?: RunStatus, preferredExecutor?: string }): Run {
  const workflow = getWorkflowById(input.workflowId)
  if (!workflow) throw new Error(`Workflow ${input.workflowId} not found`)
  if (!getProjectById(workflow.projectId)) throw new Error('workflow project missing')

  const now = new Date().toISOString()
  const runId = `run-${hash(`${input.workflowId}:${now}`)}`
  const status = input.status ?? 'pending-confirm'
  const conn = db()
  const txn = conn.transaction(() => {
    conn
      .prepare(
        `INSERT INTO workflow_runs (id, workflow_id, status, started_at, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(runId, input.workflowId, status, status === 'running' ? now : null, now)
    const insert = conn.prepare(
      `INSERT INTO workflow_stage_runs (id, run_id, stage_id, task_id, status, executor, permission, created_at)
       VALUES (?, ?, ?, ?, 'pending', ?, 'workspace-write', ?)`
    )
    for (const stage of workflow.stages) {
      insert.run(`srun-${hash(`${runId}:${stage.id}`)}`, runId, stage.id, stage.taskId!, input.preferredExecutor ?? null, now)
    }
  })
  txn()
  logger.info(`[workflow-service] run created ${runId} (${status})`)
  return getRun(runId)!
}

export function getRun(runId: string): Run | undefined {
  const row = getRunRow(runId)
  if (!row) return undefined
  const run = runFromRow(row)
  run.stages = (db()
    .prepare(`SELECT * FROM workflow_stage_runs WHERE run_id = ? ORDER BY created_at ASC, id ASC`)
    .all(runId) as Array<Record<string, unknown>>).map(rowToStageRun)
  return run
}

export function listRuns(workflowId?: string): Run[] {
  const rows = (
    workflowId
      ? db().prepare(`SELECT * FROM workflow_runs WHERE workflow_id = ? ORDER BY created_at DESC`).all(workflowId)
      : db().prepare(`SELECT * FROM workflow_runs ORDER BY created_at DESC`).all()
  ) as Array<Record<string, unknown>>
  return rows.map((row) => {
    const run = runFromRow(row)
    run.stages = (db()
      .prepare(`SELECT * FROM workflow_stage_runs WHERE run_id = ? ORDER BY created_at ASC, id ASC`)
      .all(run.id) as Array<Record<string, unknown>>).map(rowToStageRun)
    return run
  })
}

export function updateRunStatus(runId: string, status: RunStatus): Run | undefined {
  const now = new Date().toISOString()
  const existing = getRun(runId)
  if (!existing) return undefined
  const startedAt = status === 'running' && !existing.startedAt ? now : existing.startedAt ?? null
  const finishedAt = ['done', 'failed', 'cancelled'].includes(status) ? now : null
  db()
    .prepare(
      `UPDATE workflow_runs SET status = ?, started_at = COALESCE(?, started_at), finished_at = COALESCE(?, finished_at)
       WHERE id = ?`
    )
    .run(status, startedAt, finishedAt, runId)
  return getRun(runId)
}

export function updateStageRun(stageRunId: string, patch: StageRunPatch): StageRun | undefined {
  const fieldMap: Array<[keyof StageRunPatch, string]> = [
    ['status', 'status'],
    ['executor', 'executor'],
    ['pid', 'pid'],
    ['attempt', 'attempt'],
    ['lastError', 'last_error'],
    ['sessionId', 'session_id'],
    ['startedAt', 'started_at'],
    ['finishedAt', 'finished_at']
  ]
  const binds: Record<string, unknown> = { id: stageRunId }
  const sets: string[] = []
  for (const [key, col] of fieldMap) {
    const value = patch[key]
    if (value !== undefined) {
      binds[col] = value
      sets.push(`${col} = @${col}`)
    }
  }
  if (sets.length === 0) return undefined
  const row = db()
    .prepare(`UPDATE workflow_stage_runs SET ${sets.join(', ')} WHERE id = @id RETURNING *`)
    .get(binds) as Record<string, unknown> | undefined
  return row ? rowToStageRun(row) : undefined
}

/** 阶段所属工作流上下文（correlate / 引擎回执处理用） */
export function stageRunContext(stageRun: StageRun): {
  workflow: Workflow
  stage: WorkflowStage
  workspacePath: string
} | undefined {
  const row = getRunRow(stageRun.runId)
  if (!row) return undefined
  const workflow = getWorkflowById(row.workflow_id as string)
  if (!workflow) return undefined
  const stage = workflow.stages.find(st => st.id === stageRun.stageId)
  if (!stage) return undefined
  const wsPath = getProjectById(workflow.projectId)?.rootPath
  if (!wsPath) return undefined
  return { workflow, stage, workspacePath: wsPath }
}

export function runWorkflowId(runId: string): string | undefined {
  return getRunRow(runId)?.workflow_id as string | undefined
}
