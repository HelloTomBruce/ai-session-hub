import { memoryService } from '../../utils/memory-service'
import { parseMemoryInput } from '../../utils/memory-input'
import type { MemoryGraphItem } from '../../utils/memory-types'

export default defineEventHandler(async (event) => {
  const raw = await readJsonBody<Partial<MemoryGraphItem>>(event)

  const input = parseMemoryInput(raw)

  try {
    const result = await memoryService.saveMemoryWithDedup(
      input,
      raw.sourceMeta?.sessionId
        ? { sessionId: raw.sourceMeta.sessionId, platform: raw.sourceMeta.platform || '' }
        : undefined
    )

    return {
      success: true,
      item: result.item,
      dedup: result.dedup
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw createError({
      statusCode: 500,
      statusMessage: `保存记忆失败: ${message}`
    })
  }
})
