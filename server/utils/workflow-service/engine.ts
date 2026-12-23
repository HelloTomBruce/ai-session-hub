/**
 * 派发引擎（RFC-003 §13.5）：通道 B 单阶段派发与回执处理。
 * W3 调度器（§14）负责候选选择与并发闸门；本模块只做「派发一个 stage + 回执闭环」。
 *
 * 回执闭环（SOP 不守时兜底）：
 * - 回执 ok 且任务已被 agent conclude → 仅 correlate
 * - 回执 ok 但任务未 conclude → 引擎代写结论（source: engine, review）+ correlate
 * - 回执失败 → stageRun 标 failed（重试/降级决策属 W3 调度器）
 */
import fs from 'node:fs/promises'
import pathMod from 'node:path'
import { logger } from '../logger'
import { addConclusion, claimTask, getTask, releaseTask } from '../task-service/store'
import { runWithExecutor } from './executors/executor-registry'
import { cleanupPromptFile } from './executors/cli-base'
import { correlateStageRun } from './correlate'
import { updateStageRun, stageRunContext, updateRunStatus, getRun } from './runs-store'
import type { StageRun } from './runs-store'
import { buildContextPack } from './context-pack'
import { fireStageCompleted } from './engine-hooks'

export const ENGINE_CLAIM_OWNER = 'workflow-engine'

/** 日志落盘：HUB_HOME/logs/workflow-runs/<runId>/<stageRunId>.log */
async function logWriter(runId: string, stageRunId: string): Promise<(line: string) => void> {
  const hubHome = process.env.HUB_HOME?.trim() || pathMod.join(process.env.HOME ?? '', '.session-hub')
  const dir = pathMod.join(hubHome, 'logs', 'workflow-runs', runId)
  await fs.mkdir(dir, { recursive: true })
  const file = pathMod.join(dir, `${stageRunId}.log`)
  const stream = (await fs.open(file, 'a')).createWriteStream()
  return (line: string) => {
    stream.write(`${new Date().toISOString()} ${line}\n`)
  }
}

/** 派发并跟踪一个阶段（由 W3 调度器调用；W2 阶段被 run confirm 后逐个调用） */
export async function dispatchStage(stageRun: StageRun, opts?: {
  executorId?: string
  timeoutMs?: number
  permission?: 'read-only' | 'workspace-write' | 'full'
}): Promise<void> {
  const ctx = stageRunContext(stageRun)
  if (!ctx) {
    updateStageRun(stageRun.id, { status: 'failed', lastError: 'stage context missing' })
    return
  }
  const { workflow, stage, workspacePath } = ctx
  const executorId = opts?.executorId ?? stageRun.executor ?? 'pi'
  const timeoutMs = opts?.timeoutMs ?? 30 * 60_000

  // 1. 引擎认领（防通道 A agent 同时抢走；租约覆盖超时窗口）
  const claim = claimTask(workspacePath, stageRun.taskId, {
    owner: ENGINE_CLAIM_OWNER,
    sessionHint: `workflow-run:${stageRun.runId}`,
    leaseMinutes: Math.ceil((timeoutMs * 1.2) / 60_000)
  })
  if (!claim.ok) {
    updateStageRun(stageRun.id, { status: 'failed', lastError: `claim conflict: ${claim.claim?.owner}` })
    return
  }

  // 2. 组装上下文包
  const pack = await buildContextPack(workflow, stage, workspacePath, stageRun.taskId)

  updateStageRun(stageRun.id, {
    status: 'running',
    executor: executorId,
    startedAt: new Date().toISOString()
  })
  const writeLog = await logWriter(stageRun.runId, stageRun.id)
  const startedAtMs = Date.now()

  try {
    // 3. spawn executor
    const receipt = await runWithExecutor(executorId, {
      runId: stageRun.runId,
      stageRunId: stageRun.id,
      taskId: stageRun.taskId,
      title: stage.title,
      cwd: workspacePath
    }, pack, {
      timeoutMs,
      permission: (opts?.permission ?? 'workspace-write'),
      onLog: writeLog
    })
    await cleanupPromptFile(stageRun.id)
    writeLog(`[receipt] ok=${receipt.ok} exit=${receipt.exitCode ?? '-'} dur=${receipt.durationMs}ms`)

    if (!receipt.ok) {
      updateStageRun(stageRun.id, {
        status: 'failed',
        finishedAt: new Date().toISOString(),
        lastError: receipt.lastError ?? `exit ${receipt.exitCode}`
      })
      // 释放租约（重试/降级决策属 W3 调度器）
      releaseTask(workspacePath, stageRun.taskId, { owner: ENGINE_CLAIM_OWNER })
      writeLog('[result] FAILED')
      return
    }

    // 4. SOP 兜底：agent 未 conclude 则引擎代写（review 而非 done）
    const task = getTask(workspacePath, stageRun.taskId)
    if (task && task.status !== 'done' && task.status !== 'review') {
      addConclusion(workspacePath, stageRun.taskId, {
        summary: `[engine-crafted] ${receipt.summaryLine ?? 'headless 执行完成，agent 未按 SOP 结单'}`,
        source: 'engine',
        targetStatus: 'review',
        platform: executorId,
        actor: ENGINE_CLAIM_OWNER
      })
      writeLog('[result] engine-crafted conclusion (review)')
    }

    // 无条件释放引擎租约（重试派发已 review 的任务时 claim 不经 conclude 路径）
    releaseTask(workspacePath, stageRun.taskId, { owner: ENGINE_CLAIM_OWNER })
    updateStageRun(stageRun.id, {
      status: 'done',
      finishedAt: new Date().toISOString(),
      ...(receipt.sessionHint ? { sessionId: receipt.sessionHint.sessionId } : {})
    })
    fireStageCompleted()

    // 5. correlate（agent 自报优先；headless 用 L2' 规则）
    const sessionId = receipt.sessionHint?.sessionId
      ?? getTask(workspacePath, stageRun.taskId)?.claim?.sessionHint
    if (sessionId) {
      updateStageRun(stageRun.id, { sessionId })
      writeLog(`[correlate] self-reported ${sessionId}`)
    } else {
      correlateStageRun(stageRun, executorId, startedAtMs)
    }

    // 6. 评估 run 是否全部完成
    evaluateRunCompletion(stageRun.runId)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error(`[workflow-service] dispatchStage ${stageRun.id} error:`, err)
    updateStageRun(stageRun.id, {
      status: 'failed',
      finishedAt: new Date().toISOString(),
      lastError: message
    })
    releaseTask(workspacePath, stageRun.taskId, { owner: ENGINE_CLAIM_OWNER })
  }
}

/** run 内全部 stageRun terminal → run done（W3 调度器会扩展更细的生命周期） */
export function evaluateRunCompletion(runId: string): void {
  const run = getRunSilently(runId)
  if (!run || run.status === 'cancelled' || run.status === 'done') return
  const stages = run.stages ?? []
  if (stages.length > 0 && stages.every(st => ['done', 'cancelled'].includes(st.status))) {
    updateRunStatus(runId, 'done')
    logger.info(`[workflow-service] run ${runId} done`)
  }
}
function getRunSilently(runId: string): ReturnType<typeof getRun> {
  try {
    return getRun(runId)
  } catch {
    return undefined
  }
}
