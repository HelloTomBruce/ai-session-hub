import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

// Embedding 设置存储（TASK-017）：归一化 / 环境变量兜底 / 文件优先 / apiKey 不修改语义。
// 全部经 HUB_HOME 指向 .test-hub 隔离，不碰真实数据目录。
process.env.HUB_HOME = '.test-hub/embedding-config'
fs.mkdirSync('.test-hub/embedding-config', { recursive: true })
// 让环境变量兜底用例从干净状态开始
delete process.env.HUB_EMBEDDING
delete process.env.HUB_EMBEDDING_URL
delete process.env.HUB_EMBEDDING_MODEL
delete process.env.HUB_EMBEDDING_API_KEY

const {
  normalizeEmbeddingSettings,
  getEmbeddingSettings,
  saveEmbeddingSettings,
  maskEmbeddingApiKey
} = await import('../../server/utils/embedding-config')

const homeDir = path.resolve('.test-hub/embedding-config')
const configFile = path.join(homeDir, 'embedding-provider.json')

test('normalize：非法 provider 退回 off，空 url/model 填默认值，尾斜杠去除', () => {
  const n = normalizeEmbeddingSettings({ provider: 'bogus' as never, url: 'http://x.com///', model: '' })
  assert.equal(n.provider, 'off')
  assert.equal(n.url, 'http://x.com')
  assert.equal(n.model, 'bge-m3')

  const ollama = normalizeEmbeddingSettings({ provider: 'ollama', url: '', model: '  ' })
  assert.equal(ollama.url, 'http://127.0.0.1:11434')
  assert.equal(ollama.model, 'bge-m3')

  const openai = normalizeEmbeddingSettings({ provider: 'openai', url: '', model: 'x' })
  assert.equal(openai.url, 'https://api.openai.com/v1')
})

test('无配置文件时环境变量兜底（历史 .env 用户行为不变）', () => {
  // 环境变量兜底只在「无文件」时生效，先清掉可能存在的文件保证确定性
  fs.rmSync(configFile, { force: true })
  process.env.HUB_EMBEDDING = 'ollama'
  process.env.HUB_EMBEDDING_MODEL = 'nomic-embed-text'
  const s = getEmbeddingSettings()
  assert.equal(s.provider, 'ollama')
  assert.equal(s.model, 'nomic-embed-text')
  assert.equal(s.url, 'http://127.0.0.1:11434')

  process.env.HUB_EMBEDDING = 'weird-value'
  assert.equal(getEmbeddingSettings().provider, 'off')

  delete process.env.HUB_EMBEDDING
  delete process.env.HUB_EMBEDDING_MODEL
  assert.equal(getEmbeddingSettings().provider, 'off')
})

test('保存后文件持久化且优先于环境变量；apiKey 留空=不修改', () => {
  process.env.HUB_EMBEDDING = 'ollama' // 文件应压过 env
  const saved = saveEmbeddingSettings({ provider: 'openai', url: 'https://api.siliconflow.cn/v1/', model: 'BAAI/bge-m3', apiKey: 'sk-secret-1234' })
  assert.equal(saved.provider, 'openai')
  assert.equal(saved.url, 'https://api.siliconflow.cn/v1')
  assert.ok(fs.existsSync(configFile), '配置文件应写入 HUB_HOME')

  const loaded = getEmbeddingSettings()
  assert.equal(loaded.provider, 'openai')
  assert.equal(loaded.apiKey, 'sk-secret-1234')

  // 留空保存不抹 key
  const kept = saveEmbeddingSettings({ provider: 'openai', apiKey: '' })
  assert.equal(kept.apiKey, 'sk-secret-1234')

  delete process.env.HUB_EMBEDDING
})

test('maskEmbeddingApiKey：掩码回显，不泄漏原文', () => {
  assert.equal(maskEmbeddingApiKey('sk-secret-1234'), 'sk-s••••••••1234')
  assert.equal(maskEmbeddingApiKey(''), '')
})

test('PUT /api/settings/embedding：白名单与 http(s) 校验，成功保存且响应不含原文 key', async () => {
  // 复位到无 key 状态（前面的测试会造 key；留空保存现在会正确保留它）
  saveEmbeddingSettings({ provider: 'off' }, { clearApiKey: true })
  // 最小 event 桩直接调用路由 handler（对齐 put-route.test.ts 模式）
  const g = globalThis as unknown as Record<string, unknown>
  g.defineEventHandler = (fn: unknown) => fn
  g.createError = (input: { statusCode?: number, message?: string, statusMessage?: string }) => {
    const err = new Error(input.message || input.statusMessage || 'error') as Error & { statusCode?: number }
    err.statusCode = input.statusCode
    return err
  }
  let currentBody: unknown = {}
  g.readBody = async () => currentBody
  const validate = await import('../../server/utils/validate')
  g.optionalString = validate.optionalString
  g.readJsonBody = validate.readJsonBody

  type PutHandler = (event: unknown) => Promise<{ success: boolean, data: { provider: string, url: string, model: string, hasKey: boolean, apiKeyMasked: string } }>
  const route = await import('../../server/api/settings/embedding.put')
  const handler = route.default as unknown as PutHandler

  currentBody = { provider: 'not-a-provider' }
  await assert.rejects(async () => {
    await handler({})
  }, (err: Error & { statusCode?: number }) => {
    assert.equal(err.statusCode, 400)
    return true
  })

  currentBody = { provider: 'openai', url: 'ftp://x' }
  await assert.rejects(async () => {
    await handler({})
  }, (err: Error & { statusCode?: number }) => {
    assert.equal(err.statusCode, 400)
    return true
  })

  currentBody = { provider: 'openai', url: 'https://api.example.com/v1', model: 'text-embedding-3-small' }
  const res = await handler({})
  assert.equal(res.success, true)
  assert.equal(res.data.provider, 'openai')
  assert.equal(res.data.model, 'text-embedding-3-small')
  assert.equal(res.data.hasKey, false, '未传 key 不应误报已配置')
  assert.equal(JSON.stringify(res.data).includes('sk-secret'), false, '响应不得包含原文 apiKey')

  // N2：provider=off 时 url 没有端点语义，非法 url 不再 400（评审修复回归）
  currentBody = { provider: 'off', url: 'ftp://x' }
  const offRes = await handler({})
  assert.equal(offRes.success, true)
  assert.equal(offRes.data.provider, 'off')
})

test('clearApiKey=true 显式清除已存 key；文件权限收敛到 0600（评审 C2/N4）', async () => {
  // 先存一个 key
  saveEmbeddingSettings({ provider: 'openai', url: 'https://api.example.com/v1', model: 'm', apiKey: 'sk-tobecleared-5678' })
  const g = globalThis as unknown as Record<string, unknown>
  g.defineEventHandler = (fn: unknown) => fn
  g.createError = (input: { statusCode?: number, message?: string, statusMessage?: string }) => {
    const err = new Error(input.message || input.statusMessage || 'error') as Error & { statusCode?: number }
    err.statusCode = input.statusCode
    return err
  }
  let currentBody: unknown = {}
  g.readBody = async () => currentBody
  const validate = await import('../../server/utils/validate')
  g.optionalString = validate.optionalString
  g.readJsonBody = validate.readJsonBody

  type PutHandler = (event: unknown) => Promise<{ success: boolean, data: { hasKey: boolean } }>
  const route = await import('../../server/api/settings/embedding.put')
  const handler = route.default as unknown as PutHandler

  // 留空保存 = 不修改（已有行为回归）
  currentBody = { provider: 'openai', url: 'https://api.example.com/v1', model: 'm' }
  const kept = await handler({})
  assert.equal(kept.data.hasKey, true, '留空 key 应保持不变')

  // clearApiKey=true = 显式清除
  currentBody = { provider: 'openai', url: 'https://api.example.com/v1', model: 'm', clearApiKey: true }
  const cleared = await handler({})
  assert.equal(cleared.data.hasKey, false, 'clearApiKey 应清除已存 key')
  const after = getEmbeddingSettings()
  assert.equal(after.apiKey, '')

  // N4：写盘后文件权限收敛到属主 600
  const filePath = path.resolve('.test-hub/embedding-config/embedding-provider.json')
  const mode = fs.statSync(filePath).mode & 0o777
  assert.equal(mode, 0o600, `配置文件权限应为 600，实际 ${mode.toString(8)}`)
})

test('provider=off 时 embedText 快速返回 null；死端点静默降级不抛穿', async () => {
  const { embedText } = await import('../../server/utils/memory-embedding')

  saveEmbeddingSettings({ provider: 'off' })
  assert.equal(await embedText('hello'), null, 'off 应直接返 null')

  saveEmbeddingSettings({ provider: 'ollama', url: 'http://127.0.0.1:1', model: 'bge-m3' })
  const res = await embedText('hello')
  assert.equal(res, null, '端点不可达应静默返 null（词面兜底）')
})

test('testEmbeddingConnection：off 抛错带指引，死端点抛错（供测试端点回显）', async () => {
  const { testEmbeddingConnection } = await import('../../server/utils/memory-embedding')

  await assert.rejects(
    async () => { await testEmbeddingConnection({ provider: 'off', url: '', model: 'bge-m3' }) },
    /provider 为 off/
  )
  await assert.rejects(
    async () => { await testEmbeddingConnection({ provider: 'ollama', url: 'http://127.0.0.1:1', model: 'bge-m3' }) }
  )
})

test('getEmbeddingVectorStatus：数据驱动重嵌建议（评审 C3）', async () => {
  const { getEmbeddingVectorStatus } = await import('../../server/utils/embedding-config')
  const { memoryService } = await import('../../server/utils/memory-service')

  // 造 2 条记忆（provider=off 保存，不产向量）
  saveEmbeddingSettings({ provider: 'off' })
  for (let i = 0; i < 2; i++) {
    await memoryService.saveMemory({
      title: `向量状态测试 ${i}-${Date.now()}`,
      content: `建议标记测试正文 ${i}`,
      type: 'Gotcha',
      summary: `状态摘要 ${i}`
    })
  }

  // off：不建议（没有语义向量可言）
  const offStatus = getEmbeddingVectorStatus()
  assert.equal(offStatus.suggestReembed, false)

  // 非 off 且当前模型 0 向量 → 建议
  saveEmbeddingSettings({ provider: 'ollama', url: 'http://127.0.0.1:11434', model: 'status-test-model' })
  const suggest = getEmbeddingVectorStatus()
  assert.equal(suggest.memories >= 2, true)
  assert.equal(suggest.matchedVectors, 0)
  assert.equal(suggest.suggestReembed, true)
})
