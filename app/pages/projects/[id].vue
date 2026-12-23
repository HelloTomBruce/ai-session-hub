<script setup lang="ts">
interface TaskItem {
  id: string
  title: string
  description?: string
  status: string
  priority: string
  tags?: string[]
  assignee?: string
  dependsOn?: string[]
  updatedAt: string
  claim?: { owner: string, leaseUntil: string }
  conclusions?: Array<{ id: string, summary: string, deliverables?: string[], insights?: string[], completedAt: string, source?: string }>
  decisionLog?: Array<{ id: string, title: string, rationale: string, actor?: string, supersededBy?: string, decidedAt: string }>
  approvals?: Array<{ id: string, title: string, detail?: string, status: string, options: Array<{ id: string, label: string }> }>
}

interface Overview {
  project: { id: string, name: string, rootPath: string, status: string, description?: string }
  taskSummary: { total: number, todo: number, inProgress: number, review: number, done: number, blocked: number, archived: number }
  pendingApprovals: Array<{ taskId: string, taskTitle: string, approvals: Array<{ id: string, title: string, detail?: string, options: Array<{ id: string, label: string }> }> }>
  recentDecisions: Array<{ taskId: string, taskTitle: string, id: string, title: string, rationale: string, actor?: string, supersededBy?: string, decidedAt: string }>
  recentConclusions: Array<{ taskId: string, taskTitle: string, id: string, summary: string, deliverables?: string[], insights?: string[], completedAt: string, source?: string }>
  sessions: { count: number, recent: Array<{ sessionId: string, platform: string, title: string, updatedAt: string }> }
  recentActivity: Array<{ taskId: string, taskTitle: string, field: string, at: string, from: string, to: string }>
}

const route = useRoute()
const projectId = route.params.id as string
const toast = useToast()
const { confirm } = useConfirm()

const { data: overviewRes, refresh: refreshOverview } = await useFetch<{ success: boolean, overview: Overview }>(`/api/projects/${projectId}/overview`)
const overview = computed(() => overviewRes.value?.overview)

const statusFilter = ref('all')
// 任务 Tab 分页（服务端分页，50/页；筛选变化回第一页）
const PAGE_SIZE = 50
const page = ref(0)
watch(statusFilter, () => {
  page.value = 0
})
const statusOptions = [
  { label: '全部', value: 'all' },
  { label: '待办', value: 'todo' },
  { label: '进行中', value: 'in_progress' },
  { label: '审查', value: 'review' },
  { label: '阻塞', value: 'blocked' },
  { label: '完成', value: 'done' },
  { label: '已归档', value: 'archived' }
]

const { data: tasksRes, refresh: refreshTasks } = await useFetch<{ success: boolean, tasks: TaskItem[], matched: number, hasMore: boolean, limit: number | null, offset: number }>('/api/tasks', {
  query: computed(() => ({
    projectId,
    ...(statusFilter.value !== 'all' ? { status: statusFilter.value } : {}),
    includeArchived: 'false',
    limit: PAGE_SIZE,
    offset: page.value * PAGE_SIZE
  }))
})
const tasks = computed(() => tasksRes.value?.tasks ?? [])
const matched = computed(() => tasksRes.value?.matched ?? 0)
const pageCount = computed(() => Math.max(1, Math.ceil(matched.value / PAGE_SIZE)))

const STATUS_META: Record<string, { label: string, class: string }> = {
  todo: { label: '待办', class: 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300' },
  in_progress: { label: '进行中', class: 'bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300' },
  review: { label: '审查', class: 'bg-amber-50 dark:bg-amber-950 text-amber-700 dark:text-amber-300' },
  blocked: { label: '阻塞', class: 'bg-red-50 dark:bg-red-950 text-red-700 dark:text-red-300' },
  done: { label: '完成', class: 'bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300' },
  archived: { label: '归档', class: 'bg-zinc-100 dark:bg-zinc-800 text-zinc-400 dark:text-zinc-500' }
}

const PRIORITY_META: Record<string, string> = { P0: 'text-red-600 dark:text-red-400', P1: 'text-zinc-600 dark:text-zinc-300', P2: 'text-zinc-400 dark:text-zinc-500' }

function fmt(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
}

function refreshAll() {
  refreshOverview()
  refreshTasks()
}

// ---- 批红 ----
const resolvingId = ref('')
const resolveNote = ref('')

async function resolveApproval(ws: string, taskId: string, approvalId: string, optionId: string | undefined, approved: boolean) {
  if (!approved) {
    const ok = await confirm({ title: '驳回审批', description: '确认驳回该审批请求？任务将保持阻塞等待 agent 重新规划。' })
    if (!ok) return
  }
  resolvingId.value = approvalId
  try {
    await $fetch(`/api/tasks/${taskId}/approval/${approvalId}/resolve`, {
      method: 'POST',
      query: { workspacePath: ws },
      body: { approved, optionId, note: resolveNote.value.trim() || undefined, actor: 'human' }
    })
    toast.add({ title: approved ? '已批准' : '已驳回', color: approved ? 'success' : 'neutral' })
    resolveNote.value = ''
    refreshAll()
  } catch (err) {
    toast.add({ title: '批红失败', description: err instanceof Error ? err.message : String(err), color: 'error' })
  } finally {
    resolvingId.value = ''
  }
}

// 项目工作区路径（批红接口需要）
const workspacePath = computed(() => overview.value?.project.rootPath ?? '')

const selectedTaskId = ref<string | null>(null)

const tab = ref('tasks')
const tabs = [
  { label: '任务', value: 'tasks', icon: 'i-lucide-kanban' },
  { label: '批红审批', value: 'approvals', icon: 'i-lucide-stamp' },
  { label: '决策与结论', value: 'decisions', icon: 'i-lucide-gavel' },
  { label: '相关会话', value: 'sessions', icon: 'i-lucide-messages-square' },
  { label: '工作流', value: 'workflows', icon: 'i-lucide-workflow' }
]

// 工作流（W1 只读视图 + W3 Run 控制）
interface RunView {
  id: string
  workflowId: string
  status: string
  startedAt?: string
  finishedAt?: string
  stages?: Array<{ stageId: string, taskId: string, status: string, executor?: string, sessionId?: string, lastError?: string }>
}
// 工作流（W1 只读视图）
interface WorkflowView {
  id: string
  name: string
  status: string
  stages: Array<{
    id: string
    taskId?: string
    title: string
    taskStatus?: string
    ready: boolean
    blockedByApproval: boolean
    gate?: string
    dangling: boolean
  }>
}
const { data: wfRes } = await useFetch<{ success: boolean, workflows: WorkflowView[] }>('/api/workflows', {
  query: computed(() => ({ projectId }))
})
const workflows = computed(() => wfRes.value?.workflows ?? [])

const { data: runRes, refresh: refreshRuns } = await useFetch<{ success: boolean, runs: RunView[] }>('/api/runs', {
  query: computed(() => ({ workflowId: workflows.value.map(w => w.id).join(',') || 'none' }))
})
const runs = computed(() => (runRes.value?.runs ?? []).filter(r => workflows.value.some(w => w.id === r.workflowId)))

async function runAction(action: 'confirm' | 'pause' | 'resume' | 'cancel', runId: string) {
  try {
    await $fetch(`/api/runs/${runId}/${action}`, { method: 'POST' })
    toast.add({ title: `Run ${runId} → ${action}`, color: 'success' })
    refreshRuns()
    refreshOverview()
  } catch (err) {
    toast.add({ title: `${action} 失败`, description: err instanceof Error ? err.message : String(err), color: 'error' })
  }
}

function runStatusLabel(status: string): string {
  return { 'pending-confirm': '待确认', 'running': '运行中', 'paused': '已暂停', 'blocked': '阻塞', 'done': '已完成', 'failed': '失败', 'cancelled': '已取消' }[status] ?? status
}

const STAGE_DOT: Record<string, string> = {
  done: 'bg-emerald-500',
  in_progress: 'bg-blue-500',
  blocked: 'bg-red-500',
  review: 'bg-amber-500'
}
function stageDot(st: WorkflowView['stages'][number]): string {
  if (st.dangling) return 'bg-zinc-300 dark:bg-zinc-600'
  if (st.blockedByApproval) return 'bg-amber-500 animate-pulse'
  return STAGE_DOT[st.taskStatus ?? ''] ?? (st.ready ? 'bg-zinc-900 dark:bg-zinc-100' : 'bg-zinc-300 dark:bg-zinc-600')
}
function stageLabel(st: WorkflowView['stages'][number]): string {
  if (st.dangling) return '任务已删除'
  if (st.blockedByApproval) return '等待批红'
  if (st.ready) return '就绪 · 可认领'
  return st.taskStatus ? (STATUS_META[st.taskStatus]?.label ?? st.taskStatus) : '未创建'
}
</script>

<template>
  <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
    <div
      v-if="overview"
      class="mb-6"
    >
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-10 h-10 rounded-xl bg-amber-500/10 dark:bg-amber-500/20 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
            <UIcon
              name="i-lucide-folder-kanban"
              class="w-5 h-5"
            />
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <h1 class="text-xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100 truncate">
                {{ overview.project.name }}
              </h1>
              <UBadge
                v-if="overview.project.status === 'archived'"
                color="neutral"
                variant="subtle"
                size="xs"
              >
                已归档
              </UBadge>
            </div>
            <p
              class="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 truncate"
              :title="overview.project.rootPath"
            >
              {{ overview.project.rootPath }}
            </p>
          </div>
        </div>
        <div class="flex items-center gap-2 text-sm text-zinc-500 dark:text-zinc-400">
          <span>{{ overview.taskSummary.done }}/{{ overview.taskSummary.total }} 完成</span>
          <UBadge
            v-if="overview.pendingApprovals.length > 0"
            color="warning"
            variant="subtle"
            size="xs"
          >
            {{ overview.pendingApprovals.length }} 待批红
          </UBadge>
        </div>
      </div>

      <div class="mt-4 flex flex-wrap gap-1.5 text-[11px]">
        <span class="px-2 py-0.5 rounded-full font-mono bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">待办 {{ overview.taskSummary.todo }}</span>
        <span class="px-2 py-0.5 rounded-full font-mono bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300">进行中 {{ overview.taskSummary.inProgress }}</span>
        <span class="px-2 py-0.5 rounded-full font-mono bg-amber-50 dark:bg-amber-950 text-amber-700 dark:text-amber-300">审查 {{ overview.taskSummary.review }}</span>
        <span class="px-2 py-0.5 rounded-full font-mono bg-red-50 dark:bg-red-950 text-red-700 dark:text-red-300">阻塞 {{ overview.taskSummary.blocked }}</span>
        <span class="px-2 py-0.5 rounded-full font-mono bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">完成 {{ overview.taskSummary.done }}</span>
        <span class="px-2 py-0.5 rounded-full font-mono bg-zinc-100 dark:bg-zinc-800 text-zinc-400 dark:text-zinc-500">归档 {{ overview.taskSummary.archived }}</span>
      </div>
    </div>

    <div class="flex items-center w-fit bg-white dark:bg-zinc-900 p-0.5 rounded-lg border border-zinc-200/80 dark:border-zinc-700/80 mb-4">
      <button
        v-for="item in tabs"
        :key="item.value"
        class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap flex items-center gap-1"
        :class="tab === item.value
          ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900'
          : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800'"
        @click="tab = item.value"
      >
        <UIcon
          :name="item.icon"
          class="w-3 h-3"
        />
        {{ item.label }}
      </button>
    </div>

    <!-- 任务 -->
    <div v-if="tab === 'tasks'">
      <div class="flex items-center gap-2 mb-3">
        <USelect
          v-model="statusFilter"
          :items="statusOptions"
          size="xs"
          class="w-32"
        />
        <span class="text-xs text-zinc-400">{{ tasks.length }} 个任务</span>
      </div>
      <div class="space-y-2">
        <div
          v-for="t in tasks"
          :key="t.id"
          class="rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900 px-4 py-3 shadow-xs cursor-pointer hover:border-zinc-400 dark:hover:border-zinc-600 hover:shadow-sm transition-all"
          @click="selectedTaskId = t.id"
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
              <div
                v-if="(t.decisionLog?.length ?? 0) > 0"
                class="mt-1 text-[11px] text-zinc-400"
              >
                {{ t.decisionLog!.length }} 条决策 · {{ t.conclusions?.length ?? 0 }} 条结论
              </div>
            </div>
            <div class="text-[11px] text-zinc-400 whitespace-nowrap">
              {{ fmt(t.updatedAt) }}
            </div>
          </div>
        </div>
        <p
          v-if="tasks.length === 0"
          class="text-center text-sm text-zinc-400 py-10"
        >
          没有任务
        </p>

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
    </div>

    <!-- 批红审批 -->
    <div v-else-if="tab === 'approvals'">
      <div
        v-if="overview && overview.pendingApprovals.length === 0"
        class="text-center text-sm text-zinc-400 py-10"
      >
        没有待批红的审批
      </div>
      <div class="space-y-3">
        <div
          v-for="pa in overview?.pendingApprovals ?? []"
          :key="pa.taskId + pa.approvals[0]?.id"
          class="rounded-xl border border-amber-200/80 dark:border-amber-900/80 bg-amber-50/50 dark:bg-amber-950/30 p-4 shadow-xs"
        >
          <div class="flex items-center gap-2 mb-2">
            <UIcon
              name="i-lucide-stamp"
              class="w-4 h-4 text-amber-600 dark:text-amber-400"
            />
            <span class="font-mono text-xs text-zinc-400">{{ pa.taskId }}</span>
            <span class="text-sm font-medium text-zinc-900 dark:text-zinc-100">{{ pa.approvals[0]?.title }}</span>
          </div>
          <p
            v-if="pa.approvals[0]?.detail"
            class="text-xs text-zinc-500 dark:text-zinc-400 mb-3 whitespace-pre-wrap"
          >
            {{ pa.approvals[0]!.detail }}
          </p>
          <div class="flex flex-wrap gap-2">
            <UButton
              v-for="opt in pa.approvals[0]?.options ?? []"
              :key="opt.id"
              icon="i-lucide-check"
              color="neutral"
              size="xs"
              variant="outline"
              :loading="resolvingId === pa.approvals[0]?.id"
              @click="resolveApproval(workspacePath, pa.taskId, pa.approvals[0]!.id, opt.id, true)"
            >
              批准：{{ opt.label }}
            </UButton>
            <UButton
              icon="i-lucide-x"
              color="error"
              size="xs"
              variant="outline"
              @click="resolveApproval(workspacePath, pa.taskId, pa.approvals[0]!.id, undefined, false)"
            >
              驳回
            </UButton>
          </div>
        </div>
      </div>
    </div>

    <!-- 决策与结论 -->
    <div
      v-else-if="tab === 'decisions'"
      class="grid grid-cols-1 lg:grid-cols-2 gap-6"
    >
      <div>
        <h3 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100 mb-3">
          最近决策
        </h3>
        <div class="space-y-2">
          <div
            v-for="d in overview?.recentDecisions ?? []"
            :key="d.id"
            class="rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900 p-3 shadow-xs"
            :class="d.supersededBy ? 'opacity-50' : ''"
          >
            <div class="flex items-center gap-2">
              <span class="font-mono text-[11px] text-zinc-400">{{ d.id }}</span>
              <span class="text-sm font-medium text-zinc-900 dark:text-zinc-100">{{ d.title }}</span>
              <UBadge
                v-if="d.supersededBy"
                color="neutral"
                variant="subtle"
                size="xs"
              >
                已被 {{ d.supersededBy }} 取代
              </UBadge>
            </div>
            <p class="text-xs text-zinc-500 dark:text-zinc-400 mt-1 line-clamp-3">
              {{ d.rationale }}
            </p>
            <p class="text-[11px] text-zinc-400 mt-1">
              {{ d.taskTitle }} · {{ d.actor || '' }} · {{ fmt(d.decidedAt) }}
            </p>
          </div>
          <p
            v-if="(overview?.recentDecisions?.length ?? 0) === 0"
            class="text-center text-sm text-zinc-400 py-6"
          >
            暂无决策记录
          </p>
        </div>
      </div>
      <div>
        <h3 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100 mb-3">
          最近结论
        </h3>
        <div class="space-y-2">
          <div
            v-for="c in overview?.recentConclusions ?? []"
            :key="c.id"
            class="rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900 p-3 shadow-xs"
          >
            <div class="flex items-center gap-2">
              <UBadge
                :color="c.source === 'engine' ? 'warning' : 'neutral'"
                variant="subtle"
                size="xs"
              >
                {{ c.source || 'agent' }}
              </UBadge>
              <span class="text-sm text-zinc-900 dark:text-zinc-100">{{ c.summary }}</span>
            </div>
            <div
              v-if="c.deliverables?.length"
              class="mt-1 text-[11px] text-zinc-400"
            >
              交付: {{ c.deliverables.join(', ') }}
            </div>
            <p class="text-[11px] text-zinc-400 mt-1">
              {{ c.taskTitle }} · {{ fmt(c.completedAt) }}
            </p>
          </div>
          <p
            v-if="(overview?.recentConclusions?.length ?? 0) === 0"
            class="text-center text-sm text-zinc-400 py-6"
          >
            暂无执行结论
          </p>
        </div>
      </div>
    </div>

    <!-- 相关会话 -->
    <div v-else-if="tab === 'sessions'">
      <p class="text-xs text-zinc-400 mb-3">
        按项目根目录动态关联的所有工具会话（共 {{ overview?.sessions.count ?? 0 }} 个，展示最近 {{ overview?.sessions.recent?.length ?? 0 }} 条）
      </p>
      <div class="space-y-2">
        <NuxtLink
          v-for="s in overview?.sessions.recent ?? []"
          :key="s.sessionId"
          :to="`/sessions/${s.sessionId}?cli=${s.platform}`"
          class="block rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900 px-4 py-3 shadow-xs hover:border-zinc-400 dark:hover:border-zinc-600 hover:shadow-sm transition-all"
        >
          <div class="flex items-center justify-between gap-3">
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <UBadge
                  color="neutral"
                  variant="subtle"
                  size="xs"
                >{{ s.platform }}</UBadge>
                <span class="text-sm text-zinc-900 dark:text-zinc-100 truncate">{{ s.title || s.sessionId }}</span>
              </div>
            </div>
            <span class="text-[11px] text-zinc-400 whitespace-nowrap">{{ fmt(s.updatedAt) }}</span>
          </div>
        </NuxtLink>
        <p
          v-if="(overview?.sessions.recent?.length ?? 0) === 0"
          class="text-center text-sm text-zinc-400 py-10"
        >
          还没有该目录下的会话记录
        </p>
      </div>
    </div>

    <!-- 工作流（W1 只读） -->
    <div v-else-if="tab === 'workflows'">
      <div
        v-for="wf in workflows"
        :key="wf.id"
        class="rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900 p-4 mb-4 shadow-xs"
      >
        <div class="flex items-center justify-between mb-3">
          <div class="flex items-center gap-2">
            <UIcon
              name="i-lucide-workflow"
              class="w-4 h-4 text-zinc-400"
            />
            <h3 class="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {{ wf.name }}
            </h3>
            <UBadge
              :color="wf.status === 'done' ? 'success' : 'neutral'"
              variant="subtle"
              size="xs"
            >
              {{ wf.status === 'done' ? '已完成' : '进行中' }}
            </UBadge>
          </div>
        </div>
        <div class="space-y-0">
          <div
            v-for="(st, idx) in wf.stages"
            :key="st.id"
            class="flex items-start gap-3 relative"
          >
            <div class="flex flex-col items-center pt-1">
              <span
                class="w-2.5 h-2.5 rounded-full shrink-0"
                :class="stageDot(st)"
              />
              <span
                v-if="idx < wf.stages.length - 1"
                class="w-px flex-1 bg-zinc-200 dark:bg-zinc-800 min-h-[24px]"
              />
            </div>
            <div class="pb-3 min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="font-mono text-[11px] text-zinc-400">{{ st.taskId || st.id }}</span>
                <span class="text-sm text-zinc-900 dark:text-zinc-100">{{ st.title }}</span>
                <UBadge
                  v-if="st.gate === 'approval'"
                  color="warning"
                  variant="subtle"
                  size="xs"
                >
                  闸门
                </UBadge>
              </div>
              <p
                class="text-[11px] mt-0.5"
                :class="st.ready ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-400'"
              >
                {{ stageLabel(st) }}
              </p>
            </div>
          </div>
        </div>
      </div>
      <p
        v-if="(workflows?.length ?? 0) === 0"
        class="text-center text-sm text-zinc-400 py-10"
      >
        还没有工作流——让 agent 用 workflow 工具的 create action 建立多阶段接力
      </p>

      <!-- Run 列表（W3：确认/暂停/恢复/取消） -->
      <div
        v-for="r in runs"
        :key="r.id"
        class="mt-4 rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900 p-4 shadow-xs"
      >
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2">
            <UIcon
              name="i-lucide-play"
              class="w-4 h-4 text-zinc-400"
            />
            <span class="font-mono text-xs text-zinc-400">{{ r.id }}</span>
            <UBadge
              :color="r.status === 'running' ? 'info' : r.status === 'done' ? 'success' : r.status === 'failed' ? 'error' : 'neutral'"
              variant="subtle"
              size="xs"
            >
              {{ runStatusLabel(r.status) }}
            </UBadge>
          </div>
          <div class="flex items-center gap-1.5">
            <UButton
              v-if="r.status === 'pending-confirm'"
              size="xs"
              icon="i-lucide-check"
              @click="runAction('confirm', r.id)"
            >
              确认启动
            </UButton>
            <UButton
              v-if="r.status === 'running'"
              size="xs"
              color="neutral"
              variant="outline"
              icon="i-lucide-pause"
              @click="runAction('pause', r.id)"
            >
              暂停
            </UButton>
            <UButton
              v-if="r.status === 'paused'"
              size="xs"
              icon="i-lucide-play"
              @click="runAction('resume', r.id)"
            >
              恢复
            </UButton>
            <UButton
              v-if="!['done', 'cancelled'].includes(r.status)"
              size="xs"
              color="error"
              variant="outline"
              icon="i-lucide-x"
              @click="runAction('cancel', r.id)"
            >
              取消
            </UButton>
          </div>
        </div>
        <div
          v-for="st in r.stages ?? []"
          :key="st.stageId"
          class="mt-2 flex items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400"
        >
          <span class="font-mono">{{ st.stageId }}</span>
          <span>{{ st.status }}</span>
          <span
            v-if="st.executor"
            class="font-mono"
          >via {{ st.executor }}</span>
          <span
            v-if="st.sessionId"
            class="font-mono"
          >session {{ st.sessionId.slice(0, 12) }}…</span>
          <span
            v-if="st.lastError"
            class="text-red-500 dark:text-red-400 truncate"
          >{{ st.lastError }}</span>
        </div>
      </div>
    </div>

    <TasksTaskDetailDrawer
      :task-id="selectedTaskId"
      :workspace-path="workspacePath"
      @close="selectedTaskId = null"
    />
  </div>
</template>
