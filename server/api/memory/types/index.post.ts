import { requireString, optionalString } from '../../../utils/validate'
import { typeService } from '../../../utils/type-service'

/**
 * 创建/更新记忆类型元数据（TASK-024）。
 * 已存在（含预设）→ 更新展示字段；不存在 → 新建自定义类型。
 */
export default defineEventHandler(async (event) => {
  const body = await readBody<Record<string, unknown>>(event)
  try {
    const name = requireString(body.name, { field: 'name', min: 1, max: 40 })
    const def = typeService.upsertType({
      name,
      label: optionalString(body.label, { field: 'label', max: 60 }),
      icon: optionalString(body.icon, { field: 'icon', max: 80 }),
      color: optionalString(body.color, { field: 'color', max: 32 })
    })
    return { success: true, data: def }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : '保存类型失败'
    throw createError({ statusCode: 400, statusMessage: message })
  }
})
