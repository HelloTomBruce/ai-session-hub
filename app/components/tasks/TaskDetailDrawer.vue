<script setup lang="ts">
/**
 * 任务详情抽屉（RFC-002 M4 补全）：任务卡点击后展示完整信息——
 * 描述全文、认领状态、结论（含交付物/心得/来源）、决策链（supersede 置灰）、
 * 审批记录、过程检查点时间线、跨工作区痕迹引用。
 * REST 拉全量：GET /api/tasks/:taskId?workspacePath=
 */
const props = defineProps<{
  /** 任务 ID */
  taskId: string | null
  /** 任务所在工作区（项目根路径） */
  workspacePath: string
}>()

const emit = defineEmits<{ close: [] }>()

const open = computed({
  get: () => props.taskId !== null,
  set: (v: boolean) => { if (!v) emit('close') }
})

interface TaskDetail {
  id: string
  title: string
  description?: string
  status: string
  priority: string
  tags?: string[]
  assignee?: string
  dependsOn?: string[]
  createdAt: string
  updatedAt: string
  claim?: { owner: string, sessionHint?: string, claimedAt: string, leaseUntil: string }
  runTarget?: { kind: string, sessionId?: string }
  conclusions?: Array<{ id: string, summary: string, deliverables?: string[], insights?: string[], completedAt: string, source?: string }>
  decisionLog?: Array<{ id: string, title: string, rationale: string, actor?: string, sessionId?: string, supersededBy?: string, decidedAt: string }>
  approvals?: Array<{ id: string, title: string, detail?: string, status: string, options: Array<{ id: string, label: string }>, resolvedOptionId?: string, resolvedAt?: string }>
  history?: Array<{ at: string, field: string, from: string, to: string, actor?: string }>
  traceRefs?: Array<{ workspacePath: string, taskId: string, note?: string }>
}

const task = ref<TaskDetail | null>(null)
const pending = ref(false)

watch(
  () => props.taskId,
  () => { activeTab.value = 'overview' }
)

watch(
  () => [props.taskId, props.workspacePath] as const,
  async ([id, ws]) => {
    if (!id || !ws) {
      task.value = null
      return
    }
    pending.value = true
    try {
      const res = await $fetch<{ success: boolean, task: TaskDetail }>(`/api/tasks/${id}`, { query: { workspacePath: ws } })
      task.value = res.task
    } catch {
      task.value = null
    } finally {
      pending.value = false
    }
  },
  { immediate: true }
)

const STATUS_META: Record<string, { label: string, class: string }> = {
  todo: { label: '待办', class: 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300' },
  in_progress: { label: '进行中', class: 'bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300' },
  review: { label: '审查', class: 'bg-amber-50 dark:bg-amber-950 text-amber-700 dark:text-amber-300' },
  blocked: { label: '阻塞', class: 'bg-red-50 dark:bg-red-950 text-red-700 dark:text-red-300' },
  done: { label: '完成', class: 'bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300' },
  archived: { label: '归档', class: 'bg-zinc-100 dark:bg-zinc-800 text-zinc-400 dark:text-zinc-500' }
}
const APPROVAL_LABEL: Record<string, string> = { pending: '待批红', approved: '已批准', rejected: '已驳回' }
const SOURCE_LABEL: Record<string, string> = { agent: 'agent', engine: '引擎代写', human: '人工' }

function fmt(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'medium' })
}

function checkpointLabel(field: string): string {
  const map: Record<string, string> = {
    'created': '创建',
    'status': '状态',
    'claim': '认领',
    'claim.renew': '续租',
    'conclusion': '结单',
    'decision': '决策',
    'decision.supersede': '决策取代',
    'approval': '票拟',
    'approval.resolve': '批红',
    'traceRef': '痕迹引用',
    'title': '标题',
    'priority': '优先级',
    'tags': '标签',
    'assignee': '负责人',
    'dependsOn': '依赖',
    'runTarget': '续跑目的地'
  }
  return map[field] ?? field
}

// 详情分 Tab：概览 / 结论 / 决策 / 审批 / 过程记录（各段内容可能很长）
const activeTab = ref('overview')
const tabItems = computed(() => [
  { label: '概览', value: 'overview', icon: 'i-lucide-info' },
  { label: `结论${task.value?.conclusions?.length ? ` (${task.value.conclusions.length})` : ''}`, value: 'conclusions', icon: 'i-lucide-check-circle-2' },
  { label: `决策${task.value?.decisionLog?.length ? ` (${task.value.decisionLog.length})` : ''}`, value: 'decisions', icon: 'i-lucide-gavel' },
  { label: `审批${task.value?.approvals?.length ? ` (${task.value.approvals.filter(a => a.status === 'pending').length || task.value.approvals.length})` : ''}`, value: 'approvals', icon: 'i-lucide-stamp' },
  { label: `过程${task.value?.history?.length ? ` (${task.value.history.length})` : ''}`, value: 'history', icon: 'i-lucide-history' }
])

function trimSnapshot(v: string): string {
  try {
    const parsed = JSON.parse(v)
    if (typeof parsed === 'string') return parsed || '（空）'
    return JSON.stringify(parsed)
  } catch {
    return v || '（空）'
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    title="任务详情"
    :ui="{ content: 'w-full max-w-xl' }"
  >
    <template #body>
      <div
        v-if="pending && !task"
        class="py-12 text-center text-sm text-zinc-400"
      >
        加载中…
      </div>

      <div v-else-if="task">
        <!-- 任务头（恒显） -->
        <div class="mb-4">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="font-mono text-xs text-zinc-400">{{ task.id }}</span>
            <span
              class="px-1.5 py-0.5 rounded text-[11px] font-medium"
              :class="STATUS_META[task.status]?.class"
            >{{ STATUS_META[task.status]?.label ?? task.status }}</span>
            <span class="text-[11px] font-semibold text-zinc-500">{{ task.priority }}</span>
            <span
              v-for="tag in task.tags"
              :key="tag"
              class="text-[11px] text-zinc-400"
            >#{{ tag }}</span>
          </div>
          <h2 class="mt-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
            {{ task.title }}
          </h2>
          <div class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-zinc-400">
            <span>创建于 {{ fmt(task.createdAt) }}</span>
            <span>更新于 {{ fmt(task.updatedAt) }}</span>
            <span v-if="task.assignee">负责人 {{ task.assignee }}</span>
          </div>
        </div>

        <div class="flex items-center w-fit bg-white dark:bg-zinc-900 p-0.5 rounded-lg border border-zinc-200/80 dark:border-zinc-700/80">
          <button
            v-for="item in tabItems"
            :key="item.value"
            class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap flex items-center gap-1"
            :class="activeTab === item.value
              ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900'
              : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800'"
            @click="activeTab = item.value"
          >
            <UIcon
              :name="item.icon"
              class="w-3 h-3"
            />
            {{ item.label }}
          </button>
        </div>

        <!-- 概览 -->
        <div
          v-if="activeTab === 'overview'"
          class="space-y-5"
        >
          <div
            v-if="task.claim"
            class="rounded-lg bg-blue-50 dark:bg-blue-950/40 px-3 py-2 text-xs text-blue-700 dark:text-blue-300"
          >
            <UIcon
              name="i-lucide-lock"
              class="w-3 h-3 inline mr-1"
            />
            {{ task.claim.owner }} 认领中 · 租约至 {{ fmt(task.claim.leaseUntil) }}
          </div>

          <div v-if="task.description">
            <h3 class="text-xs font-semibold text-zinc-500 dark:text-zinc-400 mb-1.5">
              描述
            </h3>
            <p class="text-sm text-zinc-700 dark:text-zinc-200 whitespace-pre-wrap leading-relaxed">
              {{ task.description }}
            </p>
          </div>

          <div v-if="task.dependsOn?.length">
            <h3 class="text-xs font-semibold text-zinc-500 dark:text-zinc-400 mb-1.5">
              前置依赖
            </h3>
            <div class="flex flex-wrap gap-1.5">
              <span
                v-for="dep in task.dependsOn"
                :key="dep"
                class="font-mono text-[11px] px-2 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300"
              >{{ dep }}</span>
            </div>
          </div>

          <div v-if="task.runTarget">
            <h3 class="text-xs font-semibold text-zinc-500 dark:text-zinc-400 mb-1.5">
              续跑目的地
            </h3>
            <p class="text-xs text-zinc-500 dark:text-zinc-400">
              {{ task.runTarget.kind }}<span v-if="task.runTarget.sessionId"> · {{ task.runTarget.sessionId }}</span>
            </p>
          </div>

          <div v-if="task.traceRefs?.length">
            <h3 class="text-xs font-semibold text-zinc-500 dark:text-zinc-400 mb-1.5">
              跨工作区引用
            </h3>
            <div class="space-y-1">
              <div
                v-for="(r, idx) in task.traceRefs"
                :key="idx"
                class="text-[11px] text-zinc-500 dark:text-zinc-400"
              >
                <span class="font-mono">{{ r.taskId }}</span>
                <span class="font-mono text-zinc-400"> @ {{ r.workspacePath }}</span>
                <span v-if="r.note"> · {{ r.note }}</span>
              </div>
            </div>
          </div>

          <div
            v-if="!task.claim && !task.description && !task.dependsOn?.length && !task.runTarget && !task.traceRefs?.length"
            class="text-center text-xs text-zinc-400 py-8"
          >
            没有额外信息
          </div>
        </div>

        <!-- 结论 -->
        <div
          v-else-if="activeTab === 'conclusions'"
          class="space-y-2"
        >
          <div
            v-for="c in task.conclusions"
            :key="c.id"
            class="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3"
          >
            <div class="flex items-center gap-2">
              <UBadge
                :color="c.source === 'engine' ? 'warning' : 'neutral'"
                variant="subtle"
                size="xs"
              >
                {{ SOURCE_LABEL[c.source ?? 'agent'] ?? c.source }}
              </UBadge>
              <span class="text-[11px] text-zinc-400">{{ fmt(c.completedAt) }}</span>
            </div>
            <p class="mt-1.5 text-sm text-zinc-700 dark:text-zinc-200">
              {{ c.summary }}
            </p>
            <div
              v-if="c.deliverables?.length"
              class="mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400"
            >
              交付：<span
                v-for="d in c.deliverables"
                :key="d"
                class="font-mono mr-2"
              >{{ d }}</span>
            </div>
            <ul
              v-if="c.insights?.length"
              class="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400 list-disc list-inside"
            >
              <li
                v-for="i in c.insights"
                :key="i"
              >
                {{ i }}
              </li>
            </ul>
          </div>
          <p
            v-if="!task.conclusions?.length"
            class="text-center text-xs text-zinc-400 py-8"
          >
            暂无执行结论
          </p>
        </div>

        <!-- 决策 -->
        <div
          v-else-if="activeTab === 'decisions'"
          class="space-y-2"
        >
          <div
            v-for="d in task.decisionLog"
            :key="d.id"
            class="rounded-lg border p-3"
            :class="d.supersededBy ? 'border-zinc-100 dark:border-zinc-800 opacity-50' : 'border-zinc-200 dark:border-zinc-800'"
          >
            <div class="flex items-center gap-2 flex-wrap">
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
            <p class="mt-1 text-xs text-zinc-500 dark:text-zinc-400 whitespace-pre-wrap">
              {{ d.rationale }}
            </p>
            <p class="mt-1 text-[11px] text-zinc-400">
              {{ d.actor || '' }} · {{ fmt(d.decidedAt) }}
              <span v-if="d.sessionId"> · 会话 {{ d.sessionId.slice(0, 12) }}…</span>
            </p>
          </div>
          <p
            v-if="!task.decisionLog?.length"
            class="text-center text-xs text-zinc-400 py-8"
          >
            暂无决策记录
          </p>
        </div>

        <!-- 审批 -->
        <div
          v-else-if="activeTab === 'approvals'"
          class="space-y-2"
        >
          <div
            v-for="a in task.approvals"
            :key="a.id"
            class="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3"
          >
            <div class="flex items-center gap-2">
              <UBadge
                :color="a.status === 'pending' ? 'warning' : a.status === 'approved' ? 'success' : 'neutral'"
                variant="subtle"
                size="xs"
              >
                {{ APPROVAL_LABEL[a.status] ?? a.status }}
              </UBadge>
              <span class="text-sm text-zinc-900 dark:text-zinc-100">{{ a.title }}</span>
            </div>
            <p
              v-if="a.detail"
              class="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400"
            >
              {{ a.detail }}
            </p>
            <p class="mt-1 text-[11px] text-zinc-400">
              {{ a.resolvedAt ? fmt(a.resolvedAt) : '等待批红' }}
              <span v-if="a.resolvedOptionId"> · 选择了「{{ a.options.find(o => o.id === a.resolvedOptionId)?.label }}」</span>
            </p>
          </div>
          <p
            v-if="!task.approvals?.length"
            class="text-center text-xs text-zinc-400 py-8"
          >
            暂无审批记录
          </p>
        </div>

        <!-- 过程记录 -->
        <div
          v-else-if="activeTab === 'history'"
          class="space-y-1.5"
        >
          <div
            v-for="(h, idx) in task.history"
            :key="idx"
            class="flex items-start gap-2 text-[11px]"
          >
            <span class="text-zinc-400 whitespace-nowrap w-32 shrink-0">{{ fmt(h.at) }}</span>
            <span class="font-medium text-zinc-600 dark:text-zinc-300 whitespace-nowrap w-20 shrink-0">{{ checkpointLabel(h.field) }}</span>
            <span class="text-zinc-400 truncate">{{ trimSnapshot(h.from) }} → {{ trimSnapshot(h.to) }}</span>
          </div>
          <p
            v-if="!task.history?.length"
            class="text-center text-xs text-zinc-400 py-8"
          >
            暂无过程记录
          </p>
        </div>
      </div>
    </template>
  </UModal>
</template>
