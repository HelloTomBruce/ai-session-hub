import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// 回归：PUT /api/memory/:id 必须绕过 dedup 按 id 直写（供迁移/回填/校准脚本使用），
// 并且复用统一入参校验（缺 title/content 返回 400）。用最小 event 桩直接调用路由 handler。
process.env.HUB_HOME = '.test-hub/put-route'
process.env.HUB_EMBEDDING = 'off'
delete process.env.HUB_RECALL_WEIGHTS
fs.mkdirSync('.test-hub/put-route', { recursive: true })

type Handler = (event: unknown) => Promise<{ success: boolean, item: { id: string, sourceMeta?: { sessionId?: string } }, dedup: string }>

const g = globalThis as unknown as Record<string, unknown>
g.defineEventHandler = (fn: Handler) => fn
g.createError = (input: { statusCode?: number, message?: string, statusMessage?: string }) => {
  const err = new Error(input.message || input.statusMessage || 'error') as Error & { statusCode?: number }
  err.statusCode = input.statusCode
  return err
}
let currentId = ''
let currentBody: unknown = {}
g.getRouterParam = () => currentId
g.readBody = async () => currentBody

const validate = await import('../../server/utils/validate')
g.requireString = validate.requireString
g.readJsonBody = validate.readJsonBody
g.optionalString = validate.optionalString
g.requireStringArray = validate.requireStringArray

const route = await import('../../server/api/memory/[id].put')
const handler = route.default as unknown as Handler
const { memoryService } = await import('../../server/utils/memory-service')

test('PUT /api/memory/:id：同会话多个 id 各自落库，不被会话去重折叠', async () => {
  const sessionId = `sess-put-${Date.now()}`
  for (const id of [`put-a-${Date.now()}`, `put-b-${Date.now()}`]) {
    currentId = id
    currentBody = {
      title: `PUT 直写 ${id}`,
      content: `## 决策\nPUT 直写正文 ${id}，用于验证按 id 更新不会被去重改写。`,
      type: 'ADR',
      sourceMeta: { sessionId, platform: 'pi' }
    }
    const res = await handler({})
    assert.equal(res.success, true)
    assert.equal(res.item.id, id)
    assert.equal(res.dedup, 'updated')
  }
  const all = await memoryService.listMemories({ limit: 500 })
  const mine = all.items.filter(i => i.sourceMeta?.sessionId === sessionId)
  assert.equal(mine.length, 2)
  assert.equal(new Set(mine.map(i => i.id)).size, 2)
})

test('PUT /api/memory/:id：缺 content 返回 400 且不落库', async () => {
  currentId = `put-bad-${Date.now()}`
  currentBody = { title: '缺正文' }
  await assert.rejects(
    async () => { await handler({}) },
    (err: Error & { statusCode?: number }) => {
      assert.equal(err.statusCode, 400)
      return true
    }
  )
  const all = await memoryService.listMemories({ limit: 500 })
  assert.ok(!all.items.some(i => i.id === currentId))
})
