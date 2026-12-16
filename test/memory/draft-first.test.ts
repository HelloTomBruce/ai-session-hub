import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// TASK-008 回归：收割草稿不进召回（draft-first）+ 草稿不得降级覆盖 confirmed。
//
// node --test 按文件并行起进程，本文件使用独立 HUB_HOME 子目录，
// 且必须在 import memory-service 之前设置环境变量（路径在模块加载期解析，故动态 import）。

process.env.HUB_HOME = '.test-hub/draft-first'
process.env.HUB_EMBEDDING = 'off'
fs.mkdirSync('.test-hub/draft-first', { recursive: true })

const { memoryService } = await import('../../server/utils/memory-service')

const T = `DraftFirst${Date.now()}`
const A_CONTENT = [
  '## 痛点',
  'Grafeo 独占建议锁导致并发打开失败（GRAFEO-X001），挂起进程僵持锁最隐蔽。',
  '## 解法',
  'lsof 定位持有者，挂起态（T）先 kill -CONT 再 TERM；dev 进程锁释放后不自愈需重启。'
].join('\n')

async function recallIds(query: string): Promise<Set<string>> {
  const items = await memoryService.recallMemories({ query, limit: 10 })
  return new Set(items.map(i => i.id))
}

test('confirmed 记忆可被召回（基线）', async () => {
  const r = await memoryService.saveMemoryWithDedup({
    type: T,
    title: `${T} 独占锁排查`,
    summary: 'Grafeo 独占锁排查路径',
    content: A_CONTENT
  })
  assert.equal(r.dedup, 'created')
  assert.ok((await recallIds('独占锁排查')).has(r.item.id))
})

test('同标题收割草稿不得降级 confirmed：draft-skipped 且原内容不变', async () => {
  const incoming = await memoryService.saveMemoryWithDedup({
    type: T,
    title: `${T} 独占锁排查`,
    summary: '收割产生的低质量改写',
    content: '收割草稿内容，应当被忽略。',
    status: 'draft'
  })
  assert.equal(incoming.dedup, 'draft-skipped')
  assert.equal(incoming.item.status, 'confirmed', '应返回既有 confirmed 记忆')
  assert.ok(incoming.item.content.includes('kill -CONT'), 'confirmed 内容不得被草稿覆盖')
})

test('全新草稿可创建但不进召回池', async () => {
  const r = await memoryService.saveMemoryWithDedup({
    type: T,
    title: `${T} 候选草稿：某框架迁移记录`,
    summary: '尚未确认的迁移记录',
    content: '## 草稿\n这只是自动收割的候选内容，不应出现在召回里。',
    status: 'draft'
  })
  assert.equal(r.dedup, 'created')
  assert.equal(r.item.status, 'draft')
  assert.ok(!(await recallIds('候选草稿 某框架迁移')).has(r.item.id), 'draft 不得进召回')
  return r.item.id
})

test('confirmMemory 晋升后进入召回池', async () => {
  const list = await memoryService.listMemories({ search: `${T} 候选草稿`, limit: 10 })
  const draftId = list.items.find(i => i.status === 'draft')?.id
  assert.ok(draftId, '应找到草稿记忆')
  assert.equal(await memoryService.confirmMemory(draftId!), true)
  assert.ok((await recallIds('候选草稿 某框架迁移')).has(draftId!), '确认后应进召回')
})

test('同源会话：confirmed 已存在时，重复收割的草稿被跳过', async () => {
  const sessionKey = { sessionId: `${T}-sess`, platform: 'test' }
  // 同会话首次保存（confirmed）
  await memoryService.saveMemoryWithDedup({
    type: T,
    title: `${T} 会话内首次确认的知识`,
    summary: '已确认的记忆',
    content: '## 已确认\n这是经人工确认的高价值内容，不应被收割草稿覆盖。',
    sourceMeta: { sessionId: sessionKey.sessionId, platform: sessionKey.platform }
  }, sessionKey)

  // 同会话再次收割（draft，标题不同走会话去重路径）
  const r = await memoryService.saveMemoryWithDedup({
    type: T,
    title: `${T} 会话内收割草稿（不同标题）`,
    summary: '收割草稿',
    content: '## 草稿\n收割内容。',
    status: 'draft',
    sourceMeta: { sessionId: sessionKey.sessionId, platform: sessionKey.platform }
  }, sessionKey)

  assert.equal(r.dedup, 'draft-skipped')
  const kept = await memoryService.listMemories({ search: `${T} 会话内首次确认的知识`, limit: 10 })
  const confirmedItem = kept.items.find(i => i.title.includes('会话内首次确认的知识'))
  assert.ok(confirmedItem, 'confirmed 记忆仍在')
  assert.equal(confirmedItem?.status, 'confirmed')
  assert.ok(confirmedItem?.content.includes('不应被收割草稿覆盖'), '内容不得被草稿覆盖')
})
