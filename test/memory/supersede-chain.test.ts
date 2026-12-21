import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// 演进链可视化数据回归：SUPERSEDES 建链后——
// 1. getMemory 返回双向关联（supersededIds 出边 / supersededByIds 入边），供详情弹窗渲染演进链；
// 2. listMemories 批量填充同样字段，供卡片渲染「已被替代」徽标。
//
// node --test 按文件并行起进程：触达记忆存储的测试文件必须用独立 HUB_HOME 子目录，
// 且在 import memory-service 之前设置环境变量，故此处用动态 import。

process.env.HUB_HOME = '.test-hub/supersede-chain'
process.env.HUB_EMBEDDING = 'off'
fs.mkdirSync('.test-hub/supersede-chain', { recursive: true })

const { memoryService } = await import('../../server/utils/memory-service')

const T = `SupChainTest${Date.now()}`

test('建链：v2 显式 supersededIds 替代 v1', async () => {
  const r1 = await memoryService.saveMemory({
    type: T,
    title: `${T} v1`,
    summary: '旧结论：采用方案 A',
    content: 'v1 正文：经过分析采用方案 A。'
  })
  assert.ok(r1.id)
  const r2 = await memoryService.saveMemory({
    type: T,
    title: `${T} v2`,
    summary: '新结论：反转为方案 B',
    content: 'v2 正文：方案 A 在生产暴露问题，反转为方案 B。',
    supersededIds: [r1.id]
  })
  assert.ok(r2.id)
})

test('getMemory 返回双向演进关联', async () => {
  const list = await memoryService.listMemories({ type: T, limit: 10 })
  const v1 = list.items.find(i => i.title === `${T} v1`)
  const v2 = list.items.find(i => i.title === `${T} v2`)
  assert.ok(v1 && v2)

  const full1 = await memoryService.getMemory(v1.id, { trackUse: false })
  const full2 = await memoryService.getMemory(v2.id, { trackUse: false })
  assert.ok(full1 && full2)

  // 旧版：入边指向替代它的新版
  assert.deepEqual(full1.supersededIds, [])
  assert.deepEqual(full1.supersededByIds, [v2.id])
  // 新版（链头）：出边指向被它替代的旧版
  assert.deepEqual(full2.supersededIds, [v1.id])
  assert.deepEqual(full2.supersededByIds, [])
})

test('listMemories 批量填充双向演进关联（供「已被替代」徽标）', async () => {
  const list = await memoryService.listMemories({ type: T, limit: 10 })
  const v1 = list.items.find(i => i.title === `${T} v1`)
  const v2 = list.items.find(i => i.title === `${T} v2`)
  assert.ok(v1 && v2)
  assert.deepEqual(v1.supersededByIds, [v2.id])
  assert.deepEqual(v2.supersededIds, [v1.id])
})
