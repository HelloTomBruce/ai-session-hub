<script setup lang="ts">
import type { MemoryGraphItem } from '../../server/utils/memory-types'
import { getTypeBadgeColor } from '../utils/memory-ui'

defineProps<{ item: MemoryGraphItem }>()

const emit = defineEmits<{ (e: 'open', id: string): void }>()
</script>

<template>
  <div
    class="group bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200/80 dark:border-zinc-800/80 p-4 hover:border-violet-400/80 dark:hover:border-violet-600/80 hover:shadow-md transition-all cursor-pointer flex flex-col justify-between space-y-3"
    @click="emit('open', item.id)"
  >
    <div class="space-y-2">
      <!-- Type & Meta Badges -->
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-1.5">
          <span
            class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-medium border"
            :class="getTypeBadgeColor(item.type)"
          >
            <span>{{ item.type }}</span>
          </span>
          <span
            v-if="item.status === 'draft'"
            class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-mono font-medium border border-amber-300/60 bg-amber-50 text-amber-600 dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-400"
            title="低置信或证据存疑，未进入召回池；确认后可提升为正式记忆"
          >
            <UIcon
              name="i-lucide-shield-question"
              class="w-3 h-3"
            />
            draft 待确认
          </span>
          <span
            v-if="item.supersededByIds && item.supersededByIds.length > 0"
            class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-mono font-medium border border-zinc-300/70 bg-zinc-100 text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-400"
            :title="`已有新版本替代（SUPERSEDES），召回以链头为准；点开详情查看演进链`"
          >
            <UIcon
              name="i-lucide-history"
              class="w-3 h-3"
            />
            已被替代
          </span>
        </div>
        <span class="text-[10px] text-zinc-400 font-mono">
          {{ new Date(item.updatedAt).toLocaleDateString() }}
        </span>
      </div>

      <!-- Title -->
      <h3 class="text-sm font-bold text-zinc-900 dark:text-zinc-100 line-clamp-2 group-hover:text-violet-600 dark:group-hover:text-violet-400 transition-colors">
        {{ item.title }}
      </h3>

      <!-- Summary -->
      <p class="text-xs text-zinc-500 dark:text-zinc-400 line-clamp-3 leading-relaxed">
        {{ item.summary || item.content }}
      </p>
    </div>

    <!-- Entity Chips -->
    <div class="space-y-2 pt-2 border-t border-zinc-100 dark:border-zinc-800/60">
      <!-- Tech concepts -->
      <div
        v-if="item.techConcepts && item.techConcepts.length > 0"
        class="flex flex-wrap gap-1"
      >
        <span
          v-for="tech in item.techConcepts.slice(0, 3)"
          :key="tech.name"
          class="px-1.5 py-0.5 rounded text-[10px] font-mono bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200/60 dark:border-emerald-800/60"
        >
          {{ tech.name }}
        </span>
        <span
          v-if="item.techConcepts.length > 3"
          class="text-[10px] text-zinc-400 font-mono self-center"
        >
          +{{ item.techConcepts.length - 3 }}
        </span>
      </div>

      <!-- Projects -->
      <div
        v-if="item.projects && item.projects.length > 0"
        class="flex items-center gap-1 text-[11px] text-zinc-400 font-mono"
      >
        <UIcon
          name="i-lucide-folder"
          class="w-3 h-3 text-zinc-400 shrink-0"
        />
        <span class="truncate">{{ item.projects.map(p => p.name).join(', ') }}</span>
      </div>
    </div>
  </div>
</template>
