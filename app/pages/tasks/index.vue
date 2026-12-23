<script setup lang="ts">
interface TaskItem {
  id: string
  title: string
  status: string
  workspacePath?: string
  priority: string
  tags?: string[]
  assignee?: string
  dependsOn?: string[]
  updatedAt: string
  claim?: { owner: string, leaseUntil: string }
  conclusions?: Array<{ id: string, summary: string, completedAt: string, source?: string }>
  decisionLog?: Array<{ id: string }>
  approvals?: Array<{ id: string, status: string }>
}

const statusFilter = ref('all')
const searchQuery = ref('')
// 分页（服务端分页，50/页；筛选变化时回第一页）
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

const { data: res, refresh: refreshList } = await useFetch<{ success: boolean, tasks: TaskItem[], total: number, matched: number, limit: number | null, offset: number, hasMore: boolean }>('/api/tasks', {
  query: computed(() => ({
    ...(statusFilter.value !== 'all' ? { status: statusFilter.value } : {}),
    ...(searchQuery.value.trim() ? { search: searchQuery.value.trim() } : {}),
    includeArchived: 'false',
    limit: PAGE_SIZE,
    offset: page.value * PAGE_SIZE
  }))
})
const tasks = computed(() => res.value?.tasks ?? [])
const matched = computed(() => res.value?.matched ?? 0)
const pageCount = computed(() => Math.max(1, Math.ceil(matched.value / PAGE_SIZE)))

const STATUS_META: Record<string, { label: string, class: string }> = {
  todo: { label: '待办', class: 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300' },
  in_progress: { label: '进行中', class: 'bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300' },
  review: { label: '审查', class: 'bg-amber-50 dark:bg-amber-950 text-amber-700 dark:text-amber-300' },
  blocked: { label: '阻塞', class: 'bg-red-50 dark:bg-red-950 text-red-700 dark:text-red-300' },
  done: { label: '完成', class: 'bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300' }
}

const PRIORITY_META: Record<string, string> = { P0: 'text-red-600 dark:text-red-400', P1: 'text-zinc-600 dark:text-zinc-300', P2: 'text-zinc-400 dark:text-zinc-500' }

// 任务详情抽屉
const selectedTask = ref<{ id: string, workspacePath: string } | null>(null)
function openDetail(t: TaskItem & { workspacePath?: string }) {
  if (!t.workspacePath) return
  selectedTask.value = { id: t.id, workspacePath: t.workspacePath }
}

function fmt(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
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
      <span class="text-xs text-zinc-400">{{ tasks.length }} 个任务</span>
    </div>

    <div class="space-y-2">
      <div
        v-for="t in tasks"
        :key="t.id + t.updatedAt"
        class="rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900 px-4 py-3 shadow-xs cursor-pointer hover:border-zinc-400 dark:hover:border-zinc-600 hover:shadow-sm transition-all"
        @click="openDetail(t)"
      >
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="font-mono text-xs text-zinc-400">{{ t.id }}</span>
              <span
                class="px-1.5 py-0.5 rounded text-[11px] font-medium"
                :class="STATUS_META[t.status]?.class"
              >{{ STATUS_META[t.status]?.label ?? t.status }}</span>
              <span
                class="text-[11px] font-semibold"
                :class="PRIORITY_META[t.priority]"
              >{{ t.priority }}</span>
              <span
                v-for="tag in t.tags"
                :key="tag"
                class="text-[11px] text-zinc-400"
              >#{{ tag }}</span>
              <UBadge
                v-if="(t.approvals ?? []).some(a => a.status === 'pending')"
                color="warning"
                variant="subtle"
                size="xs"
              >
                待批红
              </UBadge>
            </div>
            <p class="mt-1 text-sm font-medium text-zinc-900 dark:text-zinc-100">
              {{ t.title }}
            </p>
            <div
              v-if="t.claim"
              class="mt-1 text-[11px] text-zinc-400"
            >
              {{ t.claim.owner }} 认领中 · 租约至 {{ fmt(t.claim.leaseUntil) }}
            </div>
          </div>
          <span class="text-[11px] text-zinc-400 whitespace-nowrap">{{ fmt(t.updatedAt) }}</span>
        </div>
      </div>
      <p
        v-if="tasks.length === 0"
        class="text-center text-sm text-zinc-400 py-16 bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200/80 dark:border-zinc-800/80"
      >
        没有匹配的任务——在任何接入的 agent 里用 workspace_task 工具创建即可
      </p>

      <!-- 分页器（超过一页才出现） -->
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
    </div>

    <TasksTaskDetailDrawer
      :task-id="selectedTask?.id ?? null"
      :workspace-path="selectedTask?.workspacePath ?? ''"
      @close="selectedTask = null"
      @changed="refreshList()"
    />
  </div>
</template>
