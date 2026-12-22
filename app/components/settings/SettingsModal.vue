<script setup lang="ts">
const props = defineProps<{
  open: boolean
  /** 初始定位的设置页（?settings= 查询参数优先级更高） */
  defaultTab?: SettingsTab
}>()

const emit = defineEmits<{
  (e: 'update:open', val: boolean): void
}>()

type SettingsTab = 'plugins' | 'model' | 'types'

const isOpen = computed({
  get: () => props.open,
  set: v => emit('update:open', v)
})

const route = useRoute()

/** Tab 定义：label/图标与 Tab 键单一事实源，header 按钮组与 query 校验共用 */
const tabs: Array<{ key: SettingsTab, label: string, icon: string }> = [
  { key: 'plugins', label: '插件', icon: 'i-lucide-blocks' },
  { key: 'model', label: '模型', icon: 'i-lucide-bot' },
  { key: 'types', label: '记忆类型', icon: 'i-lucide-tags' }
]

function isSettingsTab(v: unknown): v is SettingsTab {
  return tabs.some(t => t.key === v)
}

const activeTab = ref<SettingsTab>('plugins')

// 打开时定位：URL query（?settings=model）优先于 defaultTab prop
watch(() => props.open, (open) => {
  if (!open) return
  const fromQuery = route.query.settings
  if (isSettingsTab(fromQuery)) activeTab.value = fromQuery
  else if (props.defaultTab) activeTab.value = props.defaultTab
})

const switchTab = (tab: SettingsTab) => {
  activeTab.value = tab
}
</script>

<template>
  <UModal
    v-model:open="isOpen"
    :ui="{ content: 'max-w-3xl max-h-[85vh]' }"
  >
    <template #content>
      <!-- 不透明背景：overscroll 回弹瞬间合成层会暴露滚动容器背景，透明底会闪白/黑一帧 -->
      <div class="flex flex-col h-[75vh] bg-white dark:bg-zinc-900">
        <!-- Modal Header -->
        <div class="p-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between bg-inherit">
          <div class="flex items-center gap-2.5">
            <div class="w-8 h-8 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 flex items-center justify-center">
              <UIcon
                name="i-lucide-settings"
                class="w-4 h-4"
              />
            </div>
            <h2 class="text-sm font-bold text-zinc-900 dark:text-zinc-100">
              设置
            </h2>
          </div>

          <div class="flex items-center gap-1">
            <div class="flex items-center bg-zinc-100 dark:bg-zinc-800 p-0.5 rounded-md text-xs font-medium">
              <button
                v-for="t in tabs"
                :key="t.key"
                :class="[
                  'px-3 py-1 rounded transition-all flex items-center gap-1',
                  activeTab === t.key
                    ? 'bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 shadow-xs'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
                ]"
                @click="switchTab(t.key)"
              >
                <UIcon
                  :name="t.icon"
                  class="w-3.5 h-3.5"
                />
                {{ t.label }}
              </button>
            </div>

            <UButton
              size="sm"
              variant="ghost"
              color="neutral"
              icon="i-lucide-x"
              @click="isOpen = false"
            />
          </div>
        </div>

        <!-- Tab Content：overscroll-behavior none 关闭本容器回弹（回弹边缘帧是闪烁源），阻断滚动链传导到页面 -->
        <div class="flex-1 overflow-y-auto p-4 bg-inherit [overscroll-behavior:none]">
          <SettingsPluginsPanel
            v-if="activeTab === 'plugins'"
            :open="open"
            @close="isOpen = false"
          />
          <SettingsLlmPanel
            v-else-if="activeTab === 'model'"
            :open="open"
            @close="isOpen = false"
          />
          <SettingsTypesPanel
            v-else
            :open="open"
            @close="isOpen = false"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>
