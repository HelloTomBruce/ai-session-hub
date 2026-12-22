import { typeService } from '../../../utils/type-service'

export default defineEventHandler(async () => {
  try {
    return { success: true, data: typeService.listTypes() }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : '读取类型列表失败'
    throw createError({ statusCode: 500, statusMessage: message })
  }
})
