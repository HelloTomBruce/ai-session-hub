/**
 * correlate（RFC-003 §13.4）：headless 回执 → 会话绑定（L2' 精确规则）。
 * 候选：cwd 精确匹配 + platform 匹配 + startedAt-60s 之后；唯一命中绑定，
 * 0 命中有界重试（30/60/120s），多命中取最近邻、间隔 <30s 标 ambiguous。
 */
import { getHubDb } from '../db'
import { logger } from '../logger'
import { getTask } from '../task-service/store'
import { updateStageRun, stageRunContext } from './runs-store'
import type { StageRun } from './runs-store'

const RETRY_DELAYS_MS = [30_000, 60_000, 120_000]
const WINDOW_BEFORE_MS = 60_000
const AMBIGUOUS_GAP_MS = 30_000

export type CorrelateResult
  = | { outcome: 'bound', sessionId: string }
    | { outcome: 'unverified' }
    | { outcome: 'ambiguous' }

function queryCandidates(cwd: string, platform: string, startedAtMs: number): Array<{ id: string, startedMs: number }> {
  const conn = getHubDb()
  if (!conn) return []
  const rows = conn
    .prepare(
      `SELECT id, created_at FROM sessions_cache
       WHERE cwd = ? AND platform = ? AND created_at >= ?
       ORDER BY created_at ASC`
    )
    .all(cwd, platform, startedAtMs - WINDOW_BEFORE_MS) as Array<{ id: string, created_at: number }>
  return rows.map(r => ({ id: r.id, startedMs: r.created_at }))
}

/**
 * 尝试绑定一次；0 命中时安排有界重试（setTimeout，进程内）。
 * 多命中取最近邻（与 startedAt 差最小者），且与次近邻间隔 <30s 视为 ambiguous。
 */
export function correlateStageRun(stageRun: StageRun, executorId: string, startedAtMs: number): CorrelateResult {
  const ctx = stageRunContext(stageRun)
  if (!ctx) return { outcome: 'unverified' }
  const candidates = queryCandidates(ctx.workspacePath, executorId, startedAtMs)

  if (candidates.length === 1) {
    updateStageRun(stageRun.id, { sessionId: candidates[0]!.id })
    logger.info(`[correlate] ${stageRun.id} → session ${candidates[0]!.id}`)
    return { outcome: 'bound', sessionId: candidates[0]!.id }
  }

  if (candidates.length >= 2) {
    // 最近邻：created_at 与 stage 开始时间差最小者
    const sorted = [...candidates].sort((a, b) =>
      Math.abs(a.startedMs - startedAtMs) - Math.abs(b.startedMs - startedAtMs))
    const nearest = sorted[0]!
    const runnerUp = sorted[1]!
    if (Math.abs(nearest.startedMs - runnerUp.startedMs) < AMBIGUOUS_GAP_MS) {
      logger.warn(`[correlate] ${stageRun.id} ambiguous (${candidates.length} candidates within 30s) — 人工核对`)
      return { outcome: 'ambiguous' }
    }
    updateStageRun(stageRun.id, { sessionId: nearest.id })
    logger.info(`[correlate] ${stageRun.id} → session ${nearest.id} (nearest of ${candidates.length})`)
    return { outcome: 'bound', sessionId: nearest.id }
  }

  // 0 命中：有界重试
  scheduleRetries(stageRun, executorId, startedAtMs, 0)
  return { outcome: 'unverified' }
}

function scheduleRetries(stageRun: StageRun, executorId: string, startedAtMs: number, attempt: number): void {
  if (attempt >= RETRY_DELAYS_MS.length) {
    logger.warn(`[correlate] ${stageRun.id} sessionUnverified（重试耗尽）`)
    return
  }
  setTimeout(() => {
    // 会话可能在插件同步后出现；stageRun 已 done 且仍未绑定才继续
    // unref：有界重试定时器不阻塞进程退出（node:test 等场景）
    const retryCtx = stageRunContext(stageRun)
    const task = retryCtx ? getTask(retryCtx.workspacePath, stageRun.taskId) : undefined
    if (!retryCtx || !task) return
    const candidates = queryCandidates(retryCtx.workspacePath, executorId, startedAtMs)
    if (candidates.length === 1) {
      updateStageRun(stageRun.id, { sessionId: candidates[0]!.id })
      logger.info(`[correlate] retry#${attempt + 1} bound ${stageRun.id} → ${candidates[0]!.id}`)
    } else if (candidates.length === 0) {
      scheduleRetries(stageRun, executorId, startedAtMs, attempt + 1)
    } else {
      logger.warn(`[correlate] retry#${attempt + 1} ${stageRun.id} ambiguous — 人工核对`)
    }
  }, RETRY_DELAYS_MS[attempt]).unref()
}
