import { getVaultItem, listVaultItems, vaultItemsToMarkdown } from '../../utils/knowledge-migration'

export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const idsParam = query.ids ? String(query.ids).split(',') : undefined
  const type = query.type ? String(query.type) : undefined

  // TASK-010：数据源切到记忆图谱（按类型过滤金库四类型）
  let selected
  if (idsParam) {
    // 按 ids 导出：逐个走金库门面（带四类型校验），避免从列表切片后过滤丢失旧条目
    const found = await Promise.all(idsParam.map(id => getVaultItem(id)))
    selected = found.filter((item): item is NonNullable<typeof item> => item !== null)
  } else {
    const { items } = await listVaultItems({ type, limit: Number.MAX_SAFE_INTEGER })
    selected = items
  }
  const markdown = vaultItemsToMarkdown(selected)

  setResponseHeader(event, 'Content-Type', 'text/markdown; charset=utf-8')
  setResponseHeader(event, 'Content-Disposition', 'attachment; filename="knowledge-vault-export.md"')

  return markdown
})
