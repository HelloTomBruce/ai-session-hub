/**
 * 工作流调度器（RFC-003 §14）：W3 核心。纯内存决策 + 事件驱动，无定时循环。
 *
 * 输入五类：task 事件（done/approval-resolved/deleted/updated-conclusion）/
 * executor 回执 / correlate 结果 / 闸门位释放 / 状态变更（confirm/pause/resume/cancel）。
 * 每次输入到达 → evaluateRun()。
 *
 * 并发闸门：全局 2 / per-tool 1 / per-project 2（HUB 环境变量可覆盖）。
 * 重试：attempt < 2 退避 5s→15s（占闸门位）；耗尽 → fallback-pull 降级通道 A。
 * 崩溃恢复：nitro 启动扫描 running/paused run 的 dispatched/running stageRun
 * → fallback-pull（租约惰性过期，无需清理）。
 */
import { getRun, listRuns, updateRunStatus, updateStageRun } from './runs-store'
import type { Run, StageRun } from './runs-store'
import { getWorkflowById } from './store'
import { getTask, releaseTask } from '../task-service/store'
import { getProjectById } from '../task-service/projects-store'
import { dispatchStage, ENGINE_CLAIM_OWNER } from './engine'
import { onTaskEvent } from '../task-service/events'
import type { TaskEvent } from '../task-service/events'
import { setOnStageCompleted } from './engine-hooks'
import { logger } from '../logger'

export const MAX_STAGE_ATTEMPTS = 2
export const BACKOFF_MS = [5_000, 15_000]

function limits() {
  return {
    global: Number(process.env.WF_MAX_CONCURRENT_PUSH ?? 2),
    tool: Number(process.env.WF_MAX_PER_TOOL ?? 1),
    project: Number(process.env.WF_MAX_PER_PROJECT ?? 2)
  }
}

const slots = {
  global: 0,
  byTool: new Map<string, number>(),
  byProject: new Map<string, number>()
}

function tryAcquire(executorId: string, projectId: string): boolean {
  const lim = limits()
  if (slots.global >= lim.global) return false
  if ((slots.byTool.get(executorId) ?? 0) >= lim.tool) return false
  if ((slots.byProject.get(projectId) ?? 0) >= lim.project) return false
  slots.global++
  slots.byTool.set(executorId, (slots.byTool.get(executorId) ?? 0) + 1)
  slots.byProject.set(projectId, (slots.byProject.get(projectId) ?? 0) + 1)
  return true
}

function releaseSlot(executorId: string, projectId: string): void {
  slots.global = Math.max(0, slots.global - 1)
  slots.byTool.set(executorId, Math.max(0, (slots.byTool.get(executorId) ?? 0) - 1))
  slots.byProject.set(projectId, Math.max(0, (slots.byProject.get(projectId) ?? 0) - 1))
}

function workflowOf(run: Run) {
  return getWorkflowById(run.workflowId)
}

function wsPathOf(run: Run): string | undefined {
  return getProjectById(run.workflowId)?.rootPath
    ? getProjectById(run.workflowId)!.rootPath
    : undefined
}

function stageOf(run: Run, stageRun: StageRun) {
  return run.stages && workflowOf(run)
    ? (workflowOf(run)!.stages.find(st => st.id === stageRun.stageId) ?? undefined)
    : undefined
}

/** 阶段是否被闸门票拟挂起 */
function isGateBlocked(task: ReturnType<typeof getTask>): boolean {
  return !!task && task.status === 'blocked'
    && (task.approvals ?? []).some(a => a.status === 'pending')
}

/** 阶段依赖的 stageRun 列表 */
function dependsOnStageRuns(run: Run, stageRun: StageRun): StageRun[] {
  const stage = stageOf(run, stageRun)
  if (!stage) return []
  return (run.stages ?? []).filter(sr => stage.dependsOn.includes(sr.stageId))
}

/**
 * 核心：对单个 run 做一轮调度决策。幂等，可被任意输入触发。
 */
export function evaluateRun(runId: string): void {
  const run = getRun(runId)
  if (!run) return
  if (!['running', 'paused'].includes(run.status)) return
  const paused = run.status === 'paused'
  const wsPath = wsPathOf(run)
  if (!wsPath) return
  for (const stageRun of run.stages ?? []) {
    if (['done', 'cancelled', 'fallback-pull'].includes(stageRun.status)) continue
    if (['dispatched', 'running'].includes(stageRun.status)) continue

    const task = getTask(wsPath, stageRun.taskId)
    if (!task) {
      // 阶段任务被删 → 该阶段取消，不留悬挂
      updateStageRun(stageRun.id, { status: 'cancelled', lastError: 'task deleted' })
      continue
    }

    // 完成判定：task done；engine 代写 review 也计为阶段完成
    if (task.status === 'done' || (task.status === 'review' && task.conclusions?.[0]?.source === 'engine')) {
      updateStageRun(stageRun.id, { status: 'done', finishedAt: new Date().toISOString() })
      continue
    }

    // 闸门票拟挂起 → 等人批红
    if (isGateBlocked(task)) continue

    // 依赖未全部完成 → 等待
    const depStageRuns = dependsOnStageRuns(run, stageRun)
    if (depStageRuns.some(dep => dep.status !== 'done')) continue

    // 通道 A 已放行 → 任务就绪等 agent 拉取，引擎不再介入
    if (stageRun.status === 'fallback-pull') continue

    // paused / 被他人租约锁定 → 不派发
    if (paused) continue
    if (task.claim && task.claim.owner !== ENGINE_CLAIM_OWNER) continue

    // 派发决策：preferred executor 可用 → push；否则通道 A
    const executorId = preferredExecutor(run)
    if (!executorId) {
      updateStageRun(stageRun.id, { status: 'fallback-pull' })
      continue
    }
    if (!tryAcquire(executorId, run.workflowId)) continue

    updateStageRun(stageRun.id, { status: 'dispatched', executor: executorId })
    void dispatchStage(stageRun, { executorId, timeoutMs: stageTimeoutMs() }).then(() => {
      releaseSlot(executorId, run.workflowId)
      handleReceiptOutcome(runId, stageRun.id)
      // 回执后重评（推进下游）
      evaluateRun(runId)
    })
  }

  // 收尾：全部 stageRun done → run done
  const all = getRun(runId)?.stages ?? []
  if (all.length > 0 && all.every(st => st.status === 'done')) {
    updateRunStatus(runId, 'done')
  }
}

/** 回执失败 → 重试（退避占位）或降级 fallback-pull */
function handleReceiptOutcome(runId: string, stageRunId: string): void {
  const run = getRun(runId)
  const stageRun = run?.stages?.find(st => st.id === stageRunId)
  if (!run || !stageRun || stageRun.status !== 'failed') return
  const workflow = workflowOf(run)
  const wsPath = wsPathOf(run)
  if (!workflow || !wsPath) return

  const attempt = stageRun.attempt
  if (attempt < MAX_STAGE_ATTEMPTS) {
    const executorId = stageRun.executor ?? 'pi'
    if (!tryAcquire(executorId, run.workflowId)) {
      updateStageRun(stageRunId, { status: 'fallback-pull' })
      return
    }
    const delay = BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)]!
    const timer = setTimeout(() => {
      releaseSlot(executorId, run.workflowId)
      const sr = getRun(runId)?.stages?.find(st => st.id === stageRunId)
      if (!sr || sr.status !== 'failed') return
      updateStageRun(stageRunId, { attempt: attempt + 1, status: 'pending', lastError: undefined })
      evaluateRun(runId)
    }, delay)
    timer.unref()
  } else {
    releaseTask(wsPath, stageRun.taskId, { owner: ENGINE_CLAIM_OWNER })
    updateStageRun(stageRunId, { status: 'fallback-pull', finishedAt: new Date().toISOString() })
    logger.info(`[workflow-scheduler] ${stageRunId} exhausted attempts → fallback-pull`)
  }
}

function preferredExecutor(run: Run): string | null {
  const declared = run.stages?.find(st => st.executor)?.executor
  return declared ?? null
}

function stageTimeoutMs(): number {
  return Number(process.env.WF_STAGE_TIMEOUT_MS ?? 30 * 60_000)
}

// ---------------------------------------------------------------------------
// 生命周期控制
// ---------------------------------------------------------------------------

export function pauseRun(runId: string): Run | undefined {
  const run = getRun(runId)
  if (!run || run.status !== 'running') return undefined
  return updateRunStatus(runId, 'paused')
}

export function resumeRun(runId: string): Run | undefined {
  const run = getRun(runId)
  if (!run || run.status !== 'paused') return undefined
  const result = updateRunStatus(runId, 'running')
  evaluateRun(runId)
  return result
}

export function cancelRun(runId: string): Run | undefined {
  const run = getRun(runId)
  if (!run) return undefined
  if (['done', 'cancelled'].includes(run.status)) return run
  const wsPath = wsPathOf(run)
  for (const stageRun of run.stages ?? []) {
    if (stageRun.status === 'dispatched' || stageRun.status === 'running') {
      if (stageRun.pid) {
        try {
          process.kill(stageRun.pid, 'SIGTERM')
        } catch {
          // 进程已退出
        }
      }
      if (wsPath) releaseTask(wsPath, stageRun.taskId, { owner: ENGINE_CLAIM_OWNER })
      updateStageRun(stageRun.id, { status: 'cancelled', finishedAt: new Date().toISOString() })
    } else if (!['done', 'cancelled'].includes(stageRun.status)) {
      updateStageRun(stageRun.id, { status: 'cancelled', finishedAt: new Date().toISOString() })
    }
  }
  return updateRunStatus(runId, 'cancelled')
}

// ---------------------------------------------------------------------------
// 崩溃恢复（nitro 启动时调用）
// ---------------------------------------------------------------------------

export function recoverInterruptedRuns(): number {
  let recovered = 0
  for (const run of listRuns()) {
    if (!['running', 'paused'].includes(run.status)) continue
    const wsPath = wsPathOf(run)
    for (const stageRun of run.stages ?? []) {
      if (!['dispatched', 'running'].includes(stageRun.status)) continue
      if (wsPath) releaseTask(wsPath, stageRun.taskId, { owner: ENGINE_CLAIM_OWNER })
      updateStageRun(stageRun.id, {
        status: 'fallback-pull',
        lastError: 'interrupted by server restart'
      })
      recovered++
    }
  }
  if (recovered > 0) logger.info(`[workflow-scheduler] recovered ${recovered} interrupted stageRun(s) → fallback-pull`)
  return recovered
}

// ---------------------------------------------------------------------------
// 初始化：task 事件 + engine 完成回调 → evaluateRun
// ---------------------------------------------------------------------------

let started = false

export function startScheduler(): void {
  if (started) return
  started = true
  recoverInterruptedRuns()

  onTaskEvent((e: TaskEvent) => {
    if (!['done', 'approval-resolved', 'deleted', 'updated'].includes(e.type)) return
    for (const run of listRuns()) {
      if (!['running', 'paused'].includes(run.status)) continue
      if (run.stages?.some(st => st.taskId === e.taskId)) evaluateRun(run.id)
    }
  })

  setOnStageCompleted(() => {
    for (const run of listRuns()) {
      if (run.status === 'running') evaluateRun(run.id)
    }
  })

  logger.info('[workflow-scheduler] started (event-driven)')
}
