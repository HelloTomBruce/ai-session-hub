import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

// 回归（HUB_DIAGNOSIS 合并，TASK-012 后续决策）：部署期 env 门已移除，
// 四条诊断/评估端点不再 409——LLM 调用与否由设置面板的模型总开关
// （provider.enabled，运行时生效）唯一决定；规则引擎兜底始终可用。
process.env.HUB_HOME = path.resolve('.test-hub/diagnosis-endpoints')
process.env.HUB_EMBEDDING = 'off'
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
  test(`${name}: 无 env 门——不再 409 拒绝（resolve 出规则结果或因无会话 404，绝不提示 HUB_DIAGNOSIS）`, async () => {
    const mod = await import(file) as { default: Handler }
    let outcome: 'resolved' | 'rejected' = 'resolved'
    let err: Error & { statusCode?: number } | null = null
    try {
      await mod.default({ node: { res: { end: () => {}, write: () => {} } } })
    } catch (e) {
      outcome = 'rejected'
      err = e as Error & { statusCode?: number }
    }
    if (outcome === 'rejected') {
      // 允许因测试环境无会话而 404/400，但绝不接受部署期开关的 409
      assert.ok(err!.statusCode !== 409, `不应再返回 409，实际 ${err!.statusCode}: ${err!.message}`)
      assert.ok(!err!.message.includes('HUB_DIAGNOSIS'), '不应再提示 HUB_DIAGNOSIS')
    }
    // resolve 亦可（evaluate 路径以规则引擎对空会话完成评估）——无 env 门即达标
  })
}
