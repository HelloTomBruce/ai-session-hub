import { listVaultItems } from '../../utils/knowledge-migration'

export default defineEventHandler(async (event) => {
  const query = getQuery(event)

  const type = query.type ? String(query.type) : undefined
  const tag = query.tag ? String(query.tag) : undefined
  const platform = query.platform ? String(query.platform) : undefined
  const search = query.search ? String(query.search) : undefined
  const limit = query.limit ? parseInt(String(query.limit), 10) : 50
  const offset = query.offset ? parseInt(String(query.offset), 10) : 0

  // TASK-010：数据源切到记忆图谱（金库四类型过滤），遗留 knowledge_vault 表已在 schema v14 退役
  const result = await listVaultItems({
    type,
    tag,
    platform,
    search,
    limit,
    offset
  })

  return {
    success: true,
    data: result.items,
    total: result.total,
    limit,
    offset
  }
})
