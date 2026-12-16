import type { MemoryGraphItem } from './memory-types'

/**
 * 记忆写入入参校验（POST /api/memory 与 PUT /api/memory/:id 共用）。
 * 只做形状与边界校验；业务字段（实体/溯源）由调用方传入。
 */
export function parseMemoryInput(raw: Partial<MemoryGraphItem>): Partial<MemoryGraphItem> & { title: string, content: string } {
  const title = requireString(raw.title, { field: 'title', min: 1, max: 200 })
  const content = requireString(raw.content, { field: 'content', min: 1, max: 100_000 })
  const type = optionalString(raw.type, { field: 'type', max: 40 })
  const summary = optionalString(raw.summary, { field: 'summary', max: 2_000 })
  const tags = raw.tags === undefined ? undefined : requireStringArray(raw.tags, { field: 'tags', max: 40, maxItems: 20 })

  return {
    ...raw,
    title,
    content,
    ...(type ? { type } : {}),
    ...(summary ? { summary } : {}),
    ...(tags ? { tags } : {})
  }
}
