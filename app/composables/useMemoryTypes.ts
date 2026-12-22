import type { TypeDef } from '../../server/utils/type-service'

/**
 * 记忆类型元数据（TASK-024）：预设 + 自定义统一从 /api/memory/types 读取，
 * 取代原先散落在 memory.vue / ExtractMemoryModal 里的两份硬编码预设清单。
 */
export function useMemoryTypes() {
  const { data, refresh } = useFetch<{ success: boolean, data: TypeDef[] }>('/api/memory/types', {
    default: () => ({ success: true, data: [] })
  })

  const types = computed<TypeDef[]>(() => data.value?.data || [])

  const typeMetaMap = computed<Record<string, TypeDef>>(() => {
    const map: Record<string, TypeDef> = {}
    for (const t of types.value) map[t.name] = t
    return map
  })

  return { types, typeMetaMap, refresh: refresh as () => Promise<unknown> }
}
