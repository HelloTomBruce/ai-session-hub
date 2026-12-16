/**
 * 沉淀去重纯函数（无副作用，便于单测）
 */

/** 标题规范化：小写、折叠空白 */
export function normalizeTitleForDedup(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ')
}

/**
 * 记忆类型规范化：type 参与去重键（类型+标题）与图谱着色，大小写变体
 * （如 milestone / Milestone）会导致去重漏判与图例分裂，写入时统一归一。
 * 命中已知类型（大小写不敏感）→ 返回规范拼写；未命中 → 保留原值（自定义类型允许）。
 */
export const CANONICAL_MEMORY_TYPES = [
  'ADR',
  'Gotcha',
  'BestPractice',
  'Pattern',
  'Workflow',
  'Milestone',
  'Research',
  'Config',
  'Security',
  'Performance',
  'ApiSpec'
] as const

export function canonicalMemoryType(type: string): string {
  const trimmed = type.trim()
  if (!trimmed) return trimmed
  const lower = trimmed.toLowerCase()
  const hit = CANONICAL_MEMORY_TYPES.find(t => t.toLowerCase() === lower)
  return hit || trimmed
}

/**
 * 行级 Jaccard 相似度：忽略空行与 markdown 标题标记行，
 * 用于判断同名记忆是"实质一致"还是"内容演进"。
 *
 * 行集合任一不足以判定时（短内容常见：行 ≤8 字符全部被过滤），
 * 回退到空白归一化后的 3-gram 字符 shingle Jaccard——否则短资产
 * 相似度恒为 0，同标题重复保存会走 superseded 无限膨胀演进链。
 */
export function contentSimilarity(a: string, b: string): number {
  const jaccard = <T>(sa: Set<T>, sb: Set<T>): number => {
    if (sa.size === 0 || sb.size === 0) return 0
    let inter = 0
    for (const x of sa) {
      if (sb.has(x)) inter++
    }
    return inter / new Set([...sa, ...sb]).size
  }

  const linesOf = (text: string) => new Set(
    text.split('\n').map(l => l.trim()).filter(l => l.length > 8 && !/^#+\s/.test(l))
  )
  const la = linesOf(a)
  const lb = linesOf(b)
  if (la.size >= 2 && lb.size >= 2) return jaccard(la, lb)

  return jaccard(shinglesOf(a), shinglesOf(b))
}

/** 空白归一化后的字符 3-gram 集合（短文本相似度回退判定用） */
function shinglesOf(text: string): Set<string> {
  const normalized = text.replace(/\s+/g, ' ').trim()
  const set = new Set<string>()
  if (!normalized) return set
  if (normalized.length <= 3) {
    set.add(normalized)
    return set
  }
  for (let i = 0; i + 3 <= normalized.length; i++) {
    set.add(normalized.slice(i, i + 3))
  }
  return set
}

export interface SimilarityInput {
  title: string
  summary: string
  content: string
}

export interface ConfidenceInput {
  content: string
  /** 关联实体数（projects + techConcepts + problems，按有效字段计数） */
  entityCount: number
  /** 代码片段数（硬证据） */
  snippetCount: number
  /** 是否带会话溯源（sourceMeta.sessionId，硬证据） */
  hasSessionProvenance: boolean
  /** 调用方显式给出的置信度（LLM 判断/历史值）；始终受密度顶棚约束 */
  explicitConfidence?: number
}

/**
 * 记忆置信度推导（TASK-005）：用内容密度与证据信号替代「人人 90」的默认分。
 *
 * 规则（审计结论：177/196 条 ≥90 且与质量脱节，根因是无条件默认 90 + LLM 分无区分度）：
 * - 基础分按正文有效行数分档；空壳（<100 字符或无有效行）基础 55 且**封顶 60**
 * - 90+ 必须有硬证据：代码片段 或 会话溯源（sourceMeta.sessionId）；否则顶棚 88
 * - 调用方显式给出的置信度同样受顶棚约束（min 显式值, 顶棚），证据降分（如 45）不被顶棚抬高
 */
export function deriveConfidence(input: ConfidenceInput): number {
  const content = (input.content || '').trim()
  const lines = content.split('\n').map(l => l.trim()).filter(l => l.length > 8 && !/^#+\s/.test(l))

  const thin = content.length < 100 || lines.length === 0
  const hardEvidence = input.snippetCount >= 1 || input.hasSessionProvenance

  let base: number
  if (thin) base = 55
  else if (lines.length < 3) base = 62
  else if (lines.length < 8) base = 72
  else if (lines.length < 20) base = 78
  else base = 82

  const entityBonus = Math.min(3 * input.entityCount, 9)
  const snippetBonus = Math.min(5 * input.snippetCount, 10)
  const provenanceBonus = input.hasSessionProvenance ? 4 : 0
  // 无硬证据时顶棚 88：90+ 是「可复用」的强信号，必须由证据挣得
  const ceiling = thin ? 60 : hardEvidence ? 95 : 88

  const derived = Math.min(base + entityBonus + snippetBonus + provenanceBonus, ceiling)
  const final = input.explicitConfidence != null
    ? Math.min(input.explicitConfidence, ceiling)
    : Math.max(derived, 40)
  return Math.max(40, Math.round(final))
}

/**
 * 记忆级语义相似度（词面近似）：取 summary 与 content 各自行级/3-gram Jaccard 的最大值。
 *
 * 用于「同主题不同标题」的换标题重复兜底——标题措辞可以千变万化，
 * 但重复记忆的 summary/content 一定高度重合。标题不单独计分：
 * 短泛化标题（如「踩坑记录」）碰撞率高，会误伤真实不同的记忆。
 *
 * 已知盲区（词面法的固有边界）：跨语言改写的重复（中英文各一份）无法命中，
 * 需要 embedding 级语义检索才能覆盖。
 */
export function memorySimilarity(a: SimilarityInput, b: SimilarityInput): number {
  const contentSim = contentSimilarity(a.content, b.content)
  const summaryA = a.summary || a.title
  const summaryB = b.summary || b.title
  const summarySim = contentSimilarity(summaryA, summaryB)
  return Math.max(contentSim, summarySim)
}
