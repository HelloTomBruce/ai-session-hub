import { logger } from './logger'

/**
 * 召回排序纯函数（TASK-009 召回重构，无副作用便于单测）。
 *
 * 多信号融合：cosine（语义向量，可选）+ lexical（词面覆盖）+ engagement（使用与反馈）
 * + freshness（时效半衰）+ confidence（校准后置信度）+ techBoost（调用方按需注入）。
 * 权重可经 HUB_RECALL_WEIGHTS（JSON）覆盖，默认值由评测基准调出。
 */

const querySegmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })

/** 召回查询/文本分词：空白切块原样保留 + Intl.Segmenter 细分中文词（≥2 字符） */
export function tokenizeRecallQuery(query: string): string[] {
  const tokens = new Set<string>()
  for (const chunk of query.toLowerCase().split(/\s+/)) {
    if (!chunk) continue
    // 原始分块原样保留：词典未收录的连写词（如「挂起进程」被切成 挂|起|进程）仍可整串命中
    if (chunk.length >= 2) tokens.add(chunk)
    for (const seg of querySegmenter.segment(chunk)) {
      const word = seg.segment.trim().toLowerCase()
      if (word.length >= 2) tokens.add(word)
    }
  }
  // 单字查询（如"锁"）分词后为空，回退原始整串，保留旧语义
  return tokens.size > 0 ? Array.from(tokens) : [query.trim().toLowerCase()].filter(Boolean)
}

export interface RecallWeights {
  cosine: number
  lexical: number
  engagement: number
  freshness: number
  confidence: number
}

export const DEFAULT_RECALL_WEIGHTS: RecallWeights = {
  cosine: 0.45,
  lexical: 0.25,
  engagement: 0.1,
  freshness: 0.1,
  confidence: 0.1
}

/** HUB_RECALL_WEIGHTS 解析：JSON 对象、未知键忽略、缺失键回退默认 */
export function parseRecallWeights(raw?: string): RecallWeights {
  if (!raw?.trim()) return { ...DEFAULT_RECALL_WEIGHTS }
  try {
    const parsed = JSON.parse(raw) as Partial<RecallWeights>
    const merged = { ...DEFAULT_RECALL_WEIGHTS }
    for (const key of Object.keys(DEFAULT_RECALL_WEIGHTS) as Array<keyof RecallWeights>) {
      const v = parsed[key]
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) merged[key] = v
    }
    return merged
  } catch {
    logger.warn('[RecallRank] HUB_RECALL_WEIGHTS 不是合法 JSON，回退默认权重')
    return { ...DEFAULT_RECALL_WEIGHTS }
  }
}

export interface RecallRankInput {
  id: string
  title: string
  summary: string
  content: string
  confidence: number
  updatedAt: number
  /** 语义向量（memory_embeddings 表读出）；缺省时 cosine 信号按 0 计 */
  vec?: number[] | null
  /** recall-stats 使用与反馈统计 */
  stats?: { recall_count?: number, use_count?: number, useful?: number, not_useful?: number } | null
  /** 技术栈匹配加成（调用方按 params.tech 计算，0..1） */
  techBoost?: number
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v))
}

function tokenizeInto(text: string, into: Set<string>): void {
  for (const token of tokenizeRecallQuery(text)) into.add(token)
}

/**
 * 词面覆盖分：查询 token 被候选（title/summary/content）token 集合覆盖的比例，
 * title 直接命中再 +0.25 加成（标题是最强意图信号）。查询导向的覆盖率避免长文淹没短查询。
 */
export function lexicalScore(queryTokens: Set<string>, candidate: { title: string, summary: string, content: string }): number {
  if (queryTokens.size === 0) return 0
  const candTokens = new Set<string>()
  tokenizeInto(candidate.title, candTokens)
  tokenizeInto(candidate.summary, candTokens)
  tokenizeInto(candidate.content, candTokens)
  let covered = 0
  for (const t of queryTokens) {
    if (candTokens.has(t)) covered++
  }
  let score = covered / queryTokens.size
  const titleTokens = new Set<string>()
  tokenizeInto(candidate.title, titleTokens)
  for (const t of queryTokens) {
    if (titleTokens.has(t)) {
      score += 0.25
      break
    }
  }
  return clamp01(score)
}

/** 多信号融合排序：返回按总分降序的候选序列（泛型透传调用方原始字段，如 MemoryGraphItem） */
export function rankRecallCandidates<T extends RecallRankInput>(
  queryTokens: string[],
  queryVec: number[] | null,
  candidates: Array<T & RecallRankInput>,
  weights: RecallWeights,
  now: number
): Array<T & RecallRankInput & { score: number }> {
  const queryTokenSet = new Set(queryTokens)
  const useCosine = Array.isArray(queryVec) && queryVec.length > 0
  const techWeight = 0.15

  const scored = candidates.map((c) => {
    const cos = useCosine && Array.isArray(c.vec) && c.vec.length > 0
      ? cosineSimilarity(queryVec!, c.vec)
      : 0
    const lex = lexicalScore(queryTokenSet, c)
    const conf = clamp01(c.confidence / 100)
    const ageDays = Math.max(0, (now - c.updatedAt) / 86_400_000)
    const freshness = Math.exp(-ageDays / 90) // 90 天半衰期
    const s = c.stats
    const feedback = s ? (s.useful || 0) - (s.not_useful || 0) : 0
    const engagement = s
      ? clamp01(Math.min(1, (s.recall_count || 0) * 0.05 + (s.use_count || 0) * 0.15 + Math.max(0, feedback) * 0.25))
      : 0
    const tech = clamp01(c.techBoost || 0)

    // 权重归一：cosine 缺席（provider=off / 无向量）时其余信号按剩余权重放大，
    // 避免「语义关闭后所有分数等比缩水」造成的相对排序失真
    const totalW = (useCosine ? weights.cosine : 0) + weights.lexical + weights.engagement
      + weights.freshness + weights.confidence + (c.techBoost ? techWeight : 0)
    const score = totalW > 0
      ? ((useCosine ? weights.cosine * cos : 0)
        + weights.lexical * lex
        + weights.engagement * engagement
        + weights.freshness * freshness
        + weights.confidence * conf
        + (c.techBoost ? techWeight * tech : 0)) / totalW
      : 0
    return { ...c, score }
  })

  scored.sort((a, b) => b.score - a.score)
  return scored
}

/** 余弦相似度（零向量返回 0） */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (const [i, av] of a.entries()) {
    const bv = b[i]
    if (bv === undefined) break
    dot += av * bv
    normA += av * av
    normB += bv * bv
  }
  if (normA === 0 || normB === 0) return 0
  return dot / (Math.sqrt(normA) * Math.sqrt(normB))
}
