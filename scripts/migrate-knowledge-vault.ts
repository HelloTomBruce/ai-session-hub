/**
 * 知识金库遗留数据迁移（TASK-010）：knowledge_vault SQLite 表 → 记忆图谱（SQLite memories 表）。
 *
 * 用法：
 *   node --import tsx scripts/migrate-knowledge-vault.ts             # dry-run：映射报告（不写库、不调写接口）
 *   APPLY=1 node --import tsx scripts/migrate-knowledge-vault.ts     # 应用：经 HTTP 按 id 直写（PUT /api/memory/:id）
 *
 * - 前置：APPLY 模式需 session-hub 服务已启动；dry-run 离线可跑
 * - 读取：拷贝 hubFile('session-hub.db') 到临时目录后只读打开（WAL shm 需写权限）
 * - 幂等：以 sourceMeta.extra.vaultId 判重，重复执行自动跳过已迁移条目
 * - 写回必须走按 id 直写（PUT），不能走 POST /api/memory 的去重管线：同一会话的多条 ADR
 *   会被「同源会话去重」折叠覆盖成 1 条（历史金库 5 条分属 2 个会话，3+2 条会被坍缩成 2 条）
 * - 迁移后遗留表保持只读冻结（归档），不再删除
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { knowledgeRowToMemory } from '../server/utils/knowledge-migration'
import { hubFile } from '../server/utils/db'

const BASE = (process.env.SESSION_HUB_URL || 'http://127.0.0.1:3877').replace(/\/$/, '')
const APPLY = process.env.APPLY === '1'

interface VaultRow {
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
  raw_markdown?: string | null
  created_at?: number | null
  updated_at?: number | null
}

async function fetchExistingVaultIds(): Promise<Set<string>> {
  const ids = new Set<string>()
  for (let offset = 0; ; offset += 100) {
    const res = await fetch(`${BASE}/api/memory?limit=100&offset=${offset}`)
    if (!res.ok) throw new Error(`HTTP ${res.status} 读取记忆失败`)
    const data = await res.json() as { items: Array<{ sourceMeta?: { extra?: { vaultId?: string } } | null }> }
    for (const item of data.items) {
      const vid = item.sourceMeta?.extra?.vaultId
      if (vid) ids.add(vid)
    }
    if (data.items.length < 100) break
  }
  return ids
}

// 1. 拷贝后只读读取遗留金库（规避沙箱与 WAL 写权限）
const srcDb = hubFile('session-hub.db')
if (!fs.existsSync(srcDb)) {
  console.error('[migrate] 未找到 session-hub.db（数据目录为空或 HUB_HOME 指向别处）')
  process.exit(1)
}
const copy = path.join(os.tmpdir(), `kv-migrate-${Date.now()}.db`)
fs.copyFileSync(srcDb, copy)
const require = createRequire(path.join(process.cwd(), 'package.json'))
const Database = require('better-sqlite3')

const db = new Database(copy, { readonly: true })
let rows: VaultRow[] = []
const localExisting = new Set<string>()
try {
  rows = db.prepare('SELECT * FROM knowledge_vault ORDER BY updated_at DESC').all() as unknown as VaultRow[]
  try {
    const memRows = db.prepare('SELECT source_meta_json FROM memories').all() as Array<{ source_meta_json: string | null }>
    for (const m of memRows) {
      try {
        const meta = JSON.parse(m.source_meta_json || '{}') as { extra?: { vaultId?: string } }
        if (meta.extra?.vaultId) localExisting.add(meta.extra.vaultId)
      } catch {
        // 损坏 JSON 忽略
      }
    }
  } catch {
    // memories 表尚不存在（旧库未迁移 v13）：dry-run 按无已迁移处理
  }
} catch (err) {
  console.error('[migrate] knowledge_vault 表不存在或为空:', String(err).slice(0, 100))
  process.exit(0)
} finally {
  db.close()
  fs.rmSync(copy, { force: true })
}

// 2. 判重：APPLY 走服务端实时数据（避免副本落后 WAL）；dry-run 用副本内 memories 离线判重
const existing = APPLY ? await fetchExistingVaultIds() : localExisting
const pending = rows.filter(r => !existing.has(r.id))
const byType: Record<string, number> = {}
for (const r of pending) {
  const t = (r.type || 'adr').toUpperCase()
  byType[t] = (byType[t] || 0) + 1
}
console.log(`[migrate] 遗留金库 ${rows.length} 条 | 已迁移 ${rows.length - pending.length} 条 | 待迁移 ${pending.length} 条 (${JSON.stringify(byType)})`)

if (pending.length === 0) {
  console.log('[migrate] 无待迁移条目 ✓')
  process.exit(0)
}

if (!APPLY) {
  console.log('\n[migrate] dry-run 待迁移映射预览：')
  for (const row of pending) {
    const mapped = knowledgeRowToMemory(row)
    console.log(`  [${(row.type || 'adr').toUpperCase()}] ${row.title?.slice(0, 40)} → ${mapped.id}`)
  }
  console.log('\n[migrate] dry-run 未写库（未发送任何写请求）。确认后执行: APPLY=1 node --import tsx scripts/migrate-knowledge-vault.ts')
  process.exit(0)
}

// 3. 写入记忆图谱（按 id 直写 PUT /api/memory/:id，绕过 dedup；显式 id = vault-<原id>）
let ok = 0
const errors: string[] = []
for (const row of pending) {
  const mapped = knowledgeRowToMemory(row)
  const memoryId = mapped.id || `vault-${row.id}`
  try {
    const res = await fetch(`${BASE}/api/memory/${encodeURIComponent(memoryId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mapped)
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json() as { item?: { id?: string } }
    ok++
    console.log(`  ✔ [${(row.type || 'adr').toUpperCase()}] ${row.title?.slice(0, 40)} → ${data.item?.id || memoryId}`)
  } catch (err) {
    errors.push(`${row.id}: ${String(err).slice(0, 80)}`)
  }
}

console.log(`\n[migrate] 完成: ${ok}/${pending.length} 条入库${errors.length ? `，失败 ${errors.length} 条:\n  ${errors.join('\n  ')}` : ''}`)
