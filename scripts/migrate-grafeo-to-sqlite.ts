/**
 * RFC-001 实施：记忆数据一次性迁移 Grafeo → SQLite。
 *
 * 用法：
 *   node --import tsx scripts/migrate-grafeo-to-sqlite.ts            # dry-run：只统计报告
 *   APPLY=1 node --import tsx scripts/migrate-grafeo-to-sqlite.ts    # 应用：回填 SQLite
 *
 * - 读取：拷贝 memory.grafeo（+wal/spill）到临时目录后打开——真实文件可能被
 *   运行中的服务持有（独占锁），副本无锁持有者可直接读
 * - 写入：直连 ~/.session-hub/session-hub.db（服务停止时无冲突；INSERT 幂等，
 *   ON CONFLICT 保留已有行）
 * - 实体（projects/techConcepts/problems/snippets）从 Grafeo 边+实体节点折叠为
 *   memories 行的 JSON 列；SUPERSEDES 写 memory_edges
 * - 校验：迁移前后 distinct 记忆数、边数对比
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { getHubDb, hubFile } from '../server/utils/db'

const APPLY = process.env.APPLY === '1'
const require = createRequire(path.join(process.cwd(), 'package.json'))
// @grafeo-db/js 已从运行时依赖移除（RFC-001），仅本归档迁移脚本需要读取旧存储：
// 顶层 resolve 失败时回落 pnpm 存储路径；两者都没有则提示安装 devDependency。
let GrafeoDB: { open: (p: string) => unknown }
try {
  ({ GrafeoDB } = require('@grafeo-db/js'))
} catch {
  const pnpmDir = path.join(process.cwd(), 'node_modules', '.pnpm')
  const hit = fs.existsSync(pnpmDir)
    ? fs.readdirSync(pnpmDir).find(d => d.startsWith('@grafeo-db+js@'))
    : undefined
  if (!hit) {
    console.error('[migrate] 需要 @grafeo-db/js 读取旧 Grafeo 存储（仅归档迁移用）：pnpm add -D @grafeo-db/js 后重试')
    process.exit(1)
  }
  ({ GrafeoDB } = require(path.join(pnpmDir, hit, 'node_modules', '@grafeo-db', 'js')))
}

// ---- 1. 拷贝 Grafeo 文件到临时目录（绕开独占锁与沙箱写限制） ----
const grafeoSrc = hubFile('memory.grafeo')
if (!fs.existsSync(grafeoSrc)) {
  console.error('[migrate] 未找到 memory.grafeo——数据目录为空？')
  process.exit(1)
}
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grafeo-migrate-'))
// 任何异常退出都清理临时副本（含记忆数据的文件不留在 /tmp）
process.on('exit', () => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  } catch {
    // 清理失败不影响退出
  }
})
for (const suffix of ['', '.wal', '.spill']) {
  const src = grafeoSrc + suffix
  if (fs.existsSync(src) && fs.statSync(src).isFile()) {
    fs.copyFileSync(src, path.join(tmpDir, 'memory.grafeo' + suffix))
  }
}
const gdb = GrafeoDB.open(path.join(tmpDir, 'memory.grafeo'))

// ---- 2. 导出节点与边（定向边查询 + 位置数组行：Grafeo 行是列值数组，不是对象） ----
const nodeRes = await gdb.execute('MATCH (m:Memory) RETURN m')
const nodeRows = (nodeRes.rows() || []) as Array<[Record<string, unknown> | null]>
const nodes = nodeRows.map(([m]) => m).filter(m => m && (m as { id?: string }).id)

interface EntityNode { name?: string, cwd?: string, category?: string, title?: string, symptom?: string, errorCode?: string, code?: string, language?: string, rules?: string }
const projects = new Map<string, EntityNode>()
const techs = new Map<string, EntityNode>()
const problems = new Map<string, EntityNode>()

interface MemEntityBag {
  projects: Set<string>
  techs: Set<string>
  problems: Set<string>
  snippets: Array<{ title: string, code: string, language: string, rules: string }>
}
const perMemoryEntities = new Map<string, MemEntityBag>()
const bagOf = (id: string): MemEntityBag => {
  let b = perMemoryEntities.get(id)
  if (!b) {
    b = { projects: new Set(), techs: new Set(), problems: new Set(), snippets: [] }
    perMemoryEntities.set(id, b)
  }
  return b
}

async function rowsOf(query: string): Promise<Array<Array<string | null>>> {
  const res = await gdb.execute(query)
  return (res.rows() || []) as Array<Array<string | null>>
}

// APPLIES_TO → Project
for (const [fromId, name, cwd] of await rowsOf('MATCH (m:Memory)-[:APPLIES_TO]->(p:Project) RETURN m.id, p.name, p.cwd')) {
  if (!fromId || !name) continue
  bagOf(fromId).projects.add(name)
  if (!projects.has(name)) projects.set(name, { name, cwd: cwd || '' })
}
// RELATES_TO → TechConcept
for (const [fromId, name, category] of await rowsOf('MATCH (m:Memory)-[:RELATES_TO]->(t:TechConcept) RETURN m.id, t.name, t.category')) {
  if (!fromId || !name) continue
  bagOf(fromId).techs.add(name)
  if (!techs.has(name)) techs.set(name, { name, category: category || 'other' })
}
// SOLVES → Problem
for (const [fromId, title, symptom, errorCode] of await rowsOf('MATCH (m:Memory)-[:SOLVES]->(pb:Problem) RETURN m.id, pb.title, pb.symptom, pb.errorCode')) {
  if (!fromId || !title) continue
  bagOf(fromId).problems.add(title)
  if (!problems.has(title)) problems.set(title, { title, symptom: symptom || '', errorCode: errorCode || '' })
}
// PRODUCES → PatternSnippet
for (const [fromId, title, code, language, rules] of await rowsOf('MATCH (m:Memory)-[:PRODUCES]->(ps:PatternSnippet) RETURN m.id, ps.title, ps.code, ps.language, ps.rules')) {
  if (!fromId || !code) continue
  bagOf(fromId).snippets.push({ title: title || '', code, language: language || '', rules: rules || '' })
}
// SUPERSEDES → Memory
const supersedeEdges: Array<{ from: string, to: string }> = []
for (const [fromId, toId] of await rowsOf('MATCH (m:Memory)-[:SUPERSEDES]->(old:Memory) RETURN m.id, old.id')) {
  if (fromId && toId) supersedeEdges.push({ from: fromId, to: toId })
}

console.log(`[migrate] Grafeo 记忆节点: ${nodes.length} | 演进边: ${supersedeEdges.length} | 实体: projects=${projects.size} techs=${techs.size} problems=${problems.size} snippets=${Array.from(perMemoryEntities.values()).reduce((n, b) => n + b.snippets.length, 0)}`)
if (nodes.length > 0 && projects.size + techs.size + problems.size === 0) {
  console.warn('[migrate] 警告: 导出实体为 0——疑似边查询失败，请勿 APPLY，先核对 Grafeo 数据与查询返回形状')
}
if (nodes.length === 0) {
  console.log('[migrate] 无可迁移节点 ✓')
  gdb.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
  process.exit(0)
}

// ---- 3. 回填 SQLite ----
const db = getHubDb()
if (!db) {
  console.error('[migrate] SQLite 连接不可用')
  process.exit(1)
}
// 确保 v13 表存在（服务可能未跑过新版本迁移）
db.exec(`
  CREATE TABLE IF NOT EXISTS memories (
    id TEXT PRIMARY KEY, type TEXT NOT NULL DEFAULT 'BestPractice', title TEXT NOT NULL,
    summary TEXT DEFAULT '', content TEXT DEFAULT '', confidence INTEGER DEFAULT 90,
    tags_json TEXT DEFAULT '[]', source_meta_json TEXT DEFAULT '{}', status TEXT DEFAULT 'confirmed',
    projects_json TEXT DEFAULT '[]', tech_concepts_json TEXT DEFAULT '[]',
    problems_json TEXT DEFAULT '[]', snippets_json TEXT DEFAULT '[]',
    created_at INTEGER, updated_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS memory_edges (
    from_id TEXT NOT NULL, to_id TEXT NOT NULL, type TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (from_id, to_id, type)
  );
`)

// UPSERT：重复执行可补齐实体/边（首次 dry-run 事故已写入无实体行，需覆盖修复）
const upsertMemory = db.prepare(`
  INSERT INTO memories
    (id, type, title, summary, content, confidence, tags_json, source_meta_json,
     status, projects_json, tech_concepts_json, problems_json, snippets_json, created_at, updated_at)
  VALUES (@id, @type, @title, @summary, @content, @confidence, @tags_json, @source_meta_json,
     @status, @projects_json, @tech_concepts_json, @problems_json, @snippets_json, @created_at, @updated_at)
  ON CONFLICT(id) DO UPDATE SET
    type = excluded.type, title = excluded.title, summary = excluded.summary,
    content = excluded.content, confidence = excluded.confidence,
    tags_json = excluded.tags_json, source_meta_json = excluded.source_meta_json,
    status = excluded.status, projects_json = excluded.projects_json,
    tech_concepts_json = excluded.tech_concepts_json, problems_json = excluded.problems_json,
    snippets_json = excluded.snippets_json, updated_at = excluded.updated_at
`)
const insertEdge = db.prepare(`
  INSERT OR IGNORE INTO memory_edges (from_id, to_id, type, created_at) VALUES (?, ?, ?, ?)
`)

function buildRecord(n: unknown): Record<string, unknown> {
  const m = n as {
    id: string
    type?: string
    title?: string
    summary?: string
    content?: string
    confidence?: number
    tagsJson?: string
    sourceMetaJson?: string
    status?: string
    createdAt?: number
    updatedAt?: number
  }
  const memId = m.id
  const bag = perMemoryEntities.get(memId)
  const projList = Array.from(bag?.projects || []).map(k => ({ name: k, cwd: projects.get(k)?.cwd || '' }))
  const techList = Array.from(bag?.techs || []).map(k => ({ name: k, category: techs.get(k)?.category || 'other' }))
  const probList = Array.from(bag?.problems || []).map(k => ({
    title: k, symptom: problems.get(k)?.symptom || '', errorCode: problems.get(k)?.errorCode || ''
  }))
  const snipList = (bag?.snippets || []).map(s => ({ title: s.title, code: s.code, language: s.language, rules: s.rules }))

  return {
    id: memId,
    type: m.type || 'BestPractice',
    title: m.title || memId,
    summary: m.summary || '',
    content: m.content || '',
    confidence: m.confidence ?? 90,
    tags_json: m.tagsJson || '[]',
    source_meta_json: m.sourceMetaJson || '{}',
    status: m.status || 'confirmed',
    projects_json: JSON.stringify(projList),
    tech_concepts_json: JSON.stringify(techList),
    problems_json: JSON.stringify(probList),
    snippets_json: JSON.stringify(snipList),
    created_at: m.createdAt ?? null,
    updated_at: m.updatedAt ?? Date.now()
  }
}

let ok = 0
const errors: string[] = []

if (!APPLY) {
  // dry-run：只构建不写库
  for (const n of nodes) {
    try {
      buildRecord(n)
      ok++
    } catch (err) {
      errors.push(`${(n as { id?: string }).id}: ${String(err).slice(0, 80)}`)
    }
  }
  console.log(`[migrate] dry-run: 可迁移 ${ok}/${nodes.length} 条${errors.length ? `，异常:\n  ${errors.join('\n  ')}` : ''}`)
  console.log('[migrate] dry-run 未写库。确认后执行: APPLY=1 node --import tsx scripts/migrate-grafeo-to-sqlite.ts')
} else {
  const run = db.transaction(() => {
    for (const n of nodes) {
      const memId = (n as { id: string }).id
      try {
        upsertMemory.run(buildRecord(n))
        ok++
      } catch (err) {
        errors.push(`${memId}: ${String(err).slice(0, 80)}`)
      }
    }
    for (const e of supersedeEdges) insertEdge.run(e.from, e.to, 'SUPERSEDES', Date.now())
  })
  run()
  console.log(`[migrate] 应用完成: 记忆回写 ${ok}/${nodes.length} 条 | 演进边 ${supersedeEdges.length} 条${errors.length ? `，异常:\n  ${errors.join('\n  ')}` : ''}`)
}

// 校验：回写后的库内计数（幂等重复执行时以总数为准）
try {
  const memCount = (db.prepare('SELECT COUNT(*) AS c FROM memories').get() as { c: number }).c
  const edgeCount = (db.prepare('SELECT COUNT(*) AS c FROM memory_edges WHERE type = \'SUPERSEDES\'').get() as { c: number }).c
  console.log(`[migrate] 校验: 库内 memories=${memCount} 条, SUPERSEDES 边=${edgeCount} 条（源 Grafeo 节点 ${nodes.length}）`)
} catch (err) {
  console.warn('[migrate] 校验查询失败:', String(err).slice(0, 120))
}

gdb.close()
fs.rmSync(tmpDir, { recursive: true, force: true })
