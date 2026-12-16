import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// 评审修复回归：
// 1) 按 id 直写（saveMemory，即 PUT /api/memory/:id 的底层）保留同会话多条记忆——
//    不能走 saveMemoryWithDedup（那会把同源会话的多条记忆折叠为 1 条）。
// 2) deleteMemory 清理向量/边并如实返回是否命中（旧实现恒 true）。
// 3) 内容变更但重嵌失败时旧向量被清除；召回读取按 model/dim 过滤旧模型向量。
process.env.HUB_HOME = '.test-hub/direct-update'
process.env.HUB_EMBEDDING = 'off'
delete process.env.HUB_RECALL_WEIGHTS
fs.mkdirSync('.test-hub/direct-update', { recursive: true })

const { memoryService } = await import('../../server/utils/memory-service')
const { upsertMemoryVector, getMemoryVectors } = await import('../../server/utils/memory-embedding')
const { getHubDb } = await import('../../server/utils/db')

test('按 id 直写保留同会话的多条记忆（不触发同源会话折叠）', async () => {
  const sessionId = `sess-direct-${Date.now()}`
  for (let i = 1; i <= 3; i++) {
    await memoryService.saveMemory({
      id: `direct-${i}-${Date.now()}`,
      type: 'ADR',
      title: `直写 ADR ${i}`,
      content: `## 决策\n直写正文 ${i}，用于验证同会话不会互相覆盖。`,
      sourceMeta: { sessionId, platform: 'pi' },
      status: 'confirmed'
    })
  }
  const all = await memoryService.listMemories({ limit: 500 })
  const sameSession = all.items.filter(i => i.sourceMeta?.sessionId === sessionId)
  assert.equal(sameSession.length, 3)
  assert.equal(new Set(sameSession.map(i => i.id)).size, 3)
  assert.ok(sameSession.some(i => i.title === '直写 ADR 1'))
  assert.ok(sameSession.some(i => i.title === '直写 ADR 3'))
})

test('向量按 model/dim 过滤；内容变更且重嵌失败时清除旧向量', async () => {
  const id = `vec-${Date.now()}`
  await memoryService.saveMemory({
    id,
    type: 'Gotcha',
    title: '向量失效回归',
    content: '初始正文内容，足够长以通过密度检查：' + '细节描述。'.repeat(12),
    status: 'confirmed'
  })

  upsertMemoryVector(id, 'model-a', [1, 0, 0])
  assert.ok(getMemoryVectors([id], { model: 'model-a', dim: 3 }).has(id))
  assert.equal(getMemoryVectors([id], { model: 'model-b', dim: 3 }).size, 0, '不同模型向量不可复用')
  assert.equal(getMemoryVectors([id], { model: 'model-a', dim: 4 }).size, 0, '维度不符不可复用')
  assert.ok(getMemoryVectors([id]).has(id))

  // provider=off → embedText 返回 null；内容发生变化时必须清掉旧向量，避免语义漂移
  await memoryService.saveMemory({
    id,
    type: 'Gotcha',
    title: '向量失效回归',
    content: '更新后的正文内容，足够长以通过密度检查：' + '新的细节描述。'.repeat(12),
    status: 'confirmed'
  })
  assert.equal(getMemoryVectors([id]).size, 0, '内容更新但未能重嵌时应删除旧向量')
})

test('deleteMemory：清理边与向量，且按是否命中返回布尔值', async () => {
  const id = `del-${Date.now()}`
  const other = `del-other-${Date.now()}`
  await memoryService.saveMemory({ id: other, type: 'ADR', title: '被演进目标', content: '演进目标正文内容。', status: 'confirmed' })
  await memoryService.saveMemory({
    id,
    type: 'ADR',
    title: '待删除记忆',
    content: '待删除的正文内容，足够长以通过密度检查：' + '内容。'.repeat(20),
    supersededIds: [other],
    status: 'confirmed'
  })
  upsertMemoryVector(id, 'model-a', [0.1, 0.2])
  assert.equal(await memoryService.deleteMemory(id), true)
  assert.equal(await memoryService.deleteMemory(id), false, '不存在的记忆必须返回 false')

  const db = getHubDb()!
  assert.equal((db.prepare('SELECT COUNT(*) c FROM memories WHERE id = ?').get(id) as { c: number }).c, 0)
  assert.equal((db.prepare('SELECT COUNT(*) c FROM memory_edges WHERE from_id = ? OR to_id = ?').get(id, id) as { c: number }).c, 0)
  assert.equal((db.prepare('SELECT COUNT(*) c FROM memory_embeddings WHERE id = ?').get(id) as { c: number }).c, 0)
})
