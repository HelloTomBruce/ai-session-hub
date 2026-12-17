import { getReembedState, startReembed, cancelReembed } from '../../utils/memory-reembed'

/**
 * 批量重嵌全部记忆向量。
 * - GET   ：查询进度（running/total/done/failed/model/dim/provider）
 * - POST   ：启动重嵌（provider=off 或已有任务进行中返回 409）
 * - DELETE ：请求取消进行中的任务（协作式，循环逐条检查 cancelled）
 */
export default defineEventHandler(async (event) => {
  const method = event.node.req.method || 'GET'

  if (method === 'GET') {
    return { success: true, data: getReembedState() }
  }

  if (method === 'POST') {
    const result = await startReembed()
    if (!result.started) {
      throw createError({ statusCode: 409, message: result.reason || '无法启动重嵌' })
    }
    return { success: true, data: getReembedState() }
  }

  if (method === 'DELETE') {
    const requested = cancelReembed()
    return { success: true, data: { ...getReembedState(), cancelRequested: requested } }
  }

  throw createError({ statusCode: 405, message: '仅支持 GET / POST / DELETE' })
})
