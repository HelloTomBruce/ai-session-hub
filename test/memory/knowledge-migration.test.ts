import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// TASK-010：知识金库 → 记忆图谱统一。金库门面过滤集成（遗留表已在 schema v14 退役）。
// 独立 HUB_HOME 子目录（import 前设环境变量，动态 import——见 semantic-dedup.test.ts 说明）。

process.env.HUB_HOME = '.test-hub/knowledge-migration'
process.env.HUB_EMBEDDING = 'off'
fs.mkdirSync('.test-hub/knowledge-migration', { recursive: true })

const { memoryToKnowledgeItem, splitKnowledgeContent, listVaultItems, deleteVaultItem, VAULT_MEMORY_TYPES } = await import('../../server/utils/knowledge-migration')
const { memoryService } = await import('../../server/utils/memory-service')

/** 带稳定小节标记的记忆正文（原 composeKnowledgeContent 产出的形状，手工构造） */
const COMPOSED_CONTENT = [
  '### 背景',
  '单机规模记忆检索，向量库运维成本高于收益',
  '',
  '### 决策',
  '向量存 SQLite BLOB，召回时暴力余弦',
  '',
  '### 后果',
  '锁运维面归零，十万级以上需重新评估'
].join('\n')

test('小节无损拆回：稳定小节标记 → 结构化字段', () => {
  const s = splitKnowledgeContent(`${COMPOSED_CONTENT}\n\n### 原始记录\n原始片段`)
  assert.equal(s.context, '单机规模记忆检索，向量库运维成本高于收益')
  assert.equal(s.decision, '向量存 SQLite BLOB，召回时暴力余弦')
  assert.equal(s.consequence, '锁运维面归零，十万级以上需重新评估')
  assert.equal(s.rawMarkdown, '原始片段')
})

test('记忆 → KnowledgeItem 同形状（遗留消费方 drop-in）', () => {
  const m = {
    id: 'vault-kv-001',
    type: 'ADR',
    title: '采用 SQLite 替代独立向量库',
    content: COMPOSED_CONTENT,
    tags: ['sqlite', 'memory'],
    sourceMeta: {
      platform: 'zcode',
      sessionId: 'sess-abc',
      score: 82,
      grade: 'A'
    }
  } as Parameters<typeof memoryToKnowledgeItem>[0]
  const item = memoryToKnowledgeItem(m)
  assert.equal(item.id, 'vault-kv-001')
  assert.equal(item.type, 'adr')
  assert.equal(item.context, '单机规模记忆检索，向量库运维成本高于收益')
  assert.equal(item.decision, '向量存 SQLite BLOB，召回时暴力余弦')
  assert.deepEqual(item.tags, ['sqlite', 'memory'])
  assert.equal(item.score, 82)
})

test('门面过滤：listVaultItems 只返回金库四类型', async () => {
  // 三个金库类型 + 一个非金库类型（Research）作为负例
  for (const [type, title] of [
    ['ADR', `${Date.now()} 门面 ADR 甲`],
    ['Gotcha', `${Date.now()} 门面 Gotcha 乙`],
    ['Pattern', `${Date.now()} 门面 Pattern 丙`],
    ['Research', `${Date.now()} 非金库 Research 丁`]
  ] as const) {
    await memoryService.saveMemory({ type, title, summary: title, content: `## 内容\n${title} 的正文，长度足够通过密度检查的补充说明文字。` })
  }
  const all = await listVaultItems({ limit: 500 })
  const titles = all.items.map(i => i.title)
  assert.ok(!titles.some(t => t.includes('非金库')), '非金库类型不得出现在金库视图')
  assert.ok(titles.some(t => t.includes('门面 ADR')), 'ADR 应在金库视图')
  assert.ok(titles.some(t => t.includes('门面 Gotcha')), 'Gotcha 应在金库视图')

  const onlyAdr = await listVaultItems({ type: 'adr', limit: 500 })
  assert.equal(onlyAdr.items.length, 1)
  assert.equal(onlyAdr.items[0].type, 'adr')
  void VAULT_MEMORY_TYPES
})

test('deleteVaultItem：只允许删除金库四类型，且按命中返回布尔值', async () => {
  const fmt = Date.now()
  const normal = await memoryService.saveMemory({
    type: 'BestPractice',
    title: `${fmt} 非金库记忆`,
    content: '普通记忆正文内容，用于验证知识库删除门面的类型守卫。' + '补充。'.repeat(10)
  })
  const adr = await memoryService.saveMemory({
    type: 'ADR',
    title: `${fmt} 金库 ADR`,
    content: 'ADR 正文内容，用于验证金库条目可被删除。' + '补充。'.repeat(10)
  })

  assert.equal(await deleteVaultItem(normal.id), false, '非金库类型不得通过知识库门面删除')
  assert.ok(await memoryService.getMemory(normal.id, { trackUse: false }), '非金库记忆必须仍然存在')

  assert.equal(await deleteVaultItem(adr.id), true)
  assert.equal(await memoryService.getMemory(adr.id, { trackUse: false }), null)
  assert.equal(await deleteVaultItem(adr.id), false, '重复删除必须返回 false')
})
