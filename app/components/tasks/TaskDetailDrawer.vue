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

const emit = defineEmits<{ close: [], changed: [] }>()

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

// 绕过 Nuxt 类型化 $fetch 的按路径方法白名单（PATCH/DELETE 在类型映射中缺失但服务端存在）
const rawFetch = $fetch as unknown as (url: string, opts: Record<string, unknown>) => Promise<unknown>

const task = ref<TaskDetail | null>(null)
const pending = ref(false)

async function refreshTask(): Promise<void> {
  if (!props.taskId || !props.workspacePath) return
  pending.value = true
  try {
    const res = await $fetch<{ success: boolean, task: TaskDetail }>(`/api/tasks/${props.taskId}`, {
      query: { workspacePath: props.workspacePath }
    })
    task.value = res.task
  } catch {
    task.value = null
  } finally {
    pending.value = false
  }
}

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

// ---- 编辑 / 删除 ----
const toast = useToast()
const { confirm } = useConfirm()
const isEditing = ref(false)
const isSaving = ref(false)
const editForm = reactive({
  title: '',
  description: '',
  status: 'todo',
  priority: 'P1',
  tags: '',
  assignee: ''
})

const STATUS_OPTIONS = [
  { label: '待办', value: 'todo' },
  { label: '进行中', value: 'in_progress' },
  { label: '审查', value: 'review' },
  { label: '阻塞', value: 'blocked' },
  { label: '完成', value: 'done' },
  { label: '归档', value: 'archived' }
]
const PRIORITY_OPTIONS = [
  { label: 'P0', value: 'P0' },
  { label: 'P1', value: 'P1' },
  { label: 'P2', value: 'P2' }
]

function startEdit(): void {
  if (!task.value) return
  editForm.title = task.value.title
  editForm.description = task.value.description ?? ''
  editForm.status = task.value.status
  editForm.priority = task.value.priority
  editForm.tags = (task.value.tags ?? []).join(', ')
  editForm.assignee = task.value.assignee ?? ''
  isEditing.value = true
}

async function saveEdit(): Promise<void> {
  if (!task.value || !props.workspacePath) return
  isSaving.value = true
  try {
    await rawFetch(`/api/tasks/${task.value.id}`, {
      method: 'PATCH',
      query: { workspacePath: props.workspacePath },
      body: {
        title: editForm.title.trim(),
        description: editForm.description,
        status: editForm.status,
        priority: editForm.priority,
        tags: editForm.tags.split(/[,，]/).map(x => x.trim()).filter(Boolean),
        assignee: editForm.assignee.trim() || undefined,
        actor: 'human'
      }
    })
    toast.add({ title: '任务已更新', color: 'success', icon: 'i-lucide-check-circle-2' })
    isEditing.value = false
    await refreshTask()
    emit('changed')
  } catch (err) {
    toast.add({ title: '更新失败', description: err instanceof Error ? err.message : String(err), color: 'error' })
  } finally {
    isSaving.value = false
  }
}

async function removeTask(): Promise<void> {
  if (!task.value || !props.workspacePath) return
  const ok = await confirm({
    title: `删除任务 ${task.value.id}？`,
    description: '删除不可恢复；关联的工作流阶段会标记为悬空。'
  })
  if (!ok) return
  try {
    await rawFetch(`/api/tasks/${task.value.id}`, {
      method: 'DELETE',
      query: { workspacePath: props.workspacePath }
    })
    toast.add({ title: '任务已删除', color: 'neutral' })
    isEditing.value = false
    emit('changed')
    emit('close')
  } catch (err) {
    toast.add({ title: '删除失败', description: err instanceof Error ? err.message : String(err), color: 'error' })
  }
}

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

const isEmptyOverview = computed(() => {
  const t = task.value
  if (!t) return false
  return !t.claim && !t.description && !t.dependsOn?.length && !t.runTarget && !t.traceRefs?.length
})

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
    :title="task?.title ?? '任务详情'"
    :ui="{
      content: 'w-full max-w-xl h-[34rem] max-h-[85vh]',
      body: 'overflow-y-auto'
    }"
  >
    <template #body>
      <div
        v-if="pending && !task"
        class="py-12 text-center text-sm text-zinc-400"
      >
        加载中…
      </div>

      <div
        v-else-if="task"
        class="space-y-3"
      >
        <!-- 信息行 + 操作按钮 -->
        <div class="flex items-center justify-between gap-2 mb-3">
          <div class="flex items-center gap-2 text-[11px] overflow-x-auto whitespace-nowrap">
            <span class="font-mono text-zinc-400">{{ task.id }}</span>
            <span
              class="px-1.5 py-0.5 rounded font-medium shrink-0"
              :class="STATUS_META[task.status]?.class"
            >{{ STATUS_META[task.status]?.label ?? task.status }}</span>
            <span class="font-semibold text-zinc-500 shrink-0">{{ task.priority }}</span>
            <span
              v-for="tag in task.tags"
              :key="tag"
              class="text-zinc-400 shrink-0"
            >#{{ tag }}</span>
            <span class="text-zinc-400 shrink-0">创建 {{ fmt(task.createdAt) }}</span>
            <span
              v-if="task.assignee"
              class="text-zinc-400 shrink-0"
            >{{ task.assignee }}</span>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <UButton
              v-if="!isEditing"
              size="xs"
              color="neutral"
              variant="outline"
              icon="i-lucide-pencil"
              @click="startEdit"
            />
            <UButton
              size="xs"
              color="error"
              variant="outline"
              icon="i-lucide-trash-2"
              @click="removeTask"
            />
          </div>
        </div>

        <!-- 编辑模式 -->
        <div
          v-if="isEditing"
          class="space-y-3 mb-4 p-3 rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 bg-zinc-50 dark:bg-zinc-800/50"
        >
          <UFormField
            label="标题"
            required
          >
            <UInput
              v-model="editForm.title"
              class="w-full"
            />
          </UFormField>
          <div class="grid grid-cols-2 gap-3">
            <UFormField label="状态">
              <USelect
                v-model="editForm.status"
                :items="STATUS_OPTIONS"
                class="w-full"
              />
            </UFormField>
            <UFormField label="优先级">
              <USelect
                v-model="editForm.priority"
                :items="PRIORITY_OPTIONS"
                class="w-full"
              />
            </UFormField>
          </div>
          <UFormField label="标签（逗号分隔）">
            <UInput
              v-model="editForm.tags"
              class="w-full"
              placeholder="frontend, bugfix"
            />
          </UFormField>
          <UFormField label="负责人">
            <UInput
              v-model="editForm.assignee"
              class="w-full"
            />
          </UFormField>
          <UFormField label="描述">
            <UTextarea
              v-model="editForm.description"
              :rows="5"
              class="w-full"
            />
          </UFormField>
          <div class="flex justify-end gap-2">
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              @click="isEditing = false"
            >
              取消
            </UButton>
            <UButton
              size="xs"
              :loading="isSaving"
              :disabled="!editForm.title.trim()"
              @click="saveEdit"
            >
              保存
            </UButton>
          </div>
        </div>

        <!-- 分段控件（白底紧凑，同项目详情页） -->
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
          class="space-y-3"
        >
          <div
            v-if="task.claim"
            class="rounded-xl border border-blue-200/80 dark:border-blue-900/80 bg-blue-50/60 dark:bg-blue-950/40 px-3 py-2 text-xs text-blue-700 dark:text-blue-300 flex items-center gap-1.5"
          >
            <UIcon
              name="i-lucide-lock"
              class="w-3 h-3 shrink-0"
            />
            <span>{{ task.claim.owner }} 认领中 · 租约至 {{ fmt(task.claim.leaseUntil) }}</span>
          </div>

          <div v-if="task.description">
            <h3 class="detail-label">
              描述
            </h3>
            <div class="rounded-xl bg-zinc-50 dark:bg-zinc-800/50 px-3 py-2.5">
              <p class="text-sm text-zinc-700 dark:text-zinc-200 whitespace-pre-wrap leading-relaxed">
                {{ task.description }}
              </p>
            </div>
          </div>

          <div v-if="task.dependsOn?.length">
            <h3 class="detail-label">
              前置依赖
            </h3>
            <div class="flex flex-wrap gap-1.5">
              <span
                v-for="dep in task.dependsOn"
                :key="dep"
                class="font-mono text-[11px] px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300"
              >{{ dep }}</span>
            </div>
          </div>

          <div v-if="task.runTarget">
            <h3 class="detail-label">
              续跑目的地
            </h3>
            <p class="text-xs text-zinc-500 dark:text-zinc-400">
              {{ task.runTarget.kind }}<span
                v-if="task.runTarget.sessionId"
                class="font-mono"
              > · {{ task.runTarget.sessionId }}</span>
            </p>
          </div>

          <div v-if="task.traceRefs?.length">
            <h3 class="detail-label">
              跨工作区引用
            </h3>
            <div class="rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 divide-y divide-zinc-100 dark:divide-zinc-800">
              <div
                v-for="(r, idx) in task.traceRefs"
                :key="idx"
                class="px-3 py-2 text-[11px] text-zinc-500 dark:text-zinc-400"
              >
                <span class="font-mono">{{ r.taskId }}</span>
                <span class="font-mono text-zinc-400"> @ {{ r.workspacePath }}</span>
                <span v-if="r.note"> · {{ r.note }}</span>
              </div>
            </div>
          </div>

          <div
            v-if="isEmptyOverview"
            class="text-center text-xs text-zinc-400 py-10"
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
            class="rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900 p-3 shadow-xs"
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
            <p class="mt-1.5 text-sm text-zinc-700 dark:text-zinc-200 leading-relaxed">
              {{ c.summary }}
            </p>
            <div
              v-if="c.deliverables?.length"
              class="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400"
            >
              交付：<span
                v-for="d in c.deliverables"
                :key="d"
                class="font-mono mr-2"
              >{{ d }}</span>
            </div>
            <ul
              v-if="c.insights?.length"
              class="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400 list-disc list-inside space-y-0.5"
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
            class="detail-empty"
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
            class="rounded-xl border p-3"
            :class="d.supersededBy
              ? 'border-zinc-100 dark:border-zinc-800 opacity-50'
              : 'border-zinc-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900 shadow-xs'"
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
            <p class="mt-1 text-xs text-zinc-500 dark:text-zinc-400 whitespace-pre-wrap leading-relaxed">
              {{ d.rationale }}
            </p>
            <p class="mt-1 text-[11px] text-zinc-400">
              {{ d.actor || '' }} · {{ fmt(d.decidedAt) }}
              <span v-if="d.sessionId"> · 会话 {{ d.sessionId.slice(0, 12) }}…</span>
            </p>
          </div>
          <p
            v-if="!task.decisionLog?.length"
            class="detail-empty"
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
            class="rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900 p-3 shadow-xs"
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
            class="detail-empty"
          >
            暂无审批记录
          </p>
        </div>

        <!-- 过程记录（竖线时间线） -->
        <div
          v-else-if="activeTab === 'history'"
          class="space-y-0"
        >
          <div
            v-for="(h, idx) in task.history"
            :key="idx"
            class="relative pl-4 pb-3"
            :class="idx < (task.history?.length ?? 0) - 1 ? 'border-l border-zinc-200/80 dark:border-zinc-800 ml-1' : ''"
          >
            <span
              class="absolute -left-[3px] top-1 w-1.5 h-1.5 rounded-full bg-zinc-300 dark:bg-zinc-600"
              :class="idx === 0 ? '!bg-zinc-900 dark:!bg-zinc-100' : ''"
            />
            <div class="flex items-center gap-2">
              <span class="font-medium text-xs text-zinc-700 dark:text-zinc-200">{{ checkpointLabel(h.field) }}</span>
              <span class="text-[11px] text-zinc-400">{{ fmt(h.at) }}</span>
              <span
                v-if="h.actor"
                class="text-[11px] text-zinc-400"
              >· {{ h.actor }}</span>
            </div>
            <p class="mt-0.5 text-[11px] text-zinc-400 truncate">
              {{ trimSnapshot(h.from) }} → {{ trimSnapshot(h.to) }}
            </p>
          </div>
          <p
            v-if="!task.history?.length"
            class="detail-empty"
          >
            暂无过程记录
          </p>
        </div>
      </div>
    </template>
  </UModal>
</template>

<style scoped>
.detail-label {
  font-size: 11px;
  font-weight: 600;
  color: rgb(113 113 122);
  margin-bottom: 0.375rem;
}
.dark .detail-label {
  color: rgb(161 161 170);
}
.detail-empty {
  text-align: center;
  font-size: 12px;
  color: rgb(161 161 170);
  padding: 2.5rem 0;
}
</style>
