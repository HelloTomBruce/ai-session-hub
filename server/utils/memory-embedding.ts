import { getHubDb } from './db'
import { logger } from './logger'

/**
 * 记忆向量基建（TASK-009 召回重构）。
 *
 * 设计：
 * - Provider 三态：off（默认，词面信号兜底）/ ollama（本地，符合数据不出本机）/
 *   openai（OpenAI 兼容 /embeddings 端点，如 DeepSeek/硅基流动/自建网关）
 * - 向量存 SQLite memory_embeddings 表（WAL 多读不冲突，与记忆主存同库）；
 *   JSON 序列化 BLOB，dim 记录维度便于换模型后失效重嵌
 * - 任何失败（未配置/网络/解析）一律返回 null，由词面信号兜底，绝不让保存/召回失败
 */

export type EmbeddingProvider = 'off' | 'ollama' | 'openai'

interface EmbeddingConfig {
  provider: EmbeddingProvider
  url: string
  model: string
  apiKey?: string
}

function readConfig(): EmbeddingConfig {
  const raw = (process.env.HUB_EMBEDDING || 'off').trim().toLowerCase()
  const provider: EmbeddingProvider = raw === 'ollama' || raw === 'openai' ? raw : 'off'
  if (provider === 'off') return { provider, url: '', model: '', apiKey: undefined }
  const url = process.env.HUB_EMBEDDING_URL?.trim()
    || (provider === 'ollama' ? 'http://127.0.0.1:11434' : 'https://api.openai.com/v1')
  return {
    provider,
    url: url.replace(/\/$/, ''),
    model: process.env.HUB_EMBEDDING_MODEL?.trim() || 'bge-m3',
    apiKey: process.env.HUB_EMBEDDING_API_KEY?.trim() || undefined
  }
}

export function embeddingProviderName(): EmbeddingProvider {
  return readConfig().provider
}

/** 文本截断：embedding 输入不需要全量长文，4k 字符覆盖 title+summary+正文精华 */
const MAX_EMBED_CHARS = 4000
/** 单次 embedding 请求超时；端点挂起时快速失败，避免阻塞保存/召回 */
const EMBED_TIMEOUT_MS = 10_000

/** 单文本向量化；provider=off / 失败 / 无有效内容时返回 null（调用方词面兜底） */
export async function embedText(text: string): Promise<{ model: string, vec: number[] } | null> {
  const cfg = readConfig()
  if (cfg.provider === 'off') return null
  const input = (text || '').slice(0, MAX_EMBED_CHARS)
  if (!input.trim()) return null
  try {
    if (cfg.provider === 'ollama') {
      const res = await fetch(`${cfg.url}/api/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: cfg.model, prompt: input }),
        signal: AbortSignal.timeout(EMBED_TIMEOUT_MS)
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json() as { embedding?: number[] }
      if (!Array.isArray(data.embedding) || data.embedding.length === 0) return null
      return { model: cfg.model, vec: data.embedding }
    }
    // openai 兼容 /embeddings
    const res = await fetch(`${cfg.url}/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {})
      },
      body: JSON.stringify({ model: cfg.model, input }),
      signal: AbortSignal.timeout(EMBED_TIMEOUT_MS)
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json() as { data?: Array<{ embedding?: number[] }> }
    const vec = data.data?.[0]?.embedding
    if (!Array.isArray(vec) || vec.length === 0) return null
    return { model: cfg.model, vec }
  } catch (err) {
    logger.warn('[Embedding] embedText failed:', err instanceof Error ? err.message : String(err))
    return null
  }
}

/** 回写/插入记忆向量（saveMemory 尽力调用；失败静默，词面信号兜底） */
export function upsertMemoryVector(id: string, model: string, vec: number[]): void {
  try {
    const db = getHubDb()
    if (!db) return
    db.prepare(
      'INSERT INTO memory_embeddings (id, model, dim, vec, updated_at) VALUES (?, ?, ?, ?, ?) '
      + 'ON CONFLICT(id) DO UPDATE SET model = excluded.model, dim = excluded.dim, vec = excluded.vec, updated_at = excluded.updated_at'
    ).run(id, model, vec.length, Buffer.from(JSON.stringify(vec), 'utf-8'), Date.now())
  } catch (err) {
    logger.warn('[Embedding] upsertMemoryVector failed:', err instanceof Error ? err.message : String(err))
  }
}

/** 删除指定记忆的向量（删除记忆/内容变更且重嵌失败时调用，避免陈旧向量参与召回） */
export function deleteMemoryVector(id: string): void {
  try {
    const db = getHubDb()
    if (!db) return
    db.prepare('DELETE FROM memory_embeddings WHERE id = ?').run(id)
  } catch (err) {
    logger.warn('[Embedding] deleteMemoryVector failed:', err instanceof Error ? err.message : String(err))
  }
}

/**
 * 批量读取候选向量（id 集合 ≤500，SQLite 参数上限内）。
 * 传入 model/dim 时只返回同模型、同维度向量——换 embedding 模型后旧向量自动失效，
 * 避免同维度但不同模型空间之间做无意义余弦比较。
 */
export function getMemoryVectors(ids: string[], filter?: { model?: string, dim?: number }): Map<string, number[]> {
  const map = new Map<string, number[]>()
  if (ids.length === 0) return map
  try {
    const db = getHubDb()
    if (!db) return map
    const placeholders = ids.map(() => '?').join(',')
    const params: Array<string | number> = [...ids]
    let sql = `SELECT id, vec FROM memory_embeddings WHERE id IN (${placeholders})`
    if (filter?.model) {
      sql += ' AND model = ?'
      params.push(filter.model)
    }
    if (filter?.dim) {
      sql += ' AND dim = ?'
      params.push(filter.dim)
    }
    const rows = db.prepare(sql).all(...params) as Array<{ id: string, vec: Buffer | null }>
    for (const row of rows) {
      if (!row.vec) continue
      try {
        const vec = JSON.parse(row.vec.toString('utf-8')) as number[]
        if (Array.isArray(vec) && vec.length > 0) map.set(row.id, vec)
      } catch {
        // 单条损坏向量跳过
      }
    }
  } catch (err) {
    logger.warn('[Embedding] getMemoryVectors failed:', err instanceof Error ? err.message : String(err))
  }
  return map
}
