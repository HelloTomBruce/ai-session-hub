<script setup lang="ts">
const props = defineProps<{ open?: boolean }>()

const emit = defineEmits<{ (e: 'close'): void }>()

interface PluginStatusInfo {
  manifest: {
    id: string
    name: string
    category: 'cli' | 'app'
    icon: string
    version?: string
    description?: string
    author?: string
    type?: 'builtin' | 'template-jsonl' | 'template-sqlite' | 'custom' | 'npm'
    defaultEnabled?: boolean
  }
  isAvailable: boolean
  isEnabled: boolean
  sessionCount: number
  source: 'builtin' | 'user' | 'npm'
}

const plugins = ref<PluginStatusInfo[]>([])
const isLoading = ref(false)
const isReloading = ref(false)
const togglingId = ref<string | null>(null)

const loadPlugins = async () => {
  isLoading.value = true
  try {
    const res = await $fetch<{ success: boolean, data: PluginStatusInfo[] }>('/api/plugins')
    if (res?.data) {
      plugins.value = res.data
    }
  } catch (err: unknown) {
    console.error('Failed to load plugins:', err)
  } finally {
    isLoading.value = false
  }
}

const togglePlugin = async (plugin: PluginStatusInfo) => {
  togglingId.value = plugin.manifest.id
  try {
    const nextState = !plugin.isEnabled
    const res = await $fetch<{ success: boolean, data: { id: string, enabled: boolean } }>(
      `/api/plugins/${plugin.manifest.id}/toggle`,
      {
        method: 'POST',
        body: { enabled: nextState }
      }
    )
    if (res?.success) {
      plugin.isEnabled = res.data.enabled
      await refreshNuxtData()
    }
  } catch (err: unknown) {
    console.error('Failed to toggle plugin:', err)
  } finally {
    togglingId.value = null
  }
}

const reloadPlugins = async () => {
  isReloading.value = true
  try {
    const res = await $fetch<{ success: boolean, message: string, data: PluginStatusInfo[] }>('/api/plugins/reload', {
      method: 'POST'
    })
    if (res?.data) {
      plugins.value = res.data
      await refreshNuxtData()
    }
  } catch (err: unknown) {
    console.error('Failed to reload plugins:', err)
  } finally {
    isReloading.value = false
  }
}

// 工作流执行器探测状态（RFC-003 通道 B：headless CLI 是否在场）
interface ExecutorStatus {
  id: string
  available: boolean
  version?: string
  reason?: string
}
const executors = ref<ExecutorStatus[]>([])
const executorIcon = (id: string): string => {
  const plugin = plugins.value.find(p => p.manifest.id === id)
  return plugin?.manifest.icon ?? 'i-lucide-terminal'
}

const loadExecutors = async () => {
  try {
    const res = await $fetch<{ success: boolean, executors: ExecutorStatus[] }>('/api/executors')
    if (res?.executors) executors.value = res.executors
  } catch {
    executors.value = []
  }
}

// v-if 挂载时 open 可能已为 true（切 Tab 回来），immediate 保证首载
watch(() => props.open, (open) => {
  if (open) {
    loadPlugins()
    loadExecutors()
  } else {
    refreshNuxtData()
  }
}, { immediate: true })
</script>

<template>
  <div class="space-y-4">
    <!-- 滚动由 SettingsModal 内容区统一承接；面板内不再嵌套滚动容器，避免滚动链与重绘闪烁 -->
    <!-- Help Tip -->
    <div class="p-3 rounded-lg bg-zinc-100 dark:bg-zinc-800/60 border border-zinc-200 dark:border-zinc-700/60 text-xs text-zinc-600 dark:text-zinc-300 flex items-start gap-2.5">
      <UIcon
        name="i-lucide-info"
        class="w-4 h-4 text-indigo-500 shrink-0 mt-0.5"
      />
      <div class="leading-relaxed">
        支持 11+ 款内置适配器热插拔。如需接入自定义工具，只需在 <code class="font-mono text-indigo-500 dark:text-indigo-400 bg-zinc-200 dark:bg-zinc-800 px-1 py-0.5 rounded">~/.session-hub/plugins/</code> 放入零代码声明式 JSON 配置（如 <code class="font-mono text-zinc-500">my-agent.json</code>）即可自动识别会话。
      </div>
    </div>

    <div
      v-if="isLoading"
      class="py-12 flex flex-col items-center justify-center gap-2 text-zinc-400"
    >
      <UIcon
        name="i-lucide-loader-2"
        class="w-6 h-6 animate-spin text-indigo-500"
      />
      <span class="text-xs">正在扫描本地插件环境...</span>
    </div>

    <div
      v-else
      class="divide-y divide-zinc-200 dark:divide-zinc-800 border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden bg-white dark:bg-zinc-900/50"
    >
      <div
        v-for="p in plugins"
        :key="p.manifest.id"
        class="p-3.5 flex items-center justify-between gap-4 hover:bg-zinc-50 dark:hover:bg-zinc-800/30"
      >
        <div class="flex items-center gap-3 min-w-0 flex-1">
          <div class="w-9 h-9 rounded-lg bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-zinc-700 dark:text-zinc-300 shrink-0 border border-zinc-200 dark:border-zinc-700/60">
            <UIcon
              :name="p.manifest.icon || 'i-lucide-plug'"
              class="w-5 h-5"
            />
          </div>
          <!-- 行内所有文本单向收缩：nowrap + truncate，任何宽度下行高恒定（修复滚动时徽标换行引起的高度抖动） -->
          <div class="min-w-0 flex-1 flex flex-col justify-center gap-0.5">
            <div class="flex items-center gap-2 flex-nowrap min-w-0">
              <span class="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate shrink min-w-0">{{ p.manifest.name }}</span>
              <UBadge
                :color="p.source === 'builtin' ? 'neutral' : (p.source === 'npm' ? 'info' : 'primary')"
                variant="subtle"
                size="xs"
                class="font-mono text-[10px] whitespace-nowrap shrink-0"
              >
                {{ p.source === 'builtin' ? '内置' : (p.source === 'npm' || p.manifest.type === 'npm' ? 'npm 插件' : '用户扩展') }}
              </UBadge>
              <UBadge
                v-if="p.isAvailable"
                color="success"
                variant="subtle"
                size="xs"
                class="text-[10px] whitespace-nowrap shrink-0"
              >
                已就绪 ({{ p.sessionCount }} 条)
              </UBadge>
              <UBadge
                v-else
                color="neutral"
                variant="subtle"
                size="xs"
                class="text-[10px] text-zinc-400 whitespace-nowrap shrink-0"
              >
                未检测到数据
              </UBadge>
            </div>
            <p class="text-xs text-zinc-500 dark:text-zinc-400 truncate">
              {{ p.manifest.description || p.manifest.id }}
            </p>
          </div>
        </div>

        <!-- Toggle Switch -->
        <div class="flex items-center gap-3 shrink-0">
          <USwitch
            :model-value="p.isEnabled"
            :disabled="togglingId === p.manifest.id"
            @update:model-value="() => togglePlugin(p)"
          />
        </div>
      </div>
    </div>

    <!-- 工作流执行器（通道 B：headless 接力用） -->
    <div class="pt-1">
      <div class="flex items-center gap-2 mb-2 px-1">
        <UIcon
          name="i-lucide-workflow"
          class="w-3.5 h-3.5 text-zinc-400"
        />
        <span class="text-xs font-semibold text-zinc-600 dark:text-zinc-300">工作流执行器</span>
        <span class="text-[11px] text-zinc-400">发起工作流 Run 时由此类 CLI 无头执行各阶段</span>
      </div>
      <div class="divide-y divide-zinc-200 dark:divide-zinc-800 border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden bg-white dark:bg-zinc-900/50">
        <div
          v-for="ex in executors"
          :key="ex.id"
          class="p-3 flex items-center justify-between gap-4"
        >
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-9 h-9 rounded-lg bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-zinc-700 dark:text-zinc-300 shrink-0 border border-zinc-200 dark:border-zinc-700/60">
              <UIcon
                :name="executorIcon(ex.id)"
                class="w-5 h-5"
              />
            </div>
            <div class="min-w-0 flex flex-col gap-0.5">
              <div class="flex items-center gap-2">
                <span class="text-sm font-medium text-zinc-900 dark:text-zinc-100 font-mono">{{ ex.id }}</span>
                <UBadge
                  :color="ex.available ? 'success' : 'primary'"
                  variant="subtle"
                  size="xs"
                  class="text-[10px] whitespace-nowrap shrink-0"
                >
                  {{ ex.available ? '可用' : (ex.reason?.includes('未启用') ? '插件未启用' : '不可用') }}
                </UBadge>
              </div>
              <p class="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                {{ ex.available ? (ex.version || '已检测到') : (ex.reason || '未安装或不在 PATH') }}
              </p>
            </div>
          </div>
          <span class="text-[10px] text-zinc-400 font-mono shrink-0 hidden sm:inline">
            wf-max-per-tool 1
          </span>
        </div>
        <div
          v-if="executors.length === 0"
          class="p-3 text-center text-xs text-zinc-400"
        >
          探测中…
        </div>
      </div>
    </div>
  </div>

  <div class="flex items-center justify-between w-full pt-3 mt-3 border-t border-zinc-100 dark:border-zinc-800">
    <span class="text-xs text-zinc-400 font-mono">共 {{ plugins.length }} 个适配器插件</span>
    <div class="flex items-center gap-2">
      <UButton
        color="neutral"
        variant="outline"
        size="sm"
        icon="i-lucide-refresh-cw"
        :loading="isReloading"
        @click="reloadPlugins"
      >
        重载
      </UButton>
      <UButton
        color="neutral"
        variant="outline"
        size="sm"
        @click="emit('close')"
      >
        完成
      </UButton>
    </div>
  </div>
</template>
