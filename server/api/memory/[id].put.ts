import { memoryService } from '../../utils/memory-service'
import { parseMemoryInput } from '../../utils/memory-input'
import type { MemoryGraphItem } from '../../utils/memory-types'

/**
 * 按 id 原地写入（显式更新入口，绕过 dedup 管线）。
 * 用途：迁移/回填/置信度校准等「按 id 精确更新」脚本——避免被同源会话去重
 * 重定向到同会话的另一条记忆（见 memory-service.saveMemoryWithDedup）。
 * 语义：id 由路径强制指定；不存在则创建；createdAt 保留库内既有值。
 */
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: '缺少记忆 ID' })
  }
  const raw = await readJsonBody<Partial<MemoryGraphItem>>(event)
  const input = parseMemoryInput(raw)

  try {
    const saved = await memoryService.saveMemory({ ...input, id })
    return {
      success: true,
      item: saved,
      dedup: 'updated'
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw createError({
      statusCode: 500,
      statusMessage: `保存记忆失败: ${message}`
    })
  }
})
