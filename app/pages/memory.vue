<script setup lang="ts">
import type { MemoryGraphItem, GraphVisualizationData } from '../../server/utils/memory-types'
import { TYPE_COLOR_TEXT } from '~/utils/memory-ui'

const viewMode = ref<'cards' | 'graph'>('cards')
const selectedType = ref('all')
const searchQuery = ref('')
const selectedProject = ref('all')

// 项目筛选下拉项（USelect 受控组件，统一弹层样式）
const projectOptions = computed(() => [
  { label: '所有项目', value: 'all' },
  ...allProjects.value.map(p => ({ label: p, value: p }))
])

const isDetailOpen = ref(false)
const currentItem = ref<MemoryGraphItem | null>(null)
const isCreateOpen = ref(false)

const toast = useToast()
const { confirm } = useConfirm()

// 获取记忆列表
const { data: memoryData, refresh: refreshList } = await useFetch('/api/memory', {
  query: computed(() => ({
    type: selectedType.value !== 'all' ? selectedType.value : undefined,
    project: selectedProject.value !== 'all' ? selectedProject.value : undefined,
    search: searchQuery.value.trim() || undefined
  }))
})

// 获取拓扑图谱数据
const { data: graphDataRes, refresh: refreshGraph } = await useFetch('/api/memory/graph', {
  query: computed(() => ({
    type: selectedType.value !== 'all' ? selectedType.value : undefined,
    project: selectedProject.value !== 'all' ? selectedProject.value : undefined
  }))
})

// 获取知识图谱元数据（动态类型与项目列表）
const { data: metaData, refresh: refreshMeta } = await useFetch('/api/memory/meta')

// 记忆类型元数据（预设 + 自定义统一管理，见 type-service / TASK-024）
const { typeMetaMap, types: memoryTypes } = useMemoryTypes()

// 手动创建类型下拉项：全部来自 /api/memory/types（预设 + 自定义统一管理）
const manualTypeOptions = computed(() => memoryTypes.value.map(t => ({ label: t.label, value: t.name })))
const manualTypeMeta = computed(() => typeMetaMap.value[newMemoryForm.value.type || ''])

// 获取自动收割流水线状态
const { data: harvestData, refresh: refreshHarvest } = await useFetch('/api/memory/auto-harvest')
const isHarvesting = ref(false)

async function startAutoHarvest(count = 5) {
  isHarvesting.value = true
  try {
    const res = await $fetch<{ success: boolean, harvested: number, skipped: number, failed: number }>('/api/memory/auto-harvest', {
      method: 'POST',
      body: { limit: count }
    })
    toast.add({
      title: `自动收割完成: 新增沉淀 ${res.harvested} 条, 过滤 ${res.skipped} 条`,
      color: res.harvested > 0 ? 'success' : 'neutral',
      icon: res.harvested > 0 ? 'i-lucide-check-circle-2' : 'i-lucide-info'
    })
    refreshHarvest()
    refreshList()
    refreshGraph()
    refreshMeta()
  } catch (err) {
    toast.add({
      title: '自动收割失败',
      description: err instanceof Error ? err.message : String(err),
      color: 'error'
    })
  } finally {
    isHarvesting.value = false
  }
}

const memories = computed<MemoryGraphItem[]>(() => memoryData.value?.items || [])
const totalCount = computed(() => metaData.value?.data?.total ?? memoryData.value?.total ?? 0)
const graphData = computed<GraphVisualizationData>(() => graphDataRes.value?.data || { nodes: [], edges: [] })

// 统计计算
const adrCount = computed(() => metaData.value?.data?.types?.find(t => t.name === 'ADR')?.count || memories.value.filter(m => m.type === 'ADR').length)
const gotchaCount = computed(() => metaData.value?.data?.types?.find(t => t.name === 'Gotcha')?.count || memories.value.filter(m => m.type === 'Gotcha').length)
const bestPracticeCount = computed(() => metaData.value?.data?.types?.find(t => t.name === 'BestPractice')?.count || memories.value.filter(m => m.type === 'BestPractice').length)

// 提取所有项目
const allProjects = computed(() => {
  const metaProjects = metaData.value?.data?.projects || []
  if (metaProjects.length > 0) {
    return metaProjects.map(p => p.name)
  }
  const pSet = new Set<string>()
  for (const m of memories.value) {
    for (const p of m.projects || []) {
      if (p.name) pSet.add(p.name)
    }
  }
  return Array.from(pSet)
})

// 类型元数据（label/icon）统一来自 /api/memory/types（预设 + 自定义），见 useMemoryTypes

// 动态类型过滤列表（包含预设与数据库中已存在的所有自定义类型）
const typeFilters = computed(() => {
  const dbTypes = metaData.value?.data?.types || []
  const filterList = [
    { label: '全部记忆', value: 'all', icon: 'i-lucide-layers', count: totalCount.value }
  ]

  for (const t of dbTypes) {
    const meta = typeMetaMap.value[t.name]
    filterList.push({
      label: meta?.label || t.name,
      value: t.name,
      icon: meta?.icon || 'i-lucide-tag',
      count: t.count
    })
  }

  return filterList
})

// 演进链（supersededIds / supersededByIds）仅由详情接口填充，列表数据没有；
// 拉取失败时回退列表缓存（无演进链数据但弹窗可用），并保留错误提示，不静默吞掉服务端异常。
async function openDetailById(id: string) {
  try {
    const res = await $fetch<{ success: boolean, item: MemoryGraphItem }>(`/api/memory/${encodeURIComponent(id)}`)
    currentItem.value = res.item
  } catch (err) {
    console.error('[Memory] 加载记忆详情失败:', err)
    toast.add({ title: '加载记忆详情失败，已展示列表缓存数据', color: 'error', icon: 'i-lucide-alert-circle' })
    currentItem.value = memories.value.find(m => m.id === id) || null
  }
  if (currentItem.value) isDetailOpen.value = true
}

/** 演进链节点标题：优先列表缓存，未收录时回落为 id */
function titleOf(id: string): string {
  return memories.value.find(m => m.id === id)?.title || ''
}

// 深链支持：/memory?id=mem_xxx 自动打开详情
onMounted(async () => {
  const id = useRoute().query.id
  if (typeof id !== 'string' || !id) return
  await openDetailById(id)
})

// 拓扑图谱中点击 Memory 节点：按 id 拉取完整内容后打开详情抽屉
function handleGraphNodeClick(id: string) {
  openDetailById(id)
}

const confirmingId = ref<string | null>(null)

/** P2 状态提升：draft → confirmed，进入召回池 */
async function confirmDraft(id: string) {
  confirmingId.value = id
  try {
    await $fetch(`/api/memory/${id}/confirm`, { method: 'POST' })
    toast.add({ title: '已确认提升，该记忆进入召回池', color: 'success', icon: 'i-lucide-shield-check' })
    if (currentItem.value?.id === id) currentItem.value.status = 'confirmed'
    refreshList()
  } catch (err) {
    toast.add({ title: '提升失败', description: err instanceof Error ? err.message : String(err), color: 'error' })
  } finally {
    confirmingId.value = null
  }
}

async function deleteItem(id: string) {
  if (!await confirm({ title: '确定要从记忆图谱中永久删除此条记忆吗？', danger: true, confirmLabel: '删除' })) return
  try {
    await $fetch(`/api/memory/${id}`, { method: 'DELETE' })
    if (currentItem.value?.id === id) {
      isDetailOpen.value = false
    }
    toast.add({ title: '已从 SQLite 记忆库删除该条记忆', color: 'success', icon: 'i-lucide-check-circle-2' })
    refreshList()
    refreshGraph()
    refreshMeta()
  } catch (err) {
    toast.add({ title: `删除失败: ${err instanceof Error ? err.message : String(err)}`, color: 'error', icon: 'i-lucide-alert-triangle' })
  }
}

// 简易手动创建记忆表单
const newMemoryForm = ref<Partial<MemoryGraphItem>>({
  title: '',
  type: 'BestPractice',
  summary: '',
  content: '',
  confidence: 90,
  tags: [],
  projects: [],
  techConcepts: []
})

async function submitManualMemory() {
  if (!newMemoryForm.value.title || !newMemoryForm.value.content) {
    toast.add({ title: '标题与内容不能为空', color: 'error' })
    return
  }
  try {
    await $fetch('/api/memory', {
      method: 'POST',
      body: newMemoryForm.value
    })
    toast.add({ title: '记忆已保存至记忆图谱', color: 'success' })
    isCreateOpen.value = false
    newMemoryForm.value = {
      title: '',
      type: 'BestPractice',
      summary: '',
      content: '',
      confidence: 90,
      tags: [],
      projects: [],
      techConcepts: []
    }
    refreshList()
    refreshGraph()
    refreshMeta()
  } catch (err) {
    toast.add({ title: `保存失败: ${err instanceof Error ? err.message : String(err)}`, color: 'error' })
  }
}
</script>

<template>
  <div class="space-y-6">
    <!-- Header Banner -->
    <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white dark:bg-zinc-900 p-6 rounded-2xl border border-zinc-200/80 dark:border-zinc-800/80 shadow-xs">
      <div>
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-xl bg-violet-500/10 dark:bg-violet-500/20 text-violet-600 dark:text-violet-400 flex items-center justify-center">
            <UIcon
              name="i-lucide-brain"
              class="w-5 h-5"
            />
          </div>
          <div>
            <div class="flex items-center gap-2">
              <h1 class="text-xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
                记忆图谱中心 (Memory Hub)
              </h1>
              <span class="text-xs px-2 py-0.5 rounded-full font-mono font-medium bg-violet-100 dark:bg-violet-950/60 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800">
                Memory Graph (SQLite)
              </span>
            </div>
            <p class="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              从日常会话中沉淀出的高复用架构决策、排坑避坑与技术拓扑，解耦会话独立存续并支持 MCP 智能召回
            </p>
          </div>
        </div>
      </div>

      <div class="flex items-center gap-2">
        <div class="flex items-center bg-zinc-100 dark:bg-zinc-800 p-0.5 rounded-lg border border-zinc-200/80 dark:border-zinc-700/80">
          <button
            class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer"
            :class="viewMode === 'cards' ? 'bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 shadow-xs' : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'"
            @click="viewMode = 'cards'"
          >
            <UIcon
              name="i-lucide-layout-grid"
              class="w-3.5 h-3.5 inline-block mr-1"
            />
            卡片视图
          </button>
          <button
            class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer"
            :class="viewMode === 'graph' ? 'bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 shadow-xs' : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'"
            @click="viewMode = 'graph'"
          >
            <UIcon
              name="i-lucide-share-2"
              class="w-3.5 h-3.5 inline-block mr-1"
            />
            拓扑图谱
          </button>
        </div>

        <UButton
          color="neutral"
          variant="solid"
          icon="i-lucide-sparkles"
          size="sm"
          :loading="isHarvesting"
          class="cursor-pointer"
          @click="startAutoHarvest(5)"
        >
          自动收割
        </UButton>

        <UButton
          color="neutral"
          variant="outline"
          icon="i-lucide-plus"
          size="sm"
          class="cursor-pointer"
          @click="isCreateOpen = true"
        >
          手动新增
        </UButton>
      </div>
    </div>

    <!-- Auto-Harvest Status Ribbon -->
    <div
      v-if="harvestData"
      class="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800/80 rounded-xl text-xs shadow-xs"
    >
      <div class="flex items-center gap-2 text-zinc-700 dark:text-zinc-300">
        <div class="w-5 h-5 rounded-md bg-violet-500/10 dark:bg-violet-500/20 text-violet-600 dark:text-violet-400 flex items-center justify-center shrink-0">
          <UIcon
            name="i-lucide-sparkles"
            class="w-3.5 h-3.5"
          />
        </div>
        <span class="font-medium text-zinc-900 dark:text-zinc-100">自动收割中枢：</span>
        <span class="text-zinc-500 dark:text-zinc-400">
          已从会话提炼 <b class="font-mono text-zinc-900 dark:text-zinc-100">{{ harvestData.harvestedCount }}</b> 条经验，过滤低质 <b class="font-mono text-zinc-600 dark:text-zinc-300">{{ harvestData.skippedCount }}</b> 条，待处理候选 <b class="font-mono text-zinc-600 dark:text-zinc-300">{{ harvestData.pendingCount }}</b> 条
        </span>
      </div>
      <div class="flex items-center gap-2">
        <UButton
          color="neutral"
          variant="outline"
          size="xs"
          icon="i-lucide-play"
          :loading="isHarvesting"
          class="cursor-pointer"
          @click="startAutoHarvest(5)"
        >
          收割下一批 (5条)
        </UButton>
      </div>
    </div>

    <!-- Stats Bar -->
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
      <div class="bg-white dark:bg-zinc-900 p-4 rounded-xl border border-zinc-200/80 dark:border-zinc-800/80">
        <div class="text-xs text-zinc-500 dark:text-zinc-400 font-medium">
          总沉淀记忆
        </div>
        <div class="text-2xl font-bold font-mono text-zinc-900 dark:text-zinc-100 mt-1">
          {{ totalCount }}
        </div>
      </div>
      <div class="bg-white dark:bg-zinc-900 p-4 rounded-xl border border-zinc-200/80 dark:border-zinc-800/80">
        <div class="text-xs text-blue-500 font-medium flex items-center gap-1">
          <UIcon
            name="i-lucide-shield-check"
            class="w-3.5 h-3.5"
          />
          <span>架构决策 (ADR)</span>
        </div>
        <div class="text-2xl font-bold font-mono text-blue-600 dark:text-blue-400 mt-1">
          {{ adrCount }}
        </div>
      </div>
      <div class="bg-white dark:bg-zinc-900 p-4 rounded-xl border border-zinc-200/80 dark:border-zinc-800/80">
        <div class="text-xs text-amber-500 font-medium flex items-center gap-1">
          <UIcon
            name="i-lucide-alert-triangle"
            class="w-3.5 h-3.5"
          />
          <span>避坑指南 (Gotcha)</span>
        </div>
        <div class="text-2xl font-bold font-mono text-amber-600 dark:text-amber-400 mt-1">
          {{ gotchaCount }}
        </div>
      </div>
      <div class="bg-white dark:bg-zinc-900 p-4 rounded-xl border border-zinc-200/80 dark:border-zinc-800/80">
        <div class="text-xs text-emerald-500 font-medium flex items-center gap-1">
          <UIcon
            name="i-lucide-award"
            class="w-3.5 h-3.5"
          />
          <span>最佳实践 (BestPractice)</span>
        </div>
        <div class="text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400 mt-1">
          {{ bestPracticeCount }}
        </div>
      </div>
    </div>

    <!-- Filters & Search Toolbar -->
    <div class="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3 bg-white dark:bg-zinc-900 p-3 rounded-xl border border-zinc-200/80 dark:border-zinc-800/80">
      <div class="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0">
        <button
          v-for="filter in typeFilters"
          :key="filter.value"
          class="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
          :class="selectedType === filter.value ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 shadow-xs' : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800'"
          @click="selectedType = filter.value"
        >
          <UIcon
            :name="filter.icon"
            class="w-3.5 h-3.5"
          />
          <span>{{ filter.label }}</span>
          <span
            v-if="typeof filter.count === 'number' && filter.count > 0"
            class="ml-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-mono"
            :class="selectedType === filter.value ? 'bg-white/20 text-white dark:bg-zinc-900/40 dark:text-zinc-900' : 'bg-zinc-200 dark:bg-zinc-700 text-zinc-600 dark:text-zinc-300'"
          >
            {{ filter.count }}
          </span>
        </button>
      </div>

      <div class="flex items-center gap-2">
        <!-- Project Filter Dropdown if projects exist -->
        <USelect
          v-if="allProjects.length > 0"
          v-model="selectedProject"
          :items="projectOptions"
          size="xs"
          class="w-44 font-mono text-xs"
        />

        <div class="relative w-full md:w-64">
          <UInput
            v-model="searchQuery"
            placeholder="搜索记忆、技术栈、问题..."
            icon="i-lucide-search"
            size="sm"
            class="w-full text-xs"
          />
        </div>
      </div>
    </div>

    <!-- Main View 1: Card List View -->
    <div v-if="viewMode === 'cards'">
      <div
        v-if="memories.length === 0"
        class="text-center py-16 bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200/80 dark:border-zinc-800/80 space-y-3"
      >
        <div class="w-12 h-12 mx-auto rounded-2xl bg-zinc-100 dark:bg-zinc-800 text-zinc-400 flex items-center justify-center">
          <UIcon
            name="i-lucide-brain"
            class="w-6 h-6"
          />
        </div>
        <h3 class="text-sm font-semibold text-zinc-800 dark:text-zinc-200">
          暂无符合条件的记忆记录
        </h3>
        <p class="text-xs text-zinc-400 max-w-sm mx-auto">
          进入任意会话详情页，点击右上角「提炼记忆」，即可由 AI 自动泛化沉淀架构决策与避坑指南。
        </p>
      </div>

      <div
        v-else
        class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4"
      >
        <MemoryCard
          v-for="item in memories"
          :key="item.id"
          :item="item"
          @open="openDetailById"
        />
      </div>
    </div>

    <!-- Main View 2: Graph Topology View -->
    <div
      v-else
      class="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200/80 dark:border-zinc-800/80 p-6 min-h-[500px] flex flex-col items-center justify-center"
    >
      <div class="w-full h-full space-y-4">
        <div class="flex items-center justify-end">
          <span class="text-xs font-mono text-zinc-400">
            {{ graphData.nodes.length }} 节点 • {{ graphData.edges.length }} 拓扑关系
          </span>
        </div>

        <!-- 拓扑图谱：力导向渲染（节点可拖拽 / 滚轮缩放，点击 Memory 节点查看详情） -->
        <div class="relative w-full h-[78vh] min-h-[640px] bg-zinc-50 dark:bg-zinc-950/60 rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 overflow-hidden">
          <ClientOnly>
            <MemoryGraphChart
              :data="graphData"
              class="w-full h-full"
              @node-click="handleGraphNodeClick"
            />
            <template #fallback>
              <div class="w-full h-full flex items-center justify-center text-xs text-zinc-400">
                拓扑图谱加载中…
              </div>
            </template>
          </ClientOnly>
        </div>
      </div>
    </div>

    <!-- Detail Drawer / Modal -->
    <MemoryDetailModal
      :item="currentItem"
      :open="isDetailOpen"
      :confirming-id="confirmingId"
      :resolve-title="titleOf"
      @update:open="isDetailOpen = $event"
      @jump="openDetailById"
      @delete="deleteItem"
      @confirm="confirmDraft"
    />

    <!-- Manual Create Memory Modal -->
    <UModal
      :open="isCreateOpen"
      class="max-w-2xl"
      :ui="{ content: 'max-w-2xl sm:max-w-2xl' }"
      @update:open="isCreateOpen = $event"
    >
      <template #content>
        <div class="p-6 space-y-5">
          <div class="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 pb-3">
            <div class="flex items-center gap-2.5">
              <div class="w-8 h-8 rounded-lg bg-emerald-500/10 dark:bg-emerald-500/20 text-emerald-500 flex items-center justify-center">
                <UIcon
                  name="i-lucide-plus-circle"
                  class="w-4 h-4"
                />
              </div>
              <div>
                <h3 class="text-base font-bold text-zinc-900 dark:text-zinc-100">
                  手动新增经验记忆
                </h3>
                <p class="text-[11px] text-zinc-400 mt-0.5">
                  存入记忆图谱 · {{ manualTypeOptions.length }} 个可用类型（设置 → 记忆类型 可管理）
                </p>
              </div>
            </div>
            <UButton
              color="neutral"
              variant="ghost"
              icon="i-lucide-x"
              size="sm"
              @click="isCreateOpen = false"
            />
          </div>

          <div class="space-y-4 text-xs">
            <div class="space-y-1.5">
              <label class="flex items-center gap-1.5 font-medium text-zinc-600 dark:text-zinc-300">
                <UIcon
                  name="i-lucide-type"
                  class="w-3.5 h-3.5 text-zinc-400"
                />记忆标题
                <span class="text-red-500">*</span>
              </label>
              <UInput
                v-model="newMemoryForm.title"
                placeholder="例如：Nuxt 3 中 SQLite 存储集成规范"
                class="w-full"
              />
            </div>

            <div class="grid grid-cols-2 gap-4">
              <div class="space-y-1.5">
                <label class="flex items-center gap-1.5 font-medium text-zinc-600 dark:text-zinc-300">
                  <UIcon
                    name="i-lucide-tags"
                    class="w-3.5 h-3.5 text-zinc-400"
                  />类型 (Type)
                </label>
                <USelect
                  v-model="newMemoryForm.type"
                  :items="manualTypeOptions"
                  size="sm"
                  class="w-full"
                />
                <p
                  v-if="manualTypeMeta"
                  class="flex items-center gap-1.5 text-[11px] text-zinc-400 mt-0.5"
                >
                  <UIcon
                    :name="manualTypeMeta.icon"
                    class="w-3 h-3"
                    :class="TYPE_COLOR_TEXT[manualTypeMeta.color] || 'text-zinc-500'"
                  />
                  {{ manualTypeMeta.label }}{{ manualTypeMeta.isPreset ? ' · 预设类型' : ' · 自定义类型' }}
                </p>
              </div>
              <div class="space-y-1.5">
                <label class="flex items-center gap-1.5 font-medium text-zinc-600 dark:text-zinc-300">
                  <UIcon
                    name="i-lucide-align-left"
                    class="w-3.5 h-3.5 text-zinc-400"
                  />一句话摘要
                </label>
                <UInput
                  v-model="newMemoryForm.summary"
                  placeholder="核心要点（可在保存后补充）"
                  class="w-full"
                />
              </div>
            </div>

            <div class="space-y-1.5">
              <label class="flex items-center gap-1.5 font-medium text-zinc-600 dark:text-zinc-300">
                <UIcon
                  name="i-lucide-file-code-2"
                  class="w-3.5 h-3.5 text-zinc-400"
                />详细内容 (Markdown)
                <span class="text-red-500">*</span>
              </label>
              <UTextarea
                v-model="newMemoryForm.content"
                :rows="7"
                placeholder="按 Markdown 分节组织：背景 → 做法 / 方案 → 结果与影响"
                class="w-full font-mono"
              />
            </div>
          </div>

          <div class="flex items-center justify-between pt-3 border-t border-zinc-200 dark:border-zinc-800">
            <span class="text-[10px] text-zinc-400 font-mono">confidence 默认 90 · 可在详情中调整</span>
            <div class="flex gap-2">
              <UButton
                color="neutral"
                variant="outline"
                size="sm"
                @click="isCreateOpen = false"
              >
                取消
              </UButton>
              <UButton
                color="neutral"
                variant="solid"
                size="sm"
                icon="i-lucide-save"
                @click="submitManualMemory"
              >
                存入图库
              </UButton>
            </div>
          </div>
        </div>
      </template>
    </UModal>
  </div>
</template>
