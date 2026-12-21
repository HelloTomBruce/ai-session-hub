<script setup lang="ts">
import type { MemoryGraphItem } from '../../server/utils/memory-types'
import { getTypeBadgeColor } from '../utils/memory-ui'

const props = defineProps<{
  item: MemoryGraphItem | null
  open: boolean
  /** 正在执行「确认提升」的记忆 id（控制按钮 loading） */
  confirmingId?: string | null
  /** 演进链条目标题解析（优先列表缓存，未收录回落为空由条目显示裸 id） */
  resolveTitle: (id: string) => string
}>()

const emit = defineEmits<{
  (e: 'update:open', v: boolean): void
  (e: 'jump' | 'delete' | 'confirm', id: string): void
}>()

const copySuccess = ref(false)

async function copyMarkdown(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    copySuccess.value = true
    setTimeout(() => {
      copySuccess.value = false
    }, 2000)
  } catch {
    copySuccess.value = false
  }
}
</script>

<template>
  <UModal
    :open="props.open"
    class="max-w-3xl"
    :ui="{ content: 'max-w-3xl sm:max-w-3xl' }"
    @update:open="emit('update:open', $event)"
  >
    <template #content>
      <div
        v-if="props.item"
        class="p-6 space-y-5"
      >
        <!-- Detail Header -->
        <div class="flex items-start justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800 pb-4">
          <div class="space-y-1.5">
            <div class="flex items-center gap-2">
              <span
                class="px-2.5 py-0.5 rounded-md text-xs font-mono font-semibold border"
                :class="getTypeBadgeColor(props.item.type)"
              >
                {{ props.item.type }}
              </span>
              <span class="text-xs text-zinc-400 font-mono">
                更新于: {{ new Date(props.item.updatedAt).toLocaleString() }}
              </span>
            </div>
            <h2 class="text-lg font-bold text-zinc-900 dark:text-zinc-100">
              {{ props.item.title }}
            </h2>
          </div>
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-lucide-x"
            size="sm"
            @click="emit('update:open', false)"
          />
        </div>

        <!-- Summary -->
        <div class="p-3.5 rounded-xl bg-violet-50/50 dark:bg-violet-950/20 border border-violet-200/60 dark:border-violet-800/60 text-xs text-violet-900 dark:text-violet-200 leading-relaxed font-medium">
          {{ props.item.summary }}
        </div>

        <!-- Evolution Chain (SUPERSEDES) -->
        <div
          v-if="(props.item.supersededByIds && props.item.supersededByIds.length > 0) || (props.item.supersededIds && props.item.supersededIds.length > 0)"
          class="space-y-2 p-3.5 rounded-xl border border-amber-200/70 bg-amber-50/60 dark:border-amber-800/50 dark:bg-amber-950/20"
        >
          <div class="text-[11px] font-semibold text-amber-600 dark:text-amber-400 flex items-center gap-1">
            <UIcon
              name="i-lucide-git-branch"
              class="w-3.5 h-3.5"
            />
            <span>演进链 (SUPERSEDES)</span>
          </div>
          <div
            v-if="props.item.supersededByIds && props.item.supersededByIds.length > 0"
            class="space-y-1"
          >
            <div class="text-[10px] font-medium text-amber-600/80 dark:text-amber-400/80">
              本记忆已被以下新版本替代（召回以链头为准）：
            </div>
            <button
              v-for="sid in props.item.supersededByIds"
              :key="`by-${sid}`"
              class="flex items-center gap-1.5 text-[11px] text-zinc-700 dark:text-zinc-300 hover:text-amber-600 dark:hover:text-amber-400 transition-colors"
              @click="emit('jump', sid)"
            >
              <UIcon
                name="i-lucide-arrow-up-right"
                class="w-3 h-3 text-amber-500 shrink-0"
              />
              <span class="truncate">{{ props.resolveTitle(sid) || sid }}</span>
              <span
                v-if="props.resolveTitle(sid)"
                class="text-zinc-400 dark:text-zinc-500 font-mono text-[10px] shrink-0"
              >{{ sid }}</span>
            </button>
          </div>
          <div
            v-if="props.item.supersededIds && props.item.supersededIds.length > 0"
            class="space-y-1"
          >
            <div class="text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
              本记忆替代了以下旧版本（已退出召回）：
            </div>
            <button
              v-for="sid in props.item.supersededIds"
              :key="`old-${sid}`"
              class="flex items-center gap-1.5 text-[11px] text-zinc-700 dark:text-zinc-300 hover:text-amber-600 dark:hover:text-amber-400 transition-colors"
              @click="emit('jump', sid)"
            >
              <UIcon
                name="i-lucide-arrow-down-right"
                class="w-3 h-3 text-zinc-400 shrink-0"
              />
              <span class="truncate">{{ props.resolveTitle(sid) || sid }}</span>
              <span
                v-if="props.resolveTitle(sid)"
                class="text-zinc-400 dark:text-zinc-500 font-mono text-[10px] shrink-0"
              >{{ sid }}</span>
            </button>
          </div>
        </div>

        <!-- Topology Entities Badges -->
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          <!-- Tech Concepts -->
          <div
            v-if="props.item.techConcepts && props.item.techConcepts.length > 0"
            class="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800/80 space-y-1.5"
          >
            <div class="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
              关联技术概念 (:TechConcept)
            </div>
            <div class="flex flex-wrap gap-1.5">
              <span
                v-for="t in props.item.techConcepts"
                :key="t.name"
                class="px-2 py-0.5 rounded text-xs font-mono bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800"
              >
                {{ t.name }}
              </span>
            </div>
          </div>

          <!-- Projects -->
          <div
            v-if="props.item.projects && props.item.projects.length > 0"
            class="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800/80 space-y-1.5"
          >
            <div class="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
              适用项目上下文 (:Project)
            </div>
            <div class="space-y-1">
              <div
                v-for="p in props.item.projects"
                :key="p.name"
                class="text-xs font-mono text-zinc-700 dark:text-zinc-300"
              >
                <span class="font-bold text-blue-600 dark:text-blue-400">{{ p.name }}</span>
                <span
                  v-if="p.cwd"
                  class="text-zinc-400 text-[11px] block truncate"
                >{{ p.cwd }}</span>
              </div>
            </div>
          </div>
        </div>

        <!-- Markdown Content -->
        <div class="space-y-1.5">
          <div class="flex items-center justify-between text-xs font-semibold text-zinc-700 dark:text-zinc-300">
            <span>详细方案与规约 (Markdown)</span>
            <button
              class="text-xs text-violet-600 dark:text-violet-400 hover:underline cursor-pointer flex items-center gap-1"
              @click="copyMarkdown(props.item.content)"
            >
              <UIcon
                :name="copySuccess ? 'i-lucide-check' : 'i-lucide-copy'"
                class="w-3.5 h-3.5"
              />
              <span>{{ copySuccess ? '已复制' : '复制全文' }}</span>
            </button>
          </div>
          <div class="p-4 rounded-xl bg-zinc-900 text-zinc-100 font-mono text-xs max-h-72 overflow-y-auto whitespace-pre-wrap leading-relaxed border border-zinc-800">
            {{ props.item.content }}
          </div>
        </div>

        <!-- Footer Actions -->
        <div class="flex items-center justify-between pt-4 border-t border-zinc-200 dark:border-zinc-800">
          <div class="flex items-center gap-2">
            <UButton
              color="error"
              variant="ghost"
              icon="i-lucide-trash-2"
              size="sm"
              @click="emit('delete', props.item.id)"
            >
              删除记忆
            </UButton>
            <UButton
              v-if="props.item.status === 'draft'"
              color="primary"
              variant="soft"
              icon="i-lucide-shield-check"
              size="sm"
              :loading="props.confirmingId === props.item.id"
              @click="emit('confirm', props.item.id)"
            >
              确认提升为正式记忆
            </UButton>
          </div>
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            @click="emit('update:open', false)"
          >
            关闭
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>
