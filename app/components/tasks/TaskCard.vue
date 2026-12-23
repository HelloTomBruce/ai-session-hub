<script setup lang="ts">
/**
 * 任务卡片（RFC-002 UI）：紧凑卡片 + 内联编辑 + 二次确认删除。
 * 编辑弹出小弹窗（非全尺寸抽屉），删除需二次确认 toast。
 */
interface TaskCardData {
  id: string
  title: string
  description?: string
  status: string
  priority: string
  tags?: string[]
  assignee?: string
  updatedAt: string
  workspacePath?: string
  claim?: { owner: string, leaseUntil: string }
  conclusions?: Array<{ id: string, summary: string, completedAt: string, source?: string }>
  decisionLog?: Array<{ id: string }>
  approvals?: Array<{ id: string, status: string }>
}

const props = defineProps<{ task: TaskCardData }>()

const emit = defineEmits<{
  open: []
  changed: []
}>()

const toast = useToast()
const { confirm } = useConfirm()
const isHovering = ref(false)
const isEditing = ref(false)
const isSaving = ref(false)
const isDeleting = ref(false)

const editForm = reactive({
  title: '',
  description: '',
  status: 'todo',
  priority: 'P1',
  tags: '',
  assignee: ''
})

const STATUS_DOT: Record<string, string> = {
  todo: 'bg-zinc-300 dark:bg-zinc-600',
  in_progress: 'bg-blue-500',
  review: 'bg-amber-500',
  blocked: 'bg-red-500 animate-pulse',
  done: 'bg-emerald-500',
  archived: 'bg-zinc-400'
}

const PRIORITY_COLOR: Record<string, string> = {
  P0: 'text-red-600 dark:text-red-400 font-bold',
  P1: 'text-zinc-600 dark:text-zinc-300',
  P2: 'text-zinc-400 dark:text-zinc-500'
}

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

function fmt(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
}

const hasPendingApproval = computed(() =>
  (props.task.approvals ?? []).some(a => a.status === 'pending')
)

function startEdit(): void {
  editForm.title = props.task.title
  editForm.description = props.task.description ?? ''
  editForm.status = props.task.status
  editForm.priority = props.task.priority
  editForm.tags = (props.task.tags ?? []).join(', ')
  editForm.assignee = props.task.assignee ?? ''
  isEditing.value = true
}

const rawFetch = $fetch as unknown as (url: string, opts: Record<string, unknown>) => Promise<unknown>

async function saveEdit(): Promise<void> {
  if (!props.task.workspacePath || !editForm.title.trim()) return
  isSaving.value = true
  try {
    await rawFetch(`/api/tasks/${props.task.id}`, {
      method: 'PATCH',
      query: { workspacePath: props.task.workspacePath },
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
    toast.add({ title: '已更新', color: 'success', icon: 'i-lucide-check-circle-2' })
    isEditing.value = false
    emit('changed')
  } catch (err) {
    toast.add({ title: '更新失败', description: err instanceof Error ? err.message : String(err), color: 'error' })
  } finally {
    isSaving.value = false
  }
}

async function handleDelete(): Promise<void> {
  if (!props.task.workspacePath) return
  const ok = await confirm({
    title: `删除任务 ${props.task.id}？`,
    description: '删除不可恢复；关联的工作流阶段会标记为悬空。'
  })
  if (!ok) return
  isDeleting.value = true
  try {
    await rawFetch(`/api/tasks/${props.task.id}`, {
      method: 'DELETE',
      query: { workspacePath: props.task.workspacePath }
    })
    toast.add({ title: '已删除', color: 'neutral', icon: 'i-lucide-trash-2' })
    emit('changed')
  } catch (err) {
    toast.add({ title: '删除失败', description: err instanceof Error ? err.message : String(err), color: 'error' })
  } finally {
    isDeleting.value = false
  }
}
</script>

<template>
  <div
    class="group relative rounded-xl border bg-white dark:bg-zinc-900 p-3.5 cursor-pointer transition-all duration-150"
    :class="isHovering || isEditing
      ? 'border-zinc-400 dark:border-zinc-600 shadow-md'
      : 'border-zinc-200/80 dark:border-zinc-800/80 shadow-xs'"
    @mouseenter="isHovering = true"
    @mouseleave="isHovering = false"
  >
    <!-- 悬停操作按钮 -->
    <div
      v-if="!isEditing"
      class="absolute top-2 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity"
    >
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-lucide-pencil"
        class="w-7 h-7 p-0 flex items-center justify-center"
        @click.stop="startEdit"
      />
      <UButton
        size="xs"
        color="error"
        variant="ghost"
        icon="i-lucide-trash-2"
        class="w-7 h-7 p-0 flex items-center justify-center"
        :loading="isDeleting"
        @click.stop="handleDelete"
      />
    </div>

    <!-- 编辑模式（内联展开） -->
    <div
      v-if="isEditing"
      class="space-y-2.5"
      @click.stop
    >
      <UInput
        v-model="editForm.title"
        size="sm"
        class="w-full"
        placeholder="标题"
      />
      <div class="grid grid-cols-2 gap-2">
        <USelect
          v-model="editForm.status"
          :items="STATUS_OPTIONS"
          size="sm"
        />
        <USelect
          v-model="editForm.priority"
          :items="PRIORITY_OPTIONS"
          size="sm"
        />
      </div>
      <UInput
        v-model="editForm.tags"
        size="sm"
        class="w-full"
        placeholder="标签（逗号分隔）"
      />
      <UTextarea
        v-model="editForm.description"
        :rows="4"
        size="sm"
        class="w-full"
        placeholder="描述"
      />
      <div class="flex justify-end gap-1.5">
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

    <!-- 展示模式 -->
    <template v-else>
      <div class="flex items-center gap-2 mb-1.5">
        <span
          class="w-2 h-2 rounded-full shrink-0"
          :class="STATUS_DOT[task.status] ?? 'bg-zinc-300'"
        />
        <span
          class="text-[11px] font-semibold shrink-0"
          :class="PRIORITY_COLOR[task.priority]"
        >{{ task.priority }}</span>
        <UBadge
          v-if="hasPendingApproval"
          color="warning"
          variant="subtle"
          size="xs"
        >
          待批红
        </UBadge>
      </div>
      <p class="text-sm font-medium text-zinc-900 dark:text-zinc-100 leading-snug line-clamp-2">
        {{ task.title }}
      </p>
      <div
        v-if="task.tags?.length"
        class="mt-1.5 flex flex-wrap gap-1"
      >
        <span
          v-for="tag in task.tags"
          :key="tag"
          class="text-[10px] px-1.5 py-0.5 rounded-full bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400"
        >#{{ tag }}</span>
      </div>
      <div class="mt-2.5 flex items-center justify-between text-[10px] text-zinc-400">
        <span class="font-mono">{{ task.id }}</span>
        <span
          v-if="task.claim"
          class="text-blue-500 dark:text-blue-400 truncate max-w-[120px]"
        >{{ task.claim.owner }}</span>
        <span>{{ fmt(task.updatedAt) }}</span>
      </div>
    </template>
  </div>
</template>
