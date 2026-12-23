<script setup lang="ts">
/**
 * 任务卡片（RFC-002 UI 重构）：紧凑卡片 + 悬停操作按钮（编辑/删除）。
 * 点击卡片主体 → 打开详情抽屉；编辑/删除直接在卡片上操作。
 */
interface TaskCardData {
  id: string
  title: string
  status: string
  priority: string
  tags?: string[]
  assignee?: string
  dependsOn?: string[]
  updatedAt: string
  workspacePath?: string
  claim?: { owner: string, leaseUntil: string }
  conclusions?: Array<{ id: string, summary: string, completedAt: string, source?: string }>
  decisionLog?: Array<{ id: string }>
  approvals?: Array<{ id: string, status: string }>
}

const props = defineProps<{
  task: TaskCardData
  /** 是否显示编辑/删除按钮（默认 true） */
  showActions?: boolean
}>()

const emit = defineEmits<{
  open: []
  edit: []
  delete: []
}>()

const isHovering = ref(false)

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

function fmt(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
}

const hasPendingApproval = computed(() =>
  (props.task.approvals ?? []).some(a => a.status === 'pending')
)
</script>

<template>
  <div
    class="group relative rounded-xl border bg-white dark:bg-zinc-900 p-3.5 cursor-pointer transition-all duration-150"
    :class="isHovering
      ? 'border-zinc-400 dark:border-zinc-600 shadow-md -translate-y-0.5'
      : 'border-zinc-200/80 dark:border-zinc-800/80 shadow-xs'"
    @mouseenter="isHovering = true"
    @mouseleave="isHovering = false"
    @click="emit('open')"
  >
    <!-- 悬停操作按钮 -->
    <div
      v-if="showActions !== false"
      class="absolute top-2 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity"
    >
      <UButton
        size="xs"
        color="neutral"
        variant="outline"
        icon="i-lucide-pencil"
        class="w-6 h-6 p-0"
        @click.stop="emit('edit')"
      />
      <UButton
        size="xs"
        color="error"
        variant="outline"
        icon="i-lucide-trash-2"
        class="w-6 h-6 p-0"
        @click.stop="emit('delete')"
      />
    </div>

    <!-- 状态点 + 优先级 -->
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

    <!-- 标题 -->
    <p class="text-sm font-medium text-zinc-900 dark:text-zinc-100 leading-snug line-clamp-2">
      {{ task.title }}
    </p>

    <!-- 标签 -->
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

    <!-- 底部信息 -->
    <div class="mt-2.5 flex items-center justify-between text-[10px] text-zinc-400">
      <span class="font-mono">{{ task.id }}</span>
      <span
        v-if="task.claim"
        class="text-blue-500 dark:text-blue-400 truncate max-w-[120px]"
      >
        {{ task.claim.owner }}
      </span>
      <span>{{ fmt(task.updatedAt) }}</span>
    </div>
  </div>
</template>
