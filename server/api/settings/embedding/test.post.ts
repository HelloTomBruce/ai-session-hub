import { getEmbeddingSettings, normalizeEmbeddingSettings, VALID_EMBEDDING_PROVIDERS } from '../../../utils/embedding-config'
import { testEmbeddingConnection } from '../../../utils/memory-embedding'

/**
 * Embedding 连通性自检：用表单当前值试嵌一句话。
 *
 * 设计要点（对齐 llm/test.post.ts）：
 * - 允许请求体覆盖未保存的表单值，用户可以先测再存；apiKey 留空时用已保存的
 * - 校验失败不返回 500：HTTP 200 + ok:false，前端按结果提示
 * - 失败信息只回传首行，避免把整段 HTML 错误页塞进 UI
 */
export default defineEventHandler(async (event) => {
  const body = await readJsonBody(event).catch(() => ({} as Record<string, unknown>))
  const stored = getEmbeddingSettings()

  const provider = (optionalString(body.provider, {
    field: 'provider',
    max: 20,
    oneOf: VALID_EMBEDDING_PROVIDERS
  }) ?? stored.provider) as typeof stored.provider

  const candidate = normalizeEmbeddingSettings({
    provider,
    url: optionalString(body.url, { field: 'url', max: 500 }) || stored.url,
    model: optionalString(body.model, { field: 'model', max: 200 }) || stored.model,
    apiKey: optionalString(body.apiKey, { field: 'apiKey', max: 500 }) || stored.apiKey
  })

  const started = Date.now()
  try {
    const result = await testEmbeddingConnection(candidate)
    return {
      success: true,
      ok: true,
      provider: candidate.provider,
      model: result.model,
      dim: result.dim,
      latencyMs: result.latencyMs
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      success: true,
      ok: false,
      provider: candidate.provider,
      model: candidate.model,
      latencyMs: Date.now() - started,
      error: (message.split('\n')[0] || message).slice(0, 300)
    }
  }
})
