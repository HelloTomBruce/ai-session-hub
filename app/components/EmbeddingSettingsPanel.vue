<script setup lang="ts">
/**
 * Embedding 配置面板（记忆召回语义向量 + 批量重嵌入口）。
 *
 * 从 LlmSettingsModal 拆出（评审 C4）：本组件拥有 Embedding 域的全部状态与交互，
 * 父组件仅通过 open 触发加载、通过 expose 的 save() 在统一保存时调用；
 * save() 失败抛错由父组件按域回显（评审 C1 的分域提示）。
 */
const props = defineProps<{
  open: boolean
}>()

const toast = useToast()

interface EmbeddingSettingsForm {
  provider: 'off' | 'ollama' | 'openai'
  url: string
  model: string
  apiKey: string
  apiKeyMasked?: string
  hasKey?: boolean
}

const embedForm = ref<EmbeddingSettingsForm>({
  provider: 'off',
  url: '',
  model: 'bge-m3',
  apiKey: ''
})

const embedDefaultUrls = ref<{ ollama: string, openai: string }>({
  ollama: 'http://127.0.0.1:11434',
  openai: 'https://api.openai.com/v1'
})

/** 已保存配置快照：重嵌入口用它判断表单是否有未保存更改（重嵌只认已保存配置） */
const embedSaved = ref<{ provider: string, url: string, model: string }>({ provider: 'off', url: '', model: 'bge-m3' })
const embedConfigDirty = computed(() =>
  embedForm.value.provider !== embedSaved.value.provider
  || embedForm.value.url !== embedSaved.value.url
  || embedForm.value.model !== embedSaved.value.model
)

const embedProviderOptions = [
  { value: 'off', label: '关闭' },
  { value: 'ollama', label: '本地 Ollama' },
  { value: 'openai', label: 'OpenAI 兼容' }
] as const

const embedHint = computed(() => {
  if (embedForm.value.provider === 'off') return '不使用语义向量，召回只用词面 + 质量信号（默认，零外部依赖）'
  if (embedForm.value.provider === 'ollama') return '本地推理，数据不出本机；首次使用需先执行 ollama pull bge-m3'
  return '任意 OpenAI 兼容 /embeddings 端点（DeepSeek / 硅基流动 / 自建网关均可）'
})

const embedUrlPlaceholder = computed(() => embedDefaultUrls.value[embedForm.value.provider as 'ollama' | 'openai'] || '')

const isEmbedTesting = ref(false)
const embedTestResult = ref<{ ok: boolean, latencyMs?: number, dim?: number, model?: string, error?: string } | null>(null)

const loadEmbedSettings = async () => {
  try {
    const res = await $fetch<{ success: boolean, data: EmbeddingSettingsForm & { suggestReembed?: boolean }, defaultUrls?: { ollama: string, openai: string } }>('/api/settings/embedding')
    if (res?.defaultUrls) embedDefaultUrls.value = res.defaultUrls
    if (res?.data) {
      embedForm.value = { ...res.data, apiKey: '' } // 留空 = 保持已有 key
      embedSaved.value = { provider: res.data.provider, url: res.data.url, model: res.data.model }
      // 数据驱动判定：当前模型匹配向量数 < 记忆总数 → 建议重嵌（换模型/部分失败/首次启用）
      suggestReembed.value = res.data.suggestReembed === true
    }
  } catch (err) {
    console.error('Failed to load embedding settings:', err)
  }
}

const applyEmbedProvider = (p: string) => {
  embedForm.value.provider = p as EmbeddingSettingsForm['provider']
  embedTestResult.value = null
  // 切到具体 provider 时联动默认端点（用户仍可手改，如自建网关）
  if (p !== 'off') {
    embedForm.value.url = embedDefaultUrls.value[p as 'ollama' | 'openai']
    if (!embedForm.value.model.trim()) embedForm.value.model = 'bge-m3'
  }
}

/** Embedding 连通性自检：用表单当前值试嵌一句话（未保存也可先测再存） */
const testEmbedding = async () => {
  isEmbedTesting.value = true
  embedTestResult.value = null
  try {
    const res = await $fetch<{ ok: boolean, latencyMs?: number, dim?: number, model?: string, error?: string }>('/api/settings/embedding/test', {
      method: 'POST',
      body: {
        provider: embedForm.value.provider,
        url: embedForm.value.url,
        model: embedForm.value.model,
        ...(embedForm.value.apiKey.trim() ? { apiKey: embedForm.value.apiKey.trim() } : {})
      }
    })
    embedTestResult.value = res
  } catch (err) {
    embedTestResult.value = { ok: false, error: (err as { data?: { message?: string } } | null)?.data?.message || '测试请求失败' }
  } finally {
    isEmbedTesting.value = false
  }
}

/** 清除已保存的 apiKey（评审 C2：留空=不修改，显式 clearApiKey 才是清除语义） */
const isClearingKey = ref(false)
const clearSavedKey = async () => {
  isClearingKey.value = true
  try {
    const res = await $fetch<{ success: boolean, data: { provider: string, url: string, model: string, apiKeyMasked?: string, hasKey?: boolean } }>('/api/settings/embedding', {
      method: 'PUT',
      body: {
        provider: embedForm.value.provider,
        url: embedForm.value.url,
        model: embedForm.value.model,
        clearApiKey: true
      }
    })
    if (res?.data) {
      embedForm.value.apiKeyMasked = res.data.apiKeyMasked
      embedForm.value.hasKey = res.data.hasKey
      embedForm.value.apiKey = ''
      embedSaved.value = { provider: res.data.provider, url: res.data.url, model: res.data.model }
    }
  } catch (err) {
    toast.add({ title: (err as { data?: { message?: string } } | null | undefined)?.data?.message || '清除 Key 失败', color: 'error', icon: 'i-lucide-alert-triangle' })
  } finally {
    isClearingKey.value = false
  }
}

/**
 * 保存 Embedding 配置（父组件统一保存时调用）。
 * 成功静默返回；失败抛错（含用户可读 message），由父组件按域 toast。
 * 保存成功后重载：刷新已保存快照 + 数据驱动的重嵌建议（评审 C3）。
 */
const save = async (): Promise<void> => {
  const payload: Record<string, unknown> = {
    provider: embedForm.value.provider,
    url: embedForm.value.url,
    model: embedForm.value.model
  }
  if (embedForm.value.apiKey.trim()) payload.apiKey = embedForm.value.apiKey.trim()

  await $fetch<{ success: boolean }>('/api/settings/embedding', {
    method: 'PUT',
    body: payload
  })
  await loadEmbedSettings()
}

defineExpose({ save })

/** ===== 批量重嵌全部记忆向量（换模型后一键重建） ===== */
interface ReembedState {
  running: boolean
  total: number
  done: number
  failed: number
  model: string
  dim: number
  startedAt: number
  finishedAt: number | null
  cancelled: boolean
  provider: string
}

const reembedState = ref<ReembedState | null>(null)
const isStartingReembed = ref(false)
let reembedPollTimer: ReturnType<typeof setInterval> | null = null

/** 重嵌建议（评审 C3）：由后端按「当前模型向量数 < 记忆总数」数据驱动判定 */
const suggestReembed = ref(false)

const stopReembedPoll = () => {
  if (reembedPollTimer) {
    clearInterval(reembedPollTimer)
    reembedPollTimer = null
  }
}

const ensureReembedPoll = () => {
  if (!reembedPollTimer) reembedPollTimer = setInterval(fetchReembedState, 1200)
}

const fetchReembedState = async () => {
  try {
    const res = await $fetch<{ success: boolean, data: ReembedState }>('/api/memory/reembed')
    reembedState.value = res.data
    // 运行中自动接续轮询（覆盖「重嵌进行中重开弹窗」的场景，进度不会卡死）
    if (res.data.running) ensureReembedPoll()
    else {
      stopReembedPoll()
      // 重嵌结束后刷新建议标记：全量成功则 suggestReembed 自然归 false
      if (reembedState.value?.finishedAt) void loadEmbedSettings()
    }
  } catch {
    // 进度拉取失败不打扰用户，下轮轮询再试
  }
}

const startReembed = async () => {
  isStartingReembed.value = true
  try {
    const res = await $fetch<{ success: boolean, data: ReembedState }>('/api/memory/reembed', { method: 'POST' })
    reembedState.value = res.data
    suggestReembed.value = false
    ensureReembedPoll()
  } catch (err) {
    toast.add({ title: (err as { data?: { message?: string } } | null | undefined)?.data?.message || '重嵌启动失败', color: 'error', icon: 'i-lucide-alert-triangle' })
  } finally {
    isStartingReembed.value = false
  }
}

const cancelReembed = async () => {
  try {
    await $fetch('/api/memory/reembed', { method: 'DELETE' })
    await fetchReembedState()
  } catch {
    // 取消失败保持现状，用户可重试
  }
}

const reembedProcessed = computed(() => (reembedState.value ? reembedState.value.done + reembedState.value.failed : 0))
const reembedDurationSec = computed(() => {
  const s = reembedState.value
  if (!s?.startedAt) return 0
  const end = s.finishedAt ?? Date.now()
  return Math.max(0, Math.round((end - s.startedAt) / 1000))
})

onUnmounted(stopReembedPoll)

watch(() => props.open, (open) => {
  if (open) {
    loadEmbedSettings()
    fetchReembedState() // 重嵌进行中时重开弹窗可见进度
  } else {
    stopReembedPoll()
  }
}, { immediate: true }) // 组件随 Tab 激活才挂载，挂载时 open 已为 true，必须立即执行一次
</script>

<template>
  <div class="space-y-3 text-xs pt-1">
    <p class="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
      {{ embedHint }}
    </p>

    <!-- Provider 三态切换 -->
    <div class="flex flex-wrap gap-1.5">
      <button
        v-for="p in embedProviderOptions"
        :key="p.value"
        type="button"
        :class="[
          'px-2 py-1 rounded font-mono text-[10px] transition-colors border',
          embedForm.provider === p.value
            ? 'bg-zinc-900 text-white border-zinc-900 dark:bg-zinc-100 dark:text-zinc-900 dark:border-zinc-100'
            : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-200/60 dark:border-zinc-700 hover:bg-zinc-200 dark:hover:bg-zinc-700'
        ]"
        @click="applyEmbedProvider(p.value)"
      >
        {{ p.label }}
      </button>
    </div>

    <div
      class="grid grid-cols-2 gap-3 transition-opacity"
      :class="embedForm.provider === 'off' ? 'opacity-50' : ''"
    >
      <UFormField label="Embedding URL">
        <UInput
          v-model="embedForm.url"
          :disabled="embedForm.provider === 'off'"
          :placeholder="embedUrlPlaceholder"
          size="sm"
          class="w-full font-mono text-xs"
        />
      </UFormField>

      <UFormField label="模型名称">
        <UInput
          v-model="embedForm.model"
          :disabled="embedForm.provider === 'off'"
          placeholder="bge-m3 / BAAI/bge-m3"
          size="sm"
          class="w-full font-mono text-xs"
        />
      </UFormField>
    </div>

    <UFormField label="API Key（仅 OpenAI 兼容端点需要）">
      <div
        class="space-y-1 w-full transition-opacity"
        :class="embedForm.provider === 'off' ? 'opacity-50' : ''"
      >
        <div class="flex items-center gap-2">
          <UInput
            v-model="embedForm.apiKey"
            type="password"
            :disabled="embedForm.provider === 'off'"
            :placeholder="embedForm.hasKey ? `已配置 (${embedForm.apiKeyMasked})，留空则保持不变` : '输入 API Key (如 sk-...)'"
            size="sm"
            class="w-full font-mono text-xs"
          />
          <UButton
            v-if="embedForm.hasKey"
            size="xs"
            variant="ghost"
            color="neutral"
            icon="i-lucide-key-square"
            :loading="isClearingKey"
            @click="clearSavedKey"
          >
            清除已存 Key
          </UButton>
        </div>
        <span
          v-if="embedForm.hasKey && embedForm.provider !== 'off'"
          class="text-[10px] text-emerald-600 dark:text-emerald-400 block font-mono"
        >
          ✔ 当前已保存有效 Key: {{ embedForm.apiKeyMasked }}
        </span>
      </div>
    </UFormField>

    <!-- 连通性自检结果 -->
    <div
      v-if="embedTestResult"
      :class="[
        'rounded-lg border px-3 py-2 text-[11px] leading-relaxed',
        embedTestResult.ok
          ? 'border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
          : 'border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 text-red-700 dark:text-red-300'
      ]"
    >
      <template v-if="embedTestResult.ok">
        <div class="font-medium flex items-center gap-1.5">
          <UIcon
            name="i-lucide-check-circle"
            class="w-3.5 h-3.5"
          />
          连接成功 · {{ embedTestResult.latencyMs }}ms · 向量维度 {{ embedTestResult.dim }} · {{ embedTestResult.model }}
        </div>
      </template>
      <template v-else>
        <div class="font-medium flex items-center gap-1.5">
          <UIcon
            name="i-lucide-x-circle"
            class="w-3.5 h-3.5"
          />
          连接失败
        </div>
        <div
          class="font-mono text-[10px] mt-1 break-all opacity-80"
        >
          {{ embedTestResult.error }}
        </div>
      </template>
    </div>

    <div>
      <UButton
        size="xs"
        variant="subtle"
        color="neutral"
        icon="i-lucide-plug-zap"
        :loading="isEmbedTesting"
        :disabled="embedForm.provider === 'off'"
        @click="testEmbedding"
      >
        测试 Embedding 连接
      </UButton>
    </div>

    <!-- 批量重嵌全部记忆向量（换模型后重建语义缓存） -->
    <div
      v-if="embedForm.provider !== 'off'"
      class="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2"
    >
      <div class="font-semibold text-zinc-900 dark:text-zinc-100">
        重嵌全部记忆向量
      </div>
      <p class="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
        换模型后旧向量自动失效；按当前配置重建全部记忆的语义向量（只刷向量缓存，不改记忆内容）
      </p>
      <div
        v-if="suggestReembed"
        class="rounded-lg border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-700 dark:text-emerald-300"
      >
        模型已变更，旧向量已失效——建议立即执行下方重嵌，让语义召回对全部记忆生效。
      </div>
      <div
        v-if="embedConfigDirty"
        class="rounded-lg border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300"
      >
        表单配置尚未保存，重嵌只认已保存配置（{{ embedSaved.provider }} / {{ embedSaved.model }}）。请先点下方「保存配置」。
      </div>
      <div class="flex items-center gap-2">
        <UButton
          size="xs"
          variant="subtle"
          color="neutral"
          icon="i-lucide-refresh-ccw"
          :loading="isStartingReembed"
          :disabled="reembedState?.running || embedConfigDirty"
          @click="startReembed"
        >
          开始重嵌
        </UButton>
        <UButton
          v-if="reembedState?.running"
          size="xs"
          variant="ghost"
          color="neutral"
          icon="i-lucide-square"
          @click="cancelReembed"
        >
          取消
        </UButton>
        <span
          v-if="reembedState?.running"
          class="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono"
        >
          {{ reembedProcessed }}/{{ reembedState.total }}（失败 {{ reembedState.failed }}）…
        </span>
      </div>
      <div
        v-if="reembedState && !reembedState.running && reembedState.finishedAt"
        :class="[
          'rounded-lg border px-3 py-2 text-[11px] leading-relaxed font-mono',
          reembedState.failed > 0
            ? 'border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300'
            : 'border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
        ]"
      >
        上次结果：成功 {{ reembedState.done }} / 失败 {{ reembedState.failed }}<template v-if="reembedState.model">
          · {{ reembedState.model }} · {{ reembedState.dim }} 维
        </template> · 用时 {{ reembedDurationSec }}s<template v-if="reembedState.cancelled">
          （已取消）
        </template>
      </div>
    </div>
  </div>
</template>
