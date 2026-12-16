export default defineEventHandler((event) => {
  const query = getQuery(event)
  const cli = query.cli as string | undefined
  const search = (query.q as string || '').toLowerCase().trim()
  const tagFilter = (query.tag as string || '').toLowerCase().trim()
  // 服务端分页参数：page/pageSize 二选一传 offset；显式传参才启用，保持旧调用方兼容
  // ⚠️ pageSize 的 0 哨兵表示「未传」：钳位必须先判哨兵再限界，
  // 若写成 Math.min(200, Math.max(1, 0)) 会把未传参数强制成 1，
  // 导致所有不带 pageSize 的旧调用方只能拿到 1 条会话（真实事故，勿回退）。
  const page = Math.max(1, parseInt(String(query.page || '1'), 10) || 1)
  const parsedPageSize = parseInt(String(query.pageSize || '0'), 10)
  const pageSize = Number.isFinite(parsedPageSize) && parsedPageSize > 0 ? Math.min(200, parsedPageSize) : 0
  const offsetParam = Math.max(0, parseInt(String(query.offset || '0'), 10) || 0)
  const paged = pageSize > 0
  const offset = paged ? (page - 1) * pageSize : offsetParam

  // 优先使用缓存
  if (cacheService.isAvailable()) {
    // 列表入口显式封顶，防止会话总量增长后响应体无界膨胀；
    // total 由独立 COUNT 查询给出，不受截断影响。
    const listLimit = paged ? pageSize : 2000
    let list = cacheService.getCachedSessions(cli, search || undefined, { limit: listLimit, offset })
    const totalCount = cacheService.countCachedSessions(cli, search || undefined)

    // 按标签过滤：标签是 extra 中的 JSON 数组，只能在应用层过滤。
    // 已知限制：标签过滤作用于截断后的窗口，超 limit 条命中时尾部会话不参与过滤。
    if (tagFilter) {
      list = list.filter((item) => {
        const tags = (item.extra?.tags as string[] | undefined) || []
        return tags.includes(tagFilter)
      })
    }

    try {
      tagService.mergeTagsToSessions(list)
    } catch {
      // ignore tag merge failures
    }
    try {
      markDiagnosedSessions(list)
    } catch {
      // ignore diagnosis marker failures
    }

    return {
      success: true,
      // 标签过滤无法用 SQL 精确计数，total 退回到窗口内过滤后的数量
      total: tagFilter ? list.length : totalCount,
      data: list,
      source: 'cache',
      truncated: tagFilter ? false : offset + list.length < totalCount,
      ...(paged ? { page, pageSize, offset } : {})
    }
  }

  // 回退到直接读取 Adapter
  let list = getAllSessions(cli)
  if (cacheService.isAvailable()) {
    const deletedSet = cacheService.getDeletedSessionIds(cli)
    if (deletedSet.size > 0) {
      list = list.filter(item => !deletedSet.has(`${item.cli}:${item.id}`))
    }
  }

  // 回退模式下如果指定了标签过滤，不支持直接返回空
  if (tagFilter) {
    return { success: true, total: 0, data: [], source: 'direct', note: 'tag_filter_not_supported_in_fallback' }
  }

  if (search) {
    list = list.filter(item =>
      item.title.toLowerCase().includes(search)
      || item.cwd.toLowerCase().includes(search)
      || item.id.toLowerCase().includes(search)
      || (item.model && item.model.toLowerCase().includes(search))
    )
    // Merge tags from cache
    try {
      tagService.mergeTagsToSessions(list)
    } catch {
      // ignore tag merge failures
    }
  }

  try {
    tagService.mergeTagsToSessions(list)
  } catch {
    // ignore tag merge failures
  }
  try {
    markDiagnosedSessions(list)
  } catch {
    // ignore diagnosis marker failures
  }

  // 回退模式同样支持分页：在内存中切片
  if (paged) {
    const totalCount = list.length
    const pagedList = list.slice(offset, offset + pageSize)
    return {
      success: true,
      total: totalCount,
      data: pagedList,
      source: 'direct',
      truncated: offset + pagedList.length < totalCount,
      page, pageSize, offset
    }
  }

  // offset-only（不带 pageSize）同样生效：纯跳过前 N 条，窗口仍 2000 封顶
  const fallbackTotal = list.length
  if (offsetParam > 0) list = list.slice(offsetParam)

  return {
    success: true,
    total: fallbackTotal,
    data: list,
    source: 'direct',
    truncated: offsetParam + list.length < fallbackTotal
  }
})
