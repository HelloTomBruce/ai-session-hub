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
