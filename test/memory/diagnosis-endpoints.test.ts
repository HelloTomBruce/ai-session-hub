import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

// 回归：HUB_DIAGNOSIS 关闭时，四条诊断端点（含前端实际调用的 diagnose/stream）
// 都必须 409 拒绝，不得进入 LLM 诊断；autoHarvest 的 evaluate/stream 同一开关生效。
process.env.HUB_HOME = path.resolve('.test-hub/diagnosis-endpoints')
process.env.HUB_EMBEDDING = 'off'
delete process.env.HUB_DIAGNOSIS
fs.mkdirSync(process.env.HUB_HOME, { recursive: true })

type Handler = (event: unknown) => Promise<unknown> | unknown
const g = globalThis as unknown as Record<string, unknown>

g.defineEventHandler = (fn: Handler) => fn
g.createError = (input: { statusCode?: number, message?: string, statusMessage?: string }) => {
  const err = new Error(input.message || input.statusMessage || 'error') as Error & { statusCode?: number }
  err.statusCode = input.statusCode
  return err
}
g.getRouterParam = () => 'sess-test'
g.getQuery = () => ({ cli: 'pi', platform: 'pi' })
g.readBody = async () => ({})
g.getHeader = () => undefined
g.setHeader = () => {}
g.setResponseHeader = () => {}

const endpoints: Array<[string, string]> = [
  ['evaluate.post', '../../server/api/sessions/[id]/evaluate.post.ts'],
  ['evaluate/stream.post', '../../server/api/sessions/[id]/evaluate/stream.post.ts'],
  ['diagnose.post', '../../server/api/sessions/[id]/diagnose.post.ts'],
  ['diagnose/stream.post', '../../server/api/sessions/[id]/diagnose/stream.post.ts']
]

for (const [name, file] of endpoints) {
  test(`${name}: HUB_DIAGNOSIS 未开启时 409 拒绝`, async () => {
    const mod = await import(file) as { default: Handler }
    await assert.rejects(
      async () => { await mod.default({ node: { res: { end: () => {}, write: () => {} } } }) },
      (err: Error & { statusCode?: number }) => {
        assert.equal(err.statusCode, 409)
        assert.ok(err.message.includes('HUB_DIAGNOSIS'))
        return true
      }
    )
  })
}
