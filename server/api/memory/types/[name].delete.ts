import { typeService } from '../../../utils/type-service'

/** 删除自定义记忆类型：预设不可删；仍有记忆引用时拒绝（走 merge 归并）。 */
export default defineEventHandler(async (event) => {
  const name = getRouterParam(event, 'name')
  if (!name) throw createError({ statusCode: 400, statusMessage: '缺少类型名' })

  const result = typeService.deleteType(name)
  if (!result.ok) {
    throw createError({ statusCode: 400, statusMessage: result.reason })
  }
  return { success: true }
})
