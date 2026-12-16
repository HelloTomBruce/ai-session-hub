/**
 * 存量记忆溯源回填（TASK-006，Phase 0）：
 * 对无 sourceMeta.sessionId 的记忆，用标题关键词反查会话 FTS（/api/search），
 * 输出候选会话报告供人审；确认后可用 PAIRS 显式映射文件回写。
 *
 * 用法：
 *   1) node --import tsx scripts/backfill-source-meta.ts              # dry-run：候选报告
 *   2) 人工审阅报告，编写 pairs.json（格式见下方示例）
 *   3) PAIRS=pairs.json node --import tsx scripts/backfill-source-meta.ts  # 按映射回写
 *
 * pairs.json 格式：
 *   [{ "memoryId": "mem_xxx", "sessionId": "sess_yyy", "platform": "zcode" }, ...]
 *
 * 设计边界：
 * - 只读检索 + 显式映射回写，绝不自动回填——错源比缺失更糟（记忆是证据资产）
 * - 走运行中服务的 HTTP API（SESSION_HUB_URL 可覆盖），不直连数据文件
 * - 回写走 PUT /api/memory/:id 按 id 直写（绕过 dedup）：id/createdAt/实体边/内容不变，仅补 sourceMeta 溯源
 * - 已有 sessionId 的记忆自动跳过（幂等，可重复执行）
 */
import fs from 'node:fs'
import { tokenizeRecallQuery } from '../server/utils/recall-ranking'

const BASE = (process.env.SESSION_HUB_URL || 'http://127.0.0.1:3877').replace(/\/$/, '')
const PAIRS_FILE = process.env.PAIRS

interface MemoryItem {
  id: string
  title: string
  type: string
  status: string
  confidence: number
  tags: string[]
  content: string
  sourceMeta: { sessionId?: string, platform?: string, extra?: Record<string, unknown> } | null
  createdAt: number
  updatedAt: number
}

async function fetchAllMemories(): Promise<MemoryItem[]> {
  const out: MemoryItem[] = []
  for (let offset = 0; ; offset += 100) {
    const res = await fetch(`${BASE}/api/memory?limit=100&offset=${offset}`)
    if (!res.ok) throw new Error(`HTTP ${res.status} 读取记忆失败`)
    const data = await res.json() as { items: MemoryItem[] }
    out.push(...data.items)
    if (data.items.length < 100) break
  }
  return out
}

/** /api/search 返回 { success, data: { groupedSessions: [...] } }（分组字段为 snake_case） */
interface SearchGroup {
  session_id?: string
  platform?: string
  title?: string
  matchedCount?: number
}

interface SearchResponse {
  success: boolean
  data?: {
    groupedSessions?: SearchGroup[]
  }
}

async function searchSessions(query: string): Promise<SearchGroup[]> {
  const res = await fetch(`${BASE}/api/search?q=${encodeURIComponent(query)}&groupBy=session&limit=5`)
  if (!res.ok) return []
  const payload = await res.json() as SearchResponse
  return payload.data?.groupedSessions || []
}

// ---- 模式一：dry-run 候选报告 ----
const items = (await fetchAllMemories()).filter(i => !i.sourceMeta?.sessionId)
console.log(`[backfill] 无溯源记忆: ${items.length} 条`)

if (!PAIRS_FILE) {
  for (const item of items) {
    const query = tokenizeRecallQuery(item.title).slice(0, 6).join(' ')
    if (!query) continue
    const groups = await searchSessions(query)
    console.log(`\n◆ ${item.id}  [${item.type}/${item.status}] ${item.title.slice(0, 50)}`)
    if (groups.length === 0) {
      console.log('   （无候选会话——可能为手工记录或来源已删除）')
      continue
    }
    for (const [i, g] of groups.slice(0, 3).entries()) {
      console.log(`   ${i + 1}. [${g.platform}] ${g.title?.slice(0, 46)}  (${String(g.session_id || '').slice(0, 14)}…, 命中 ${g.matchedCount ?? '?'} 次)`)
    }
  }
  console.log('\n[backfill] dry-run 完成。人工审阅后编写 pairs.json，再以 PAIRS=pairs.json 执行回写。')
  process.exit(0)
}

// ---- 模式二：按显式映射回写 ----
interface Pair { memoryId: string, sessionId: string, platform: string }
const pairs = JSON.parse(fs.readFileSync(PAIRS_FILE, 'utf-8')) as unknown
if (!Array.isArray(pairs)) {
  console.error('[backfill] pairs.json 必须是 [{ memoryId, sessionId, platform }] 数组')
  process.exit(1)
}
const validPairs = pairs.filter((p): p is Pair => !!p && typeof p === 'object'
  && typeof (p as Pair).memoryId === 'string'
  && typeof (p as Pair).sessionId === 'string'
  && typeof (p as Pair).platform === 'string')
const itemsById = new Map((await fetchAllMemories()).map(i => [i.id, i]))

let ok = 0
const errors: string[] = []
for (const pair of validPairs) {
  const item = itemsById.get(pair.memoryId)
  if (!item) {
    errors.push(`${pair.memoryId}: 记忆不存在`)
    continue
  }
  if (item.sourceMeta?.sessionId) {
    console.log(`跳过 ${pair.memoryId}（已有溯源）`)
    continue
  }

  // 按 id 直写（PUT）绕过 dedup：仅补溯源，不被同会话/同标题去重改写到别的记忆
  const res = await fetch(`${BASE}/api/memory/${encodeURIComponent(item.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...item,
      sourceMeta: {
        ...(item.sourceMeta || {}),
        sessionId: pair.sessionId,
        platform: pair.platform
      }
    })
  })
  if (!res.ok) {
    errors.push(`${pair.memoryId}: HTTP ${res.status}`)
    continue
  }
  ok++
  console.log(`✓ ${pair.memoryId} ← [${pair.platform}] ${pair.sessionId.slice(0, 16)}…`)
}
console.log(`\n[backfill] 回写完成: ${ok}/${validPairs.length}${errors.length ? `，异常:\n  ${errors.join('\n  ')}` : ''}`)
