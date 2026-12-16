import { canonicalMemoryType } from './harvest-dedup'
import { memoryService } from './memory-service'
import type { KnowledgeItem } from './knowledge-service'
import type { MemoryGraphItem } from './memory-types'

/**
 * 知识金库 → 记忆图谱统一（TASK-010）。
 *
 * 写入侧早已统一（capture_manual / 评估提炼都走 saveMemoryWithDedup 进 SQLite 记忆图谱），
 * knowledge_vault SQLite 表是只读冻结的遗留库（无任何写入方）。本模块提供：
 *   1. listVaultItems / getVaultItem / deleteVaultItem —— 遗留消费方（knowledge 页、
 *      MCP 工具、insights）的 drop-in 门面，数据源切到记忆图谱按金库四类型过滤，
 *      页面 / MCP / insights 零感知切换（返回 KnowledgeItem 同形状）
 *   2. knowledgeRowToMemory / memoryToKnowledgeItem —— 迁移脚本与形状映射；
 *      结构化字段（背景/决策/后果）以稳定小节标记（### 背景/### 决策/### 后果）
 *      组合进正文并可无损拆回，rawMarkdown 原样保留
 * 遗留 knowledge_vault 表在迁移完成后作为冻结归档保留（export 兼容）。
 */

export const VAULT_MEMORY_TYPES = ['ADR', 'Gotcha', 'Pattern', 'Milestone']

/** knowledge_vault 表行形状（迁移脚本只读使用） */
export interface VaultRow {
  id: string
  session_id?: string | null
  platform?: string | null
  type?: string | null
  title?: string | null
  context?: string | null
  decision?: string | null
  consequence?: string | null
  tags?: string | null
  score?: number | null
  grade?: string | null
  source_cwd?: string | null
  raw_markdown?: string | null
  created_at?: number | null
  updated_at?: number | null
}

const SECTION_BG = '### 背景'
const SECTION_DECISION = '### 决策'
const SECTION_CONS = '### 后果'
const SECTION_RAW = '### 原始记录'

/** 结构化字段组合为带稳定小节标记的正文（可被 splitKnowledgeContent 无损拆回） */
export function composeKnowledgeContent(
  context?: string | null,
  decision?: string | null,
  consequence?: string | null,
  rawMarkdown?: string | null
): string {
  let out = `${SECTION_BG}\n${context || '（未记录）'}\n\n${SECTION_DECISION}\n${decision || '（未记录）'}\n\n${SECTION_CONS}\n${consequence || '（未记录）'}`
  if (rawMarkdown?.trim()) out += `\n\n${SECTION_RAW}\n${rawMarkdown}`
  return out
}

/** 按稳定小节标记拆回结构化字段；未知小节内容归入 rawMarkdown */
export function splitKnowledgeContent(content: string): {
  context: string
  decision: string
  consequence: string
  rawMarkdown: string
} {
  const sections: Record<string, string[]> = {}
  const raw: string[] = []
  let currentKey = ''
  let inRaw = false
  for (const line of (content || '').split('\n')) {
    const h = line.trim()
    if (h === SECTION_BG) {
      currentKey = '背景'
      continue
    }
    if (h === SECTION_DECISION) {
      currentKey = '决策'
      continue
    }
    if (h === SECTION_CONS) {
      currentKey = '后果'
      continue
    }
    if (h === SECTION_RAW) {
      inRaw = true
      currentKey = ''
      continue
    }
    if (inRaw) {
      raw.push(line)
    } else if (currentKey) {
      const arr = sections[currentKey] ||= []
      arr.push(line)
    } else {
      raw.push(line)
    }
  }
  const join = (k: string) => (sections[k] || []).join('\n').trim()
  return {
    context: join('背景'),
    decision: join('决策'),
    consequence: join('后果'),
    rawMarkdown: raw.join('\n').trim()
  }
}

/** 遗留金库行 → 记忆节点（迁移脚本用；confidence 交由 saveMemory 密度推导，基于遗留 score 显式分） */
export function knowledgeRowToMemory(row: VaultRow): Partial<MemoryGraphItem> & { title: string, content: string } {
  let tags: string[] = []
  if (row.tags) {
    try {
      tags = JSON.parse(row.tags) as string[]
    } catch {
      tags = []
    }
  }
  return {
    id: `vault-${row.id}`,
    title: row.title || '未命名知识条目',
    type: canonicalMemoryType(row.type || 'adr'),
    summary: (row.decision || row.title || '').slice(0, 120),
    content: composeKnowledgeContent(row.context, row.decision, row.consequence, row.raw_markdown),
    tags,
    // 遗留评估分作为显式置信度传入：saveMemory 侧密度顶棚会自动约束薄内容
    confidence: row.score ?? undefined,
    sourceMeta: {
      platform: row.platform || undefined,
      sessionId: row.session_id || undefined,
      score: row.score ?? undefined,
      grade: row.grade || undefined,
      extra: { vaultId: row.id, vaultOrigin: 'knowledge-vault' }
    },
    status: 'confirmed',
    createdAt: row.created_at || undefined,
    updatedAt: row.updated_at || undefined
  }
}

/** 记忆节点 → KnowledgeItem 同形状（遗留消费方 drop-in） */
export function memoryToKnowledgeItem(m: MemoryGraphItem): KnowledgeItem {
  const s = splitKnowledgeContent(m.content || '')
  return {
    id: m.id,
    sessionId: m.sourceMeta?.sessionId,
    platform: (m.sourceMeta?.platform || 'unknown') as KnowledgeItem['platform'],
    type: ((m.type || 'adr').toLowerCase()) as KnowledgeItem['type'],
    title: m.title,
    context: s.context,
    decision: s.decision,
    consequences: s.consequence,
    consequence: s.consequence,
    tags: m.tags || [],
    score: m.sourceMeta?.score ?? m.confidence,
    grade: (m.sourceMeta?.grade || '') as KnowledgeItem['grade'],
    sourceCwd: '',
    rawMarkdown: m.content || '',
    createdAt: m.createdAt,
    updatedAt: m.updatedAt
  }
}

export interface VaultListOptions {
  type?: string
  tag?: string
  platform?: string
  search?: string
  limit?: number
  offset?: number
}

/** 金库门面：数据源 = 记忆图谱按金库四类型过滤（替代 knowledgeService.listItems 的只读遗留库） */
export async function listVaultItems(options: VaultListOptions = {}): Promise<{ items: KnowledgeItem[], total: number }> {
  const { items } = await memoryService.listMemories({
    type: options.type && options.type !== 'all' ? canonicalMemoryType(options.type) : undefined,
    search: options.search || undefined,
    // 取全量候选后再按金库类型/分页过滤：固定 500 会让 total 与导出/洞察在超过 500 条后静默失真
    limit: Number.MAX_SAFE_INTEGER
  })
  const vaultTypes = new Set(VAULT_MEMORY_TYPES)
  let list = items.filter(m => vaultTypes.has(m.type || ''))
  if (options.tag) list = list.filter(m => m.tags.includes(options.tag!))
  if (options.platform && options.platform !== 'all') {
    list = list.filter(m => (m.sourceMeta?.platform || '') === options.platform)
  }
  const total = list.length
  const offset = options.offset || 0
  const page = list
    .slice(offset, offset + (options.limit || 50))
    .map(memoryToKnowledgeItem)
  return { items: page, total }
}

export async function getVaultItem(id: string): Promise<KnowledgeItem | null> {
  const m = await memoryService.getMemory(id)
  if (!m) return null
  const vaultTypes = new Set(VAULT_MEMORY_TYPES)
  if (!vaultTypes.has(m.type || '')) return null
  return memoryToKnowledgeItem(m)
}

export async function deleteVaultItem(id: string): Promise<boolean> {
  const m = await memoryService.getMemory(id, { trackUse: false })
  if (!m) return false
  // 知识库接口只允许删除金库四类型，不能用记忆 id 误删 BestPractice/Workflow 等普通记忆
  if (!VAULT_MEMORY_TYPES.includes(m.type || '')) return false
  return memoryService.deleteMemory(id)
}

/** 金库条目导出 Markdown（替代 knowledgeService.exportMarkdown 的门面版） */
export function vaultItemsToMarkdown(items: KnowledgeItem[]): string {
  const header = `# 知识金库导出\n\n> 导出时间: ${new Date().toISOString()} | 条目: ${items.length}\n`
  const body = items.map((item) => {
    const tags = item.tags.length ? `\n**标签**: ${item.tags.join(', ')}` : ''
    return `## [${item.type}] ${item.title}\n\n- **平台**: ${item.platform}${tags}\n- **评分**: ${item.score} (${item.grade})\n\n${item.rawMarkdown || `### 背景\n${item.context}\n\n### 决策\n${item.decision}\n\n### 后果\n${item.consequences}`}\n`
  }).join('\n---\n\n')
  return `${header}\n${body}`
}
