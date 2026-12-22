import { requireString } from '../../../utils/validate'
import { typeService } from '../../../utils/type-service'

/**
 * 类型合并（TASK-024）：source 的全部存量记忆归并进 target，随后删除 source 类型定义。
 * 事务内完成；预设类型可作为归并目标，但不可作为被删方（deleteType 内守卫）。
 */
export default defineEventHandler(async (event) => {
  const body = await readBody<Record<string, unknown>>(event)
  try {
    const source = requireString(body.source, { field: 'source', min: 1, max: 40 })
    const target = requireString(body.target, { field: 'target', min: 1, max: 40 })
    const result = typeService.mergeTypes(source, target)
    return { success: true, data: result }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : '类型合并失败'
    throw createError({ statusCode: 400, statusMessage: message })
  }
})
