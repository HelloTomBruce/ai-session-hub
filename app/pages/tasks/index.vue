<script setup lang="ts">
interface TaskItem {
  id: string
  title: string
  status: string
  workspacePath?: string
  priority: string
  tags?: string[]
  updatedAt: string
  claim?: { owner: string, leaseUntil: string }
  approvals?: Array<{ id: string, status: string }>
}

const statusFilter = ref('all')
const searchQuery = ref('')
const selectedTask = ref<{ id: string, workspacePath: string } | null>(null)

const PAGE_SIZE = 50
const page = ref(0)
watch([statusFilter, searchQuery], () => {
  page.value = 0
})

const statusOptions = [
  { label: '全部', value: 'all' },
  { label: '待办', value: 'todo' },
  { label: '进行中', value: 'in_progress' },
  { label: '审查', value: 'review' },
  { label: '阻塞', value: 'blocked' },
  { label: '完成', value: 'done' }
]

const { data: res, refresh: refreshList } = await useFetch<{
  success: boolean
  tasks: TaskItem[]
  total: number
  matched: number
  limit: number | null
  offset: number
  hasMore: boolean
}>('/api/tasks', {
  query: computed(() => ({
    ...(statusFilter.value !== 'all' ? { status: statusFilter.value } : {}),
    ...(searchQuery.value.trim() ? { search: searchQuery.value.trim() } : {}),
    includeArchived: 'false',
    limit: PAGE_SIZE,
    offset: page.value * PAGE_SIZE
  }))
})

const rawFetch = $fetch as unknown as (url: string, opts: Record<string, unknown>) => Promise<unknown>
const tasks = computed(() => res.value?.tasks ?? [])
const matched = computed(() => res.value?.matched ?? 0)
const pageCount = computed(() => Math.max(1, Math.ceil(matched.value / PAGE_SIZE)))

function handleCardAction(action: 'open' | 'edit' | 'delete', t: TaskItem) {
  if (!t.workspacePath) return
  if (action === 'delete') {
    useToast().add({ title: '确认删除？', description: `点击确认删除 ${t.id}`, color: 'warning', actions: [
      { label: '确认删除', color: 'error', onClick: async () => {
        try {
          await rawFetch(`/api/tasks/${t.id}`, { method: 'DELETE', query: { workspacePath: t.workspacePath } })
          refreshList()
        } catch (e) {
          useToast().add({ title: '删除失败', description: String(e), color: 'error' })
        }
      } },
      { label: '取消', color: 'neutral' }
    ] })
  } else {
    selectedTask.value = { id: t.id, workspacePath: t.workspacePath }
  }
}
</script>

<template>
  <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
    <div class="flex items-center gap-3 mb-6">
      <div class="w-10 h-10 rounded-xl bg-blue-500/10 dark:bg-blue-500/20 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
        <UIcon
          name="i-lucide-square-kanban"
          class="w-5 h-5"
        />
      </div>
      <div>
        <div class="flex items-center gap-2">
          <h1 class="text-xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
            任务
          </h1>
          <span class="text-xs px-2 py-0.5 rounded-full font-mono font-medium bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
            Global Task Board
          </span>
        </div>
        <p class="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
          跨项目、跨工具的全局任务看板——所有接入 session-hub 的 agent 共享
        </p>
      </div>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800/80 rounded-xl mb-4 shadow-xs">
      <UInput
        v-model="searchQuery"
        icon="i-lucide-search"
        placeholder="搜索任务（标题/描述/结论/决策…）"
        class="w-72"
        size="sm"
      />
      <USelect
        v-model="statusFilter"
        :items="statusOptions"
        size="sm"
        class="w-32"
      />
      <span class="text-xs text-zinc-400">{{ matched }} 个匹配</span>
    </div>

    <div
      v-if="tasks.length === 0"
      class="text-center text-sm text-zinc-400 py-16 bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200/80 dark:border-zinc-800/80"
    >
      没有匹配的任务——在任何接入的 agent 里用 workspace_task 工具创建即可
    </div>
    <div
      v-else
      class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3"
    >
      <TasksTaskCard
        v-for="t in tasks"
        :key="t.id + t.updatedAt"
        :task="{ ...t, workspacePath: t.workspacePath }"
        @open="handleCardAction('open', t)"
        @edit="handleCardAction('edit', t)"
        @delete="handleCardAction('delete', t)"
      />
    </div>

    <div
      v-if="pageCount > 1"
      class="flex items-center justify-between mt-4 px-4 py-2.5 bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800/80 rounded-xl shadow-xs"
    >
      <span class="text-xs text-zinc-500 dark:text-zinc-400">
        第 {{ page * PAGE_SIZE + 1 }}–{{ page * PAGE_SIZE + tasks.length }} 条 / 共 {{ matched }} 条
      </span>
      <div class="flex items-center gap-2">
        <span class="text-xs text-zinc-400 font-mono">{{ page + 1 }} / {{ pageCount }}</span>
        <UButton
          icon="i-lucide-chevron-left"
          color="neutral"
          size="xs"
          variant="outline"
          :disabled="page === 0"
          @click="page--"
        />
        <UButton
          icon="i-lucide-chevron-right"
          color="neutral"
          size="xs"
          variant="outline"
          :disabled="page >= pageCount - 1"
          @click="page++"
        />
      </div>
    </div>

    <TasksTaskDetailDrawer
      :task-id="selectedTask?.id ?? null"
      :workspace-path="selectedTask?.workspacePath ?? ''"
      @close="selectedTask = null"
      @changed="refreshList()"
    />
  </div>
</template>
