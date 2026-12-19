import { getHubDb } from './db'
import { logger } from './logger'
import { getEmbeddingSettings } from './embedding-config'

/**
 * 记忆向量基建（TASK-009 召回重构；TASK-017 接入持久化设置）。
 *
 * 设计：
 * - Provider 三态：off（默认，词面信号兜底）/ ollama（本地，符合数据不出本机）/
 *   openai（OpenAI 兼容 /embeddings 端点，如 DeepSeek/硅基流动/自建网关）
 * - 配置源：embedding-provider.json（UI 可配）优先，HUB_EMBEDDING* 环境变量兜底；
 *   详见 embedding-config.ts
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
  const s = getEmbeddingSettings()
  return {
    provider: s.provider,
    url: s.url,
    model: s.model,
    apiKey: s.apiKey || undefined
  }
}

export function embeddingProviderName(): EmbeddingProvider {
  return readConfig().provider
}

/** 文本截断：embedding 输入不需要全量长文，4k 字符覆盖 title+summary+正文精华 */
const MAX_EMBED_CHARS = 4000
/** 单次 embedding 请求超时；端点挂起时快速失败，避免阻塞保存/召回 */
const EMBED_TIMEOUT_MS = 10_000

/** 从非 2xx 响应体尽力抽一段可读错误信息（openai 兼容端点多为 {error:{message}} / ollama 为 {error}） */
async function readEndpointError(res: Response): Promise<string> {
  let detail = ''
  try {
    const body = await res.json() as Record<string, unknown>
    const err = body?.error
    if (typeof err === 'string') detail = err
    else if (err && typeof err === 'object' && typeof (err as Record<string, unknown>).message === 'string') {
      detail = (err as Record<string, unknown>).message as string
    }
    if (!detail && typeof body?.message === 'string') detail = body.message as string
  } catch {
    // 响应体非 JSON 时忽略，只保留状态码
  }
  const clean = String(detail || '').replace(/\s+/g, ' ').trim().slice(0, 300)
  return clean ? `：${clean}` : ''
}

/**
 * 按给定配置发起一次向量化请求（网络与解析失败直接抛错，不吞）。
 * embedText（保存/召回主链路）负责捕获降级；连通性测试端点负责把错误回显给 UI。
 */
async function requestEmbedding(cfg: EmbeddingConfig, input: string): Promise<{ model: string, vec: number[] }> {
  if (cfg.provider === 'ollama') {
    const res = await fetch(`${cfg.url}/api/embeddings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: cfg.model, prompt: input }),
      signal: AbortSignal.timeout(EMBED_TIMEOUT_MS)
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}${await readEndpointError(res)}`)
    const data = await res.json() as { embedding?: number[] }
    if (!Array.isArray(data.embedding) || data.embedding.length === 0) throw new Error('端点返回了空向量')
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
  if (!res.ok) {
    const status = res.status
    // 401 单独标注并区分「没配 key」与「key 无效」：硅基流动等网关对无 key 请求
    // 也回 Token is invalid，单看端点报错分不出来，用本地配置状态讲清下一步该做什么
    const hint = status === 401
      ? (cfg.apiKey?.trim() ? '（API Key 无效或已过期）' : '（未配置 API Key）')
      : ''
    throw new Error(`HTTP ${status}${hint}${await readEndpointError(res)}`)
  }
  const data = await res.json() as { data?: Array<{ embedding?: number[] }> }
  const vec = data.data?.[0]?.embedding
  if (!Array.isArray(vec) || vec.length === 0) throw new Error('端点返回了空向量')
  return { model: cfg.model, vec }
}

/** 单文本向量化；provider=off / 失败 / 无有效内容时返回 null（调用方词面兜底） */
export async function embedText(text: string): Promise<{ model: string, vec: number[] } | null> {
  const cfg = readConfig()
  if (cfg.provider === 'off') return null
  const input = (text || '').slice(0, MAX_EMBED_CHARS)
  if (!input.trim()) return null
  try {
    return await requestEmbedding(cfg, input)
  } catch (err) {
    logger.warn(`[Embedding] embedText failed (${cfg.provider} ${cfg.model} @ ${cfg.url}):`, err instanceof Error ? err.message : String(err))
    return null
  }
}

/**
 * 连通性自检（供 POST /api/settings/embedding/test 使用）：
 * 允许传入「表单当前值」构造的配置（未保存也可先测再存），失败抛错带原因。
 */
export async function testEmbeddingConnection(
  cfg: EmbeddingConfig,
  text = '记忆召回连通性测试'
): Promise<{ model: string, dim: number, latencyMs: number }> {
  if (cfg.provider === 'off') throw new Error('provider 为 off，请先选择 ollama 或 openai')
  const input = (text || '记忆召回连通性测试').slice(0, MAX_EMBED_CHARS)
  const started = Date.now()
  const { model, vec } = await requestEmbedding(cfg, input)
  return { model, dim: vec.length, latencyMs: Date.now() - started }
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
