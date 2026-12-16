import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import type { UnifiedSession, SessionMessage } from '../../server/utils/types'

// TASK-003/TASK-002 评审补充：v11 的「仅元信息变化」同步分支（buildMetaOnlyUpsert）
// 此前无测试覆盖。本文件用桩插件走真实 cacheService.sync()，验证：
//   1. 元信息变化（标题）→ 走 meta-only：sessions 行更新、messages_cache 不重建、tags 列保留
//   2. 内容变化（updatedAt）→ 走全量重建：消息重写
//   3. sync_runs 指标落库且 plugins_json 的 sessions 计数真实（曾硬编码 0）
//
// 本文件只触 SQLite（cache），不触 Grafeo；独立 HUB_HOME 子目录隔离。
// 下方的动态 import 必须在环境变量就绪后执行：db/grafeo 路径在模块加载期解析
// （类型导入运行时擦除，不受时序约束，故置于文件头）。

process.env.HUB_HOME = '.test-hub/meta-sync'
fs.mkdirSync('.test-hub/meta-sync', { recursive: true })

const { cacheService } = await import('../../server/utils/cache-service')
const { pluginManager } = await import('../../server/utils/plugin-manager')
const { getHubDb } = await import('../../server/utils/db')
const { tagService } = await import('../../server/utils/tag-service')

const PLUGIN_ID = 'meta-sync-fake'

function makeSession(title: string, updatedAt: number): UnifiedSession {
  return {
    id: 'sess_meta_1',
    cli: PLUGIN_ID,
    category: 'cli',
    title,
    cwd: '/tmp/meta-sync',
    createdAt: updatedAt - 1000,
    updatedAt,
    messageCount: 2,
    extra: {}
  } as UnifiedSession
}

function makeMessages(): SessionMessage[] {
  return [
    { id: 'm1', role: 'user', content: '第一问：什么是两阶段取数？', timestamp: 1000 },
    { id: 'm2', role: 'assistant', content: '第一答：先取 distinct Memory 再展开实体边。', timestamp: 2000 }
  ]
}

/** 桩插件：标题/updatedAt 由测试用例驱动 */
const fakeSessionRef = { title: '旧标题', updatedAt: Date.now() }
const stubPlugin = {
  manifest: { id: PLUGIN_ID, name: 'meta-sync 桩插件', version: '0.0.1' },
  isAvailable: () => true,
  getSessions: () => [makeSession(fakeSessionRef.title, fakeSessionRef.updatedAt)],
  getMessages: () => makeMessages()
}

test('setup：注入桩插件并完成首次全量同步', async () => {
  // 覆盖 getActivePlugins，隔离真实插件扫描（本文件只验证同步分支语义）
  ;(pluginManager as unknown as { getActivePlugins: () => unknown[] }).getActivePlugins = () => [stubPlugin]

  const r = cacheService.sync()
  assert.ok(r.total >= 1, '桩插件的会话应被扫描到')
  assert.equal(r.synced, 1)

  const db = getHubDb()!
  const row = db.prepare('SELECT title, meta_hash, content_hash FROM sessions_cache WHERE id = ? AND platform = ?')
    .get('sess_meta_1', PLUGIN_ID) as { title: string, meta_hash: string | null, content_hash: string | null }
  assert.equal(row.title, '旧标题')
  assert.ok(row.meta_hash, 'v11 行应带 meta_hash')
})

test('核心回归：仅标题变化走 meta-only——消息与 tags 列不被触碰', () => {
  const db = getHubDb()!
  // 预置用户标签（存在 tags 列；meta-only upsert 不应触碰该列）
  tagService.setSessionTags('sess_meta_1', PLUGIN_ID, ['标签A'])
  const msgsBefore = (db.prepare('SELECT COUNT(*) AS c FROM messages_cache WHERE session_id = ? AND platform = ?')
    .get('sess_meta_1', PLUGIN_ID) as { c: number }).c
  assert.ok(msgsBefore >= 1)

  fakeSessionRef.title = '新标题（仅元信息变化）'
  const r = cacheService.sync()
  assert.equal(r.synced, 1, '元信息变化也应计入 synced')

  const row = db.prepare('SELECT title, tags FROM sessions_cache WHERE id = ? AND platform = ?')
    .get('sess_meta_1', PLUGIN_ID) as { title: string, tags: string }
  assert.equal(row.title, '新标题（仅元信息变化）', '标题应更新')
  assert.deepEqual(JSON.parse(row.tags), ['标签A'], 'meta-only 更新不得丢失用户标签')

  const msgsAfter = (db.prepare('SELECT COUNT(*) AS c FROM messages_cache WHERE session_id = ? AND platform = ?')
    .get('sess_meta_1', PLUGIN_ID) as { c: number }).c
  assert.equal(msgsAfter, msgsBefore, 'meta-only 路径不得重建消息')
})

test('sync_runs 指标落库且 plugins_json 的 sessions 计数为真实值（非 0）', () => {
  const db = getHubDb()!
  const run = db.prepare('SELECT synced, total, plugins_json FROM sync_runs ORDER BY started_at DESC LIMIT 1')
    .get() as { synced: number, total: number, plugins_json: string }
  const plugins = JSON.parse(run.plugins_json) as Array<{ id: string, sessions: number, synced: number }>
  const mine = plugins.find(p => p.id === PLUGIN_ID)
  assert.ok(mine, '桩插件应出现在 plugins_json 中')
  assert.equal(mine!.sessions, 1, 'sessions 计数应为真实扫描数（曾硬编码 0）')
  assert.equal(mine!.synced, 1)
  assert.ok(run.total >= 1)
})

test('内容变化（updatedAt 变化）→ 走全量重建，消息被重写', () => {
  const db = getHubDb()!
  const msgsBefore = (db.prepare('SELECT COUNT(*) AS c FROM messages_cache WHERE session_id = ? AND platform = ?')
    .get('sess_meta_1', PLUGIN_ID) as { c: number }).c

  fakeSessionRef.updatedAt += 5000
  const r = cacheService.sync()
  assert.equal(r.synced, 1)

  const msgsAfter = (db.prepare('SELECT COUNT(*) AS c FROM messages_cache WHERE session_id = ? AND platform = ?')
    .get('sess_meta_1', PLUGIN_ID) as { c: number }).c
  assert.equal(msgsAfter, msgsBefore, '全量重建后消息条数一致（内容相同）')
  // 全量重建会重跑 autoTag，自动+手工标签合并后手工标签仍在
  const row = db.prepare('SELECT tags FROM sessions_cache WHERE id = ? AND platform = ?')
    .get('sess_meta_1', PLUGIN_ID) as { tags: string }
  assert.ok((JSON.parse(row.tags) as string[]).includes('标签A'), '全量重建后手工标签应保留')
})
