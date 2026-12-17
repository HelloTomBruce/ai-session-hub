import { getEmbeddingSettings, getEmbeddingVectorStatus, maskEmbeddingApiKey, defaultEmbeddingUrlFor } from '../../utils/embedding-config'

/**
 * 读取 Embedding 设置（记忆召回语义向量）。
 * apiKey 只回掩码不回原文；suggestReembed 为数据驱动判定——
 * 当前模型匹配的向量数 < 记忆总数时为 true（换模型/部分重嵌失败/首次启用）。
 */
export default defineEventHandler(() => {
  const settings = getEmbeddingSettings()
  const vectorStatus = getEmbeddingVectorStatus()
  return {
    success: true,
    data: {
      provider: settings.provider,
      url: settings.url,
      model: settings.model,
      apiKeyMasked: maskEmbeddingApiKey(settings.apiKey),
      hasKey: Boolean(settings.apiKey),
      suggestReembed: vectorStatus.suggestReembed,
      vectorStatus: {
        memories: vectorStatus.memories,
        matchedVectors: vectorStatus.matchedVectors
      }
    },
    defaultUrls: {
      ollama: defaultEmbeddingUrlFor('ollama'),
      openai: defaultEmbeddingUrlFor('openai')
    }
  }
})
