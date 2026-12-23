<script setup lang="ts">
interface ProjectSummary {
  id: string
  name: string
  rootPath: string
  description?: string
  status: string
  source?: 'auto' | 'manual'
  createdAt: string
  updatedAt: string
  taskSummary: {
    total: number
    todo: number
    inProgress: number
    review: number
    done: number
    blocked: number
    archived: number
  }
}

const toast = useToast()
const isDiscovering = ref(false)

const { data: res, refresh } = await useFetch<{ success: boolean, projects: ProjectSummary[] }>('/api/projects')

/** 手动触发一次更宽松的会话识别（minSessions=1：单会话目录也算候选） */
async function discover() {
  isDiscovering.value = true
  try {
    const r = await $fetch<{ created: Array<{ name: string }> }>('/api/projects/discover', { method: 'POST', query: { minSessions: 1 } })
    if (r.created.length > 0) {
      toast.add({ title: `识别到 ${r.created.length} 个新项目`, description: r.created.map(p => p.name).join('、'), color: 'success', icon: 'i-lucide-sparkles' })
      refresh()
    } else {
      toast.add({ title: '没有新项目可识别', color: 'neutral', icon: 'i-lucide-info' })
    }
  } catch (err) {
    toast.add({ title: '识别失败', description: err instanceof Error ? err.message : String(err), color: 'error' })
  } finally {
    isDiscovering.value = false
  }
}

const projects = computed(() => res.value?.projects ?? [])

function progress(p: ProjectSummary): { done: number, percent: number } {
  const activeTotal = Math.max(1, p.taskSummary.total - p.taskSummary.archived)
  return {
    done: p.taskSummary.done,
    percent: Math.round((p.taskSummary.done / activeTotal) * 100)
  }
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
}

const isCreateOpen = ref(false)
const createForm = reactive({ name: '', rootPath: '', description: '' })
const isCreating = ref(false)

async function createProject() {
  if (!createForm.name.trim() || !createForm.rootPath.trim()) return
  isCreating.value = true
  try {
    await $fetch('/api/projects', { method: 'POST', body: { ...createForm } })
    toast.add({ title: '项目已创建', color: 'success', icon: 'i-lucide-check-circle-2' })
    isCreateOpen.value = false
    createForm.name = ''
    createForm.rootPath = ''
    createForm.description = ''
    refresh()
  } catch (err) {
    toast.add({ title: '创建失败', description: err instanceof Error ? err.message : String(err), color: 'error' })
  } finally {
    isCreating.value = false
  }
}
</script>

<template>
  <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
    <div class="flex items-center justify-between mb-6">
      <div class="flex items-center gap-3">
        <div class="w-10 h-10 rounded-xl bg-amber-500/10 dark:bg-amber-500/20 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
          <UIcon
            name="i-lucide-folder-kanban"
            class="w-5 h-5"
          />
        </div>
        <div>
          <div class="flex items-center gap-2">
            <h1 class="text-xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
              项目
            </h1>
            <span class="text-xs px-2 py-0.5 rounded-full font-mono font-medium bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
              Projects (SQLite)
            </span>
          </div>
          <p class="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            任务、会话与决策按项目聚合，直观看到每个项目的进展
          </p>
        </div>
      </div>
      <div class="flex items-center gap-2">
        <UButton
          icon="i-lucide-search-check"
          color="neutral"
          size="sm"
          variant="outline"
          :loading="isDiscovering"
          @click="discover"
        >
          从会话识别
        </UButton>
        <UButton
          icon="i-lucide-plus"
          color="neutral"
          size="sm"
          variant="outline"
          @click="isCreateOpen = true"
        >
          新建项目
        </UButton>
      </div>
    </div>

    <div
      v-if="projects.length === 0"
      class="text-center py-16 bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200/80 dark:border-zinc-800/80 text-zinc-500 dark:text-zinc-400"
    >
      <UIcon
        name="i-lucide-folder-open"
        class="w-10 h-10 mx-auto mb-3 opacity-50"
      />
      <p>还没有项目。创建一个，或让任何 agent 在拆解任务时自动建立。</p>
    </div>

    <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
      <NuxtLink
        v-for="p in projects"
        :key="p.id"
        :to="`/projects/${p.id}`"
        class="block rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900 p-5 shadow-xs hover:border-zinc-400 dark:hover:border-zinc-600 hover:shadow-sm transition-all"
      >
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <UIcon
                name="i-lucide-folder"
                class="w-4 h-4 text-zinc-400 shrink-0"
              />
              <h2 class="font-semibold text-zinc-900 dark:text-zinc-100 truncate">{{ p.name }}</h2>
              <UBadge
                v-if="p.status === 'archived'"
                color="neutral"
                variant="subtle"
                size="xs"
              >已归档</UBadge>
              <UBadge
                v-if="p.source === 'auto'"
                color="info"
                variant="subtle"
                size="xs"
              >自动识别</UBadge>
            </div>
            <p
              class="text-xs text-zinc-500 dark:text-zinc-400 mt-1 truncate"
              :title="p.rootPath"
            >{{ p.rootPath }}</p>
          </div>
          <UBadge
            v-if="p.taskSummary.blocked > 0"
            color="error"
            variant="subtle"
            size="xs"
          >{{ p.taskSummary.blocked }} 阻塞</UBadge>
        </div>

        <div class="mt-4">
          <div class="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400 mb-1.5">
            <span>{{ progress(p).done }}/{{ p.taskSummary.total }} 完成</span>
            <span>{{ progress(p).percent }}%</span>
          </div>
          <div class="h-1.5 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
            <div
              class="h-full rounded-full bg-zinc-900 dark:bg-zinc-100"
              :style="{ width: `${progress(p).percent}%` }"
            />
          </div>
        </div>

        <div class="mt-4 flex flex-wrap gap-1.5 text-[11px]">
          <span class="px-2 py-0.5 rounded-full font-mono bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">待办 {{ p.taskSummary.todo }}</span>
          <span class="px-2 py-0.5 rounded-full font-mono bg-blue-50/80 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300">进行中 {{ p.taskSummary.inProgress }}</span>
          <span class="px-2 py-0.5 rounded-full font-mono bg-amber-50/80 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300">审查 {{ p.taskSummary.review }}</span>
          <span class="px-2 py-0.5 rounded-full font-mono bg-emerald-50/80 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">完成 {{ p.taskSummary.done }}</span>
        </div>

        <p class="text-[11px] text-zinc-400 dark:text-zinc-500 mt-3">
          更新于 {{ formatDate(p.updatedAt) }}
        </p>
      </NuxtLink>
    </div>

    <UModal
      v-model:open="isCreateOpen"
      title="新建项目"
    >
      <template #body>
        <div class="space-y-4">
          <UFormField
            label="项目名称"
            required
          >
            <UInput
              v-model="createForm.name"
              placeholder="如 session-hub"
              class="w-full"
            />
          </UFormField>
          <UFormField
            label="根目录绝对路径"
            required
          >
            <UInput
              v-model="createForm.rootPath"
              placeholder="/Users/you/code/your-project"
              class="w-full"
            />
          </UFormField>
          <UFormField label="描述">
            <UTextarea
              v-model="createForm.description"
              :rows="2"
              class="w-full"
            />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <div class="flex justify-end gap-2">
          <UButton
            variant="ghost"
            label="取消"
            @click="isCreateOpen = false"
          />
          <UButton
            :loading="isCreating"
            :disabled="!createForm.name.trim() || !createForm.rootPath.trim()"
            label="创建"
            @click="createProject"
          />
        </div>
      </template>
    </UModal>
  </div>
</template>
