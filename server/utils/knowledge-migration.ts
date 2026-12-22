import { canonicalMemoryType } from './harvest-dedup'
import { memoryService } from './memory-service'
import type { KnowledgeItem } from './knowledge-service'
import type { MemoryGraphItem } from './memory-types'

/**
 * 知识金库 → 记忆图谱统一（TASK-010）。
 *
 * 写入侧早已统一（capture_manual / 评估提炼都走 saveMemoryWithDedup 进 SQLite 记忆图谱）。
 * 本模块是「知识金库」视角的只读门面：数据源 = 记忆图谱按金库四类型
 * （ADR / Gotcha / Pattern / Milestone）过滤，页面 / MCP / insights 零感知
 * （返回 KnowledgeItem 同形状，结构化字段以稳定小节标记
 * （### 背景/### 决策/### 后果）组合进正文并可无损拆回）。
 * 遗留 knowledge_vault 表已在 schema v14 退役（数据迁移完成后 DROP）。
 */

export const VAULT_MEMORY_TYPES = ['ADR', 'Gotcha', 'Pattern', 'Milestone']

const SECTION_BG = '### 背景'
const SECTION_DECISION = '### 决策'
const SECTION_CONS = '### 后果'
const SECTION_RAW = '### 原始记录'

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
