import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// 回归：图谱 project 过滤必须发生在 SQL LIMIT 之前（旧实现先 LIMIT 再 JS 过滤，
// 命中项目的较旧记忆会被截断丢失）。用显式 updated_at 构造「旧记忆属于目标项目」场景。
process.env.HUB_HOME = '.test-hub/graph-project-filter'
process.env.HUB_EMBEDDING = 'off'
delete process.env.HUB_RECALL_WEIGHTS
fs.mkdirSync('.test-hub/graph-project-filter', { recursive: true })

const { memoryService } = await import('../../server/utils/memory-service')
const { getHubDb } = await import('../../server/utils/db')

test('project 过滤先于 LIMIT：较旧的命中项目记忆不会被较新的其他项目挤出', async () => {
  const db = getHubDb()!
  await memoryService.saveMemory({
    id: 'gpf-a', type: 'GFP', title: '项目 A 旧记忆', content: 'A 内容。', summary: 'A',
    projects: [{ name: 'projA', cwd: '/a' }], status: 'confirmed'
  })
  await memoryService.saveMemory({
    id: 'gpf-b', type: 'GFP', title: '项目 B 新记忆 1', content: 'B 内容。', summary: 'B1',
    projects: [{ name: 'projB', cwd: '/b' }], status: 'confirmed'
  })
  await memoryService.saveMemory({
    id: 'gpf-c', type: 'GFP', title: '项目 B 新记忆 2', content: 'B 内容。', summary: 'B2',
    projects: [{ name: 'projB', cwd: '/b' }], status: 'confirmed'
  })
  db.prepare('UPDATE memories SET updated_at = ? WHERE id = ?').run(1000, 'gpf-a')
  db.prepare('UPDATE memories SET updated_at = ? WHERE id = ?').run(2000, 'gpf-b')
  db.prepare('UPDATE memories SET updated_at = ? WHERE id = ?').run(3000, 'gpf-c')

  // 全图 limit=2 只取到最新的 gpf-b/gpf-c
  const all = await memoryService.getGraphData({ type: 'GFP', limit: 2 })
  assert.equal(all.nodes.filter(n => n.label === 'Memory').length, 2)

  // project=projA 且 limit=2：先过滤后限流，应返回 gpf-a（旧实现会返回 0 条）
  const filtered = await memoryService.getGraphData({ type: 'GFP', project: 'projA', limit: 2 })
  const memoryNodes = filtered.nodes.filter(n => n.label === 'Memory')
  assert.equal(memoryNodes.length, 1)
  assert.equal(memoryNodes[0]?.id, 'gpf-a')
  assert.ok(filtered.edges.some(e => e.source === 'gpf-a' && e.target === 'proj_projA'))
})
