import { memoryService } from '../../utils/memory-service'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: '缺少记忆 ID' })
  }

  // 界面浏览（卡片/图谱点击、深链）不计入召回 engagement 权重；
  // 「使用」语义保留给 MCP get_memory 的真实消费场景（trackUse 默认 true）。
  const item = await memoryService.getMemory(id, { trackUse: false })
  if (!item) {
    throw createError({ statusCode: 404, statusMessage: '未找到指定记忆' })
  }

  return {
    success: true,
    item
  }
})
