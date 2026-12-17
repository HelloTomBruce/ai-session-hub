import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// 批量重嵌（TASK-021）：off 拒绝启动 / 死端点整批收敛（failed=total）/ 取消守卫 / 可重复执行。
// 全部 HUB_HOME=.test-hub 隔离，真实数据目录零写入。
process.env.HUB_HOME = '.test-hub/reembed'
fs.mkdirSync('.test-hub/reembed', { recursive: true })

const embeddingConfig = await import('../../server/utils/embedding-config')
const { memoryService } = await import('../../server/utils/memory-service')
const reembed = await import('../../server/utils/memory-reembed')

/** 造 3 条测试记忆（provider=off 下保存，不产生向量）；先清残留保证 total 确定 */
async function seedMemories(): Promise<string[]> {
  embeddingConfig.saveEmbeddingSettings({ provider: 'off' })
  const db = (await import('../../server/utils/db')).getHubDb()
  db!.prepare('DELETE FROM memory_embeddings').run()
  db!.prepare('DELETE FROM memory_edges').run()
  db!.prepare('DELETE FROM memories').run()

  const ids: string[] = []
  for (let i = 0; i < 3; i++) {
    const saved = await memoryService.saveMemory({
      title: `重嵌测试记忆 ${i}-${Date.now()}`,
      content: `## 背景\n批量重嵌单测样例 ${i}`,
      type: 'Gotcha',
      summary: `重嵌测试摘要 ${i}`
    })
    ids.push(saved.id)
  }
  return ids
}

const seedIds = await seedMemories()

test('provider=off 时 startReembed 拒绝启动并给出指引', async () => {
  embeddingConfig.saveEmbeddingSettings({ provider: 'off' })
  const res = await reembed.startReembed()
  assert.equal(res.started, false)
  assert.match(res.reason || '', /provider 为 off/)
  assert.equal(reembed.getReembedState().running, false)
})

test('死端点整批收敛：任务结束 failed=total，不落任何向量；状态可再次启动', async () => {
  // 指向必然拒绝连接的端口（127.0.0.1:1），每条嵌入快速失败
  embeddingConfig.saveEmbeddingSettings({ provider: 'ollama', url: 'http://127.0.0.1:1', model: 'bge-m3' })
  const start = await reembed.startReembed()
  assert.equal(start.started, true)

  // 轮询等待任务结束（连接拒绝极快，3 条记忆毫秒级收敛）
  let st = reembed.getReembedState()
  for (let i = 0; i < 200 && st.running; i++) {
    await new Promise(r => setTimeout(r, 20))
    st = reembed.getReembedState()
  }
  assert.equal(st.running, false)
  assert.equal(st.total, seedIds.length)
  assert.equal(st.done, 0)
  assert.equal(st.failed, seedIds.length, '死端点应整批记失败而不是卡死')
  assert.ok(st.finishedAt, '任务结束后应有 finishedAt')

  // 失败不应写入向量
  const db = (await import('../../server/utils/db')).getHubDb()
  const count = (db!.prepare('SELECT COUNT(*) c FROM memory_embeddings WHERE id IN (' + seedIds.map(() => '?').join(',') + ')').get(...seedIds) as { c: number }).c
  assert.equal(count, 0)

  // 非运行态取消返回 false；任务结束后可再次启动
  assert.equal(reembed.cancelReembed(), false)
  const again = await reembed.startReembed()
  assert.equal(again.started, true)
})

test('路由方法分发：GET 进度 / POST 409(off) / DELETE 幂等 / 其余 405', async () => {
  embeddingConfig.saveEmbeddingSettings({ provider: 'off' })

  const g = globalThis as unknown as Record<string, unknown>
  g.defineEventHandler = (fn: unknown) => fn
  g.createError = (input: { statusCode?: number, message?: string, statusMessage?: string }) => {
    const err = new Error(input.message || input.statusMessage || 'error') as Error & { statusCode?: number }
    err.statusCode = input.statusCode
    return err
  }

  type Handler = (event: { node: { req: { method: string } } }) => Promise<{ success: boolean, data: Record<string, unknown> }>
  const route = await import('../../server/api/memory/reembed')
  const handler = route.default as unknown as Handler
  const call = (method: string) => handler({ node: { req: { method } } })

  const got = await call('GET')
  assert.equal(got.success, true)
  assert.equal(got.data.provider, 'off')

  await assert.rejects(async () => {
    await call('POST')
  }, (err: Error & { statusCode?: number }) => {
    assert.equal(err.statusCode, 409)
    return true
  })

  const del = await call('DELETE')
  assert.equal(del.success, true)
  assert.equal(del.data.cancelRequested, false, '非运行态取消应幂等返 false')

  await assert.rejects(async () => {
    await call('PUT')
  }, (err: Error & { statusCode?: number }) => {
    assert.equal(err.statusCode, 405)
    return true
  })
})
