<script setup lang="ts">
/**
 * 任务编辑弹窗（RFC-002）：编辑标题/描述/状态/优先级/标签/负责人。
 * 加载失败保留弹窗展示错误态，可重试或关闭。
 * 由 /tasks、/projects/[id] 的卡片铅笔按钮触发。
 */
const props = defineProps<{
  taskId: string
  workspacePath: string
}>()

const emit = defineEmits<{ close: [], saved: [] }>()

const open = computed({
  get: () => true,
  set: (v: boolean) => { if (!v) emit('close') }
})

const toast = useToast()
const { patchTask, getTask } = useTaskApi()
const isSaving = ref(false)
const loadError = ref('')

const form = reactive({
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

async function loadTask(): Promise<void> {
  loadError.value = ''
  try {
    const t = await getTask(props.taskId, props.workspacePath)
    form.title = t.title ?? ''
    form.description = t.description ?? ''
    form.status = t.status ?? 'todo'
    form.priority = t.priority ?? 'P1'
    form.tags = Array.isArray(t.tags) ? t.tags.join(', ') : ''
    form.assignee = t.assignee ?? ''
  } catch {
    loadError.value = '加载任务失败（可能已被删除或网络异常），请重试或关闭弹窗。'
  }
}

onMounted(loadTask)

async function save(): Promise<void> {
  if (!form.title.trim()) return
  isSaving.value = true
  try {
    await patchTask(props.taskId, {
      title: form.title.trim(),
      description: form.description,
      status: form.status,
      priority: form.priority,
      tags: form.tags.split(/[,，]/).map(x => x.trim()).filter(Boolean),
      assignee: form.assignee.trim() || undefined,
      actor: 'human'
    }, props.workspacePath)
    toast.add({ title: '任务已更新', color: 'success', icon: 'i-lucide-check-circle-2' })
    emit('saved')
    emit('close')
  } catch (err) {
    toast.add({ title: '更新失败', description: err instanceof Error ? err.message : String(err), color: 'error' })
  } finally {
    isSaving.value = false
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="`编辑 ${taskId}`"
    :ui="{ content: 'w-full max-w-lg' }"
  >
    <template #body>
      <div
        v-if="loadError"
        class="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 p-3 text-sm text-red-700 dark:text-red-300"
      >
        {{ loadError }}
        <div class="mt-2 flex gap-2">
          <UButton
            size="xs"
            variant="outline"
            color="neutral"
            @click="loadTask"
          >
            重试
          </UButton>
          <UButton
            size="xs"
            color="error"
            variant="ghost"
            @click="emit('close')"
          >
            关闭
          </UButton>
        </div>
      </div>
      <form
        v-else
        class="space-y-4"
        @submit.prevent="save"
      >
        <UFormField
          label="标题"
          required
        >
          <UInput
            v-model="form.title"
            class="w-full"
          />
        </UFormField>
        <div class="grid grid-cols-2 gap-3">
          <UFormField label="状态">
            <USelect
              v-model="form.status"
              :items="STATUS_OPTIONS"
              class="w-full"
            />
          </UFormField>
          <UFormField label="优先级">
            <USelect
              v-model="form.priority"
              :items="PRIORITY_OPTIONS"
              class="w-full"
            />
          </UFormField>
        </div>
        <UFormField label="标签（逗号分隔）">
          <UInput
            v-model="form.tags"
            class="w-full"
            placeholder="frontend, bugfix"
          />
        </UFormField>
        <UFormField label="负责人">
          <UInput
            v-model="form.assignee"
            class="w-full"
          />
        </UFormField>
        <UFormField label="描述">
          <UTextarea
            v-model="form.description"
            :rows="5"
            class="w-full"
          />
        </UFormField>
      </form>
    </template>
    <template
      v-if="!loadError"
      #footer
    >
      <div class="w-full flex justify-end gap-2">
        <UButton
          color="neutral"
          size="sm"
          variant="outline"
          @click="emit('close')"
        >
          取消
        </UButton>
        <UButton
          size="sm"
          class="bg-zinc-900 text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          :loading="isSaving"
          :disabled="!form.title.trim()"
          @click="save"
        >
          保存
        </UButton>
      </div>
    </template>
  </UModal>
</template>
