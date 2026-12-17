import { logger } from './logger'
import { memoryService } from './memory-service'
import { embedText, upsertMemoryVector, embeddingProviderName } from './memory-embedding'

/**
 * 批量重嵌全部记忆向量（换 embedding 模型后的一键重建入口）。
 *
 * 设计：
 * - 模块级单例状态机：同一服务进程同一时间只允许一个重嵌任务；
 *   进度经 GET /api/memory/reembed 轮询，取消经 DELETE
 * - 嵌入输入与 saveMemory 写入路径同构（title+summary+content，4k 截断），
 *   保证「重嵌」与「增量写」产出的向量语义一致
 * - 只刷向量缓存（memory_embeddings），不触碰记忆本体行与 updated_at，
 *   失败不中断整批（逐条记失败数，结束回显汇总）
 * - provider=off 时拒绝启动（没有语义向量可重建）
 */

export interface ReembedState {
  running: boolean
  /** 待处理总数（列表拉取后填充） */
  total: number
  /** 成功写入向量数 */
  done: number
  /** 嵌入失败数（端点不通/空向量等） */
  failed: number
  /** 本次实际使用的嵌入模型（由端点返回） */
  model: string
  /** 向量维度（由端点返回） */
  dim: number
  startedAt: number
  finishedAt: number | null
  cancelled: boolean
}

const state: ReembedState = {
  running: false,
  total: 0,
  done: 0,
  failed: 0,
  model: '',
  dim: 0,
  startedAt: 0,
  finishedAt: null,
  cancelled: false
}

export function getReembedState(): ReembedState & { provider: string } {
  return { ...state, provider: embeddingProviderName() }
}

export function cancelReembed(): boolean {
  if (!state.running) return false
  state.cancelled = true
  logger.info('[Reembed] cancellation requested')
  return true
}

export async function startReembed(): Promise<{ started: boolean, reason?: string }> {
  if (embeddingProviderName() === 'off') {
    return { started: false, reason: 'provider 为 off，请先在设置中选择 ollama 或 openai 并保存' }
  }
  if (state.running) {
    return { started: false, reason: '已有重嵌任务进行中' }
  }

  state.running = true
  state.cancelled = false
  state.total = 0
  state.done = 0
  state.failed = 0
  state.model = ''
  state.dim = 0
  state.startedAt = Date.now()
  state.finishedAt = null

  // 异步执行，接口立即返回启动确认；进度走轮询
  void runReembed()
  return { started: true }
}

async function runReembed(): Promise<void> {
  try {
    const { items } = await memoryService.listMemories({ limit: 1000000 })
    state.total = items.length
    logger.info(`[Reembed] started: ${items.length} memories`)

    for (const item of items) {
      if (state.cancelled) break
      const input = `${item.title}\n${item.summary}\n${item.content}`.slice(0, 4000)
      const emb = await embedText(input)
      if (emb) {
        upsertMemoryVector(item.id, emb.model, emb.vec)
        state.model = emb.model
        state.dim = emb.vec.length
        state.done++
      } else {
        state.failed++
      }
    }

    logger.info(`[Reembed] finished: done=${state.done} failed=${state.failed} cancelled=${state.cancelled}`)
  } catch (err) {
    logger.error('[Reembed] run failed:', err)
  } finally {
    state.running = false
    state.finishedAt = Date.now()
  }
}
