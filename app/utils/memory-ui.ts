/**
 * 记忆 UI 共享样式（app/components/MemoryCard.vue 与 MemoryDetailModal.vue 共用）
 */

/**
 * 类型 color 值（Tailwind 调色板名，来自 type-service/type_defs）→ 字面量 class。
 * Tailwind JIT 只扫描字面量类名，禁止 `bg-${color}-500` 式拼接（Settings/TypesPanel
 * 与 memory 页共用，勿在组件内复制本映射）。
 */
export const TYPE_COLOR_DOT: Record<string, string> = {
  blue: 'bg-blue-500',
  amber: 'bg-amber-500',
  emerald: 'bg-emerald-500',
  purple: 'bg-purple-500',
  indigo: 'bg-indigo-500',
  teal: 'bg-teal-500',
  cyan: 'bg-cyan-500',
  rose: 'bg-rose-500',
  pink: 'bg-pink-500',
  zinc: 'bg-zinc-500'
}

export const TYPE_COLOR_TEXT: Record<string, string> = {
  blue: 'text-blue-500',
  amber: 'text-amber-500',
  emerald: 'text-emerald-500',
  purple: 'text-purple-500',
  indigo: 'text-indigo-500',
  teal: 'text-teal-500',
  cyan: 'text-cyan-500',
  rose: 'text-rose-500',
  pink: 'text-pink-500',
  zinc: 'text-zinc-500'
}

/** 记忆类型徽标配色（ADR/Gotcha/... 分类色，未收录类型回落中性灰） */
export function getTypeBadgeColor(type: string): string {
  switch (type) {
    case 'ADR': return 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-800'
    case 'Gotcha': return 'bg-red-500/10 text-red-600 dark:text-red-400 border-red-200 dark:border-red-800'
    case 'BestPractice': return 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800'
    case 'Pattern': return 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-200 dark:border-purple-800'
    case 'Workflow': return 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-200 dark:border-indigo-800'
    case 'Config': return 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-200 dark:border-cyan-800'
    default: return 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700'
  }
}
