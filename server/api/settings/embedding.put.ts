import { saveEmbeddingSettings, maskEmbeddingApiKey, getEmbeddingSettings, VALID_EMBEDDING_PROVIDERS, type EmbeddingSettings } from '../../utils/embedding-config'

/**
 * 保存 Embedding 设置。
 * 入参走统一校验层：provider 必须在 off/ollama/openai 白名单内；
 * url 必须是 http(s)（仅 provider 非 off 时校验，off 没有端点语义）；
 * apiKey 留空表示「不修改」，clearApiKey=true 表示显式清除已存 key。
 */
export default defineEventHandler(async (event) => {
  const body = await readJsonBody(event)

  const provider = optionalString(body.provider, {
    field: 'provider',
    max: 20,
    oneOf: VALID_EMBEDDING_PROVIDERS
  }) as EmbeddingSettings['provider'] | undefined

  // url 合法性按「保存后生效的 provider」判断：显式 provider 优先，缺省沿用已存值
  const stored = getEmbeddingSettings()
  const effectiveProvider = provider ?? stored.provider

  const url = optionalString(body.url, { field: 'url', max: 500 })
  if (effectiveProvider !== 'off' && url && !/^https?:\/\//i.test(url)) {
    throw createError({ statusCode: 400, message: 'url 必须以 http:// 或 https:// 开头' })
  }

  const clearApiKey = body.clearApiKey === true

  const saved = saveEmbeddingSettings({
    provider,
    url,
    model: optionalString(body.model, { field: 'model', max: 200 }),
    apiKey: optionalString(body.apiKey, { field: 'apiKey', max: 500 })
  }, { clearApiKey })

  return {
    success: true,
    data: {
      provider: saved.provider,
      url: saved.url,
      model: saved.model,
      apiKeyMasked: maskEmbeddingApiKey(saved.apiKey),
      hasKey: Boolean(saved.apiKey)
    }
  }
})
