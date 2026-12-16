import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// TASK-005 集成：saveMemory 写入路径的密度顶棚（空壳显式 95 → 落库 60）。
// 独立 HUB_HOME 子目录（node:test 并行按文件隔离）。

process.env.HUB_HOME = '.test-hub/confidence'
process.env.HUB_EMBEDDING = 'off'
fs.mkdirSync('.test-hub/confidence', { recursive: true })

const { memoryService } = await import('../../server/utils/memory-service')

test('saveMemory：空壳显式 95 落库为 60（密度顶棚写入路径生效）', async () => {
  const r = await memoryService.saveMemory({
    type: 'Gotcha',
    title: `ConfCap${Date.now()} 空壳显式高分`,
    summary: '空壳',
    content: '一句话记忆',
    confidence: 95,
    status: 'confirmed'
  })
  assert.equal(r.confidence, 60)
})

test('saveMemory：富内容 + snippet 硬证据可达 90+', async () => {
  const rich = Array.from({ length: 22 }, (_, i) => `第 ${i} 行有效内容描述排障步骤与实现细节，长度超过八字阈值。`).join('\n')
  const r = await memoryService.saveMemory({
    type: 'Gotcha',
    title: `ConfCap${Date.now()} 富内容硬证据`,
    summary: '富内容',
    content: rich,
    snippets: [{ title: '关键配置', code: 'nitro.externals = {...}' }],
    projects: [{ name: 'demo', cwd: '/tmp' }],
    status: 'confirmed'
  })
  assert.ok(r.confidence >= 90, `实际 ${r.confidence}`)
})
