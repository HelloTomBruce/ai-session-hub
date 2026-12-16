/**
 * 存量记忆置信度校准（TASK-005）：
 * 按 harvest-dedup.deriveConfidence 的新规则重算全部存量记忆的 confidence。
 *
 * 用法：
 *   node --import tsx scripts/recalibrate-confidence.ts            # dry-run：只输出报告
 *   APPLY=1 node --import tsx scripts/recalibrate-confidence.ts    # 应用：按 id 直写回 confidence
 *
 * - 读写走运行中 session-hub 服务的 HTTP API（SESSION_HUB_URL 可覆盖，默认
 *   http://127.0.0.1:3877），运行前需确保服务已启动（pnpm dev / pnpm start）。
 * - 回写走 PUT /api/memory/:id（按 id 直写，绕过 dedup——避免同源会话多条记忆被覆盖），
 *   仅 confidence 变化，id/createdAt/实体等保持不变。
 * - 规则：把既有 confidence 作为 explicitConfidence 传入 deriveConfidence，因此
 *   「只降不升」——证据降分（如证据校验失败 45）不会被重算抬回高分；需要升分时
 *   应结合证据人工确认或调整显式分。该语义与 deriveConfidence 的顶棚规则一致。
 * - 推导逻辑与写入路径共用 server/utils/harvest-dedup.deriveConfidence，单一事实源。
 */
import { deriveConfidence } from '../server/utils/harvest-dedup'

const BASE = (process.env.SESSION_HUB_URL || 'http://127.0.0.1:3877').replace(/\/$/, '')
const APPLY = process.env.APPLY === '1'

interface MemoryItem {
  id: string
  title: string
  type: string
  content: string
  confidence: number
  status: string
  projects: Array<{ name?: string }>
  techConcepts: Array<{ name?: string }>
  problems: Array<{ title?: string }>
  snippets: Array<{ code?: string }>
  sourceMeta: { sessionId?: string } | null
}

async function fetchAll(): Promise<MemoryItem[]> {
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

async function apply(item: MemoryItem, confidence: number): Promise<string> {
  const res = await fetch(`${BASE}/api/memory/${encodeURIComponent(item.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...item, confidence })
  })
  if (!res.ok) throw new Error(`HTTP ${res.status} 回写失败: ${item.id}`)
  const data = await res.json() as { dedup?: string }
  return data.dedup || ''
}

function bucket(c: number): string {
  if (c < 60) return '<60'
  if (c < 70) return '60-69'
  if (c < 80) return '70-79'
  if (c < 90) return '80-89'
  return '>=90'
}

const items = await fetchAll()
if (items.length === 0) {
  console.error('[recalibrate] 库内无记忆（服务未启动或数据目录为空？）')
  process.exit(1)
}

const before: Record<string, number> = {}
const after: Record<string, number> = {}
const changes: Array<{ id: string, title: string, status: string, from: number, to: number }> = []

for (const item of items) {
  const derived = deriveConfidence({
    content: item.content || '',
    entityCount: (item.projects?.filter(p => p.name).length || 0)
      + (item.techConcepts?.filter(t => t.name).length || 0)
      + (item.problems?.filter(pb => pb.title).length || 0),
    snippetCount: item.snippets?.filter(s => s.code).length || 0,
    hasSessionProvenance: !!item.sourceMeta?.sessionId,
    explicitConfidence: typeof item.confidence === 'number' ? item.confidence : undefined
  })
  before[bucket(item.confidence)] = (before[bucket(item.confidence)] || 0) + 1
  after[bucket(derived)] = (after[bucket(derived)] || 0) + 1
  if (derived !== item.confidence) {
    changes.push({ id: item.id, title: item.title, status: item.status, from: item.confidence, to: derived })
  }
}

changes.sort((a, b) => (b.from - b.to) - (a.from - a.to))

console.log(`[recalibrate] 库内记忆: ${items.length} 条 | 模式: ${APPLY ? 'APPLY（回写）' : 'dry-run（只报告）'}`)
console.log('置信度分布  变更前 → 变更后:')
for (const b of ['<60', '60-69', '70-79', '80-89', '>=90']) {
  console.log(`  ${b.padEnd(6)} ${String(before[b] || 0).padStart(4)} → ${String(after[b] || 0).padStart(4)}`)
}
console.log(`\n将变更 ${changes.length} 条（降分 ${changes.filter(c => c.to < c.from).length} / 升分 ${changes.filter(c => c.to > c.from).length}）。变化最大示例:`)
for (const c of changes.slice(0, 10)) {
  console.log(`  ${c.from} → ${c.to}  [${c.status}] ${c.title.slice(0, 42)} (${c.id.slice(0, 22)}…)`)
}

if (!APPLY) {
  console.log('\n[recalibrate] dry-run 完成。确认无误后执行：APPLY=1 node --import tsx scripts/recalibrate-confidence.ts')
  process.exit(0)
}

let ok = 0
const errors: string[] = []
for (const c of changes) {
  const item = items.find(i => i.id === c.id)!
  try {
    const dedup = await apply(item, c.to)
    ok++
    if (dedup !== 'updated') errors.push(`${item.id} 非预期动作 ${dedup}`)
  } catch (err) {
    errors.push(`${item.id}: ${String(err).slice(0, 80)}`)
  }
}
console.log(`\n[recalibrate] 应用完成: ${ok}/${changes.length} 条回写${errors.length ? `，异常 ${errors.length} 条:\n  ${errors.join('\n  ')}` : '，无异常'}`)
