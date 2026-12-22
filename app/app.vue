<script setup lang="ts">
const config = useRuntimeConfig()
const appVersion = config.public.appVersion as string

const isMcpModalOpen = ref(false)
const isSettingsModalOpen = ref(false)
const settingsDefaultTab = ref<'plugins' | 'model' | 'types' | undefined>(undefined)
const openSettings = (tab?: 'plugins' | 'model' | 'types') => {
  settingsDefaultTab.value = tab
  isSettingsModalOpen.value = true
}

onMounted(() => {
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      navigateTo('/search')
    }
  }
  window.addEventListener('keydown', onKeyDown)
  onUnmounted(() => {
    window.removeEventListener('keydown', onKeyDown)
  })
})

useHead({
  title: 'AI Session Hub - 会话与知识管理',
  meta: [
    { name: 'viewport', content: 'width=device-width, initial-scale=1' },
    { name: 'description', content: 'AI Session Hub - 聚合管理多平台 CLI 与 Desktop Apps 的会话与知识沉淀' }
  ],
  link: [
    { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
    { rel: 'icon', href: '/favicon.ico' }
  ]
})
</script>

<template>
  <UApp>
    <div class="min-h-screen bg-neutral-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 flex flex-col font-sans selection:bg-zinc-900 selection:text-white dark:selection:bg-zinc-100 dark:selection:text-zinc-900">
      <!-- Navbar -->
      <header class="sticky top-0 z-50 bg-white/90 dark:bg-zinc-900/90 backdrop-blur border-b border-zinc-200/80 dark:border-zinc-800/80">
        <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-14 flex items-center justify-between">
          <div class="flex items-center gap-6">
            <NuxtLink
              to="/"
              class="flex items-center gap-2.5 group"
            >
              <div class="w-7 h-7 rounded-lg bg-zinc-900 dark:bg-zinc-100 flex items-center justify-center text-white dark:text-zinc-900 font-bold text-sm shadow-sm transition-transform group-hover:scale-105">
                <UIcon
                  name="i-lucide-layers"
                  class="w-4 h-4"
                />
              </div>
              <div class="flex items-center gap-2">
                <span class="font-bold text-sm tracking-tight text-zinc-900 dark:text-zinc-100">AI Session Hub</span>
                <span class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 font-medium">v{{ appVersion }}</span>
              </div>
            </NuxtLink>

            <!-- Nav Links -->
            <nav class="hidden md:flex items-center gap-0.5 lg:gap-1 flex-nowrap whitespace-nowrap">
              <NuxtLink
                to="/"
                class="flex-shrink-0"
              >
                <UButton
                  variant="ghost"
                  color="neutral"
                  size="sm"
                  icon="i-lucide-list"
                  class="whitespace-nowrap px-2.5"
                >会话</UButton>
              </NuxtLink>
              <NuxtLink
                to="/search"
                class="flex-shrink-0"
              >
                <UButton
                  variant="ghost"
                  color="neutral"
                  size="sm"
                  icon="i-lucide-search"
                  class="whitespace-nowrap px-2.5"
                >搜索</UButton>
              </NuxtLink>
              <NuxtLink
                to="/memory"
                class="flex-shrink-0"
              >
                <UButton
                  variant="ghost"
                  color="neutral"
                  size="sm"
                  icon="i-lucide-brain"
                  class="whitespace-nowrap px-2.5"
                >记忆图谱</UButton>
              </NuxtLink>
              <NuxtLink
                to="/knowledge"
                class="flex-shrink-0"
              >
                <UButton
                  variant="ghost"
                  color="neutral"
                  size="sm"
                  icon="i-lucide-sparkles"
                  class="whitespace-nowrap px-2.5"
                >知识库</UButton>
              </NuxtLink>
              <NuxtLink
                to="/insights"
                class="flex-shrink-0"
              >
                <UButton
                  variant="ghost"
                  color="neutral"
                  size="sm"
                  icon="i-lucide-line-chart"
                  class="whitespace-nowrap px-2.5"
                >洞察</UButton>
              </NuxtLink>
              <NuxtLink
                to="/projects"
                class="flex-shrink-0"
              >
                <UButton
                  variant="ghost"
                  color="neutral"
                  size="sm"
                  icon="i-lucide-folder-kanban"
                  class="whitespace-nowrap px-2.5"
                >项目</UButton>
              </NuxtLink>
              <NuxtLink
                to="/tasks"
                class="flex-shrink-0"
              >
                <UButton
                  variant="ghost"
                  color="neutral"
                  size="sm"
                  icon="i-lucide-square-kanban"
                  class="whitespace-nowrap px-2.5"
                >任务</UButton>
              </NuxtLink>
            </nav>
          </div>

          <div class="flex items-center gap-2.5">
            <!-- Clickable MCP Status Bar -->
            <button
              class="hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono bg-zinc-100 dark:bg-zinc-800/70 border border-zinc-200 dark:border-zinc-700/60 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/80 dark:hover:bg-zinc-800 transition-colors cursor-pointer select-none group"
              title="点击查看 MCP 配置示例与调用日志"
              @click="isMcpModalOpen = true"
            >
              <span class="w-2 h-2 rounded-full bg-emerald-500 group-hover:animate-ping" />
              <span class="font-medium">MCP</span>
              <span class="text-zinc-400">/api/mcp/streamable</span>
              <UIcon
                name="i-lucide-chevron-right"
                class="w-3 h-3 text-zinc-400 group-hover:translate-x-0.5 transition-transform"
              />
            </button>

            <!-- Unified Settings Button -->
            <UButton
              size="sm"
              variant="ghost"
              color="neutral"
              icon="i-lucide-settings"
              title="插件 / 模型 / 记忆类型统一设置"
              @click="openSettings()"
            >
              <span class="hidden md:inline text-xs">设置</span>
            </UButton>

            <UColorModeButton />
          </div>
        </div>
      </header>

      <!-- Main Content Area -->
      <main class="relative z-10 flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6">
        <NuxtLoadingIndicator
          color="#71717a"
          :height="2"
        />
        <NuxtPage />
      </main>

      <!-- Footer -->
      <footer class="relative z-10 border-t border-zinc-200 dark:border-zinc-800/80 py-4 text-center text-xs text-zinc-400 dark:text-zinc-500">
        AI Session Hub • 极简、高效的多源会话与知识资产沉淀平台 • 支持 MCP SSE 协议
      </footer>

      <!-- Modals -->
      <McpModal v-model:open="isMcpModalOpen" />
      <SettingsModal
        v-model:open="isSettingsModalOpen"
        :default-tab="settingsDefaultTab"
      />
      <ConfirmDialog />

      <!-- Full-Screen Ambient AI Neural Synapse & Aurora Background -->
      <FullScreenDecorations />
    </div>
  </UApp>
</template>
