<script setup lang="ts">
// 记忆类型管理面板（TASK-025）：列表 / 编辑元数据 / 合并 / 删除自定义类型。
// 数据源：/api/memory/types（定义）+ /api/memory/meta（使用计数），写入走 type-service 同名端点。
const props = defineProps<{ open?: boolean }>()

const emit = defineEmits<{ (e: 'close'): void }>()

const toast = useToast()

interface TypeDef {
  name: string
  label: string
  icon: string
  color: string
  isPreset: boolean
  createdAt: number
}

interface TypeCount {
  name: string
  count: number
}

const types = ref<TypeDef[]>([])
const counts = ref<Record<string, number>>({})
const isLoading = ref(false)

const load = async () => {
  isLoading.value = true
  try {
    const [typesRes, metaRes] = await Promise.all([
      $fetch<{ success: boolean, data: TypeDef[] }>('/api/memory/types'),
      $fetch<{ success: boolean, data: { types: TypeCount[] } }>('/api/memory/meta')
    ])
    types.value = typesRes?.data || []
    counts.value = Object.fromEntries((metaRes?.data?.types || []).map(t => [t.name, t.count]))
  } catch (err) {
    console.error('Failed to load memory types:', err)
    toast.add({ title: '类型列表加载失败', color: 'error' })
  } finally {
    isLoading.value = false
  }
}

watch(() => props.open, (open) => {
  if (open) load()
}, { immediate: true })

const sortedTypes = computed(() =>
  [...types.value].sort((a, b) => (counts.value[b.name] || 0) - (counts.value[a.name] || 0) || a.name.localeCompare(b.name))
)

/* ---------- 编辑元数据 ---------- */

const PALETTE = ['blue', 'amber', 'emerald', 'purple', 'indigo', 'teal', 'cyan', 'rose', 'pink', 'zinc'] as const

// Tailwind JIT 只扫描字面量类名，调色板必须以完整 class 字面量形式提供，不能 `bg-${c}-500` 拼接
const COLOR_DOT: Record<string, string> = {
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

const COLOR_TEXT: Record<string, string> = {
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

const ICON_CHOICES = [
  'i-lucide-shield-check',
  'i-lucide-alert-triangle',
  'i-lucide-award',
  'i-lucide-box',
  'i-lucide-git-merge',
  'i-lucide-flag',
  'i-lucide-settings',
  'i-lucide-lock',
  'i-lucide-zap',
  'i-lucide-code-2',
  'i-lucide-tag',
  'i-lucide-book-open',
  'i-lucide-wrench',
  'i-lucide-lightbulb'
] as const

const editingName = ref<string | null>(null)
const editForm = ref({ label: '', icon: '', color: '' })
const isSaving = ref(false)

function startEdit(t: TypeDef) {
  editingName.value = t.name
  editForm.value = { label: t.label, icon: t.icon, color: t.color }
}

/** 新建自定义类型：复用编辑态表单，额外要求类型名（canonicalMemoryType 归一由后端负责） */
const isCreating = ref(false)
const newTypeName = ref('')

function startCreate() {
  isCreating.value = true
  editingName.value = null
  newTypeName.value = ''
  editForm.value = { label: '', icon: 'i-lucide-tag', color: 'zinc' }
}

async function saveEdit() {
  const name = isCreating.value ? newTypeName.value.trim() : editingName.value
  if (!name) {
    toast.add({ title: '请输入类型名', color: 'warning' })
    return
  }
  isSaving.value = true
  try {
    await $fetch('/api/memory/types', {
      method: 'POST',
      body: { name, ...editForm.value }
    })
    toast.add({
      title: isCreating.value ? `类型 ${name} 已创建` : `类型 ${name} 已更新`,
      color: 'success',
      icon: 'i-lucide-check-circle'
    })
    editingName.value = null
    isCreating.value = false
    newTypeName.value = ''
    await load()
  } catch (err: unknown) {
    const msg = (err as { data?: { statusMessage?: string } })?.data?.statusMessage || '保存失败'
    toast.add({ title: msg, color: 'error' })
  } finally {
    isSaving.value = false
  }
}

/* ---------- 合并 ---------- */

const mergingSource = ref<TypeDef | null>(null)
const mergingTarget = ref('')
const isMerging = ref(false)

function startMerge(t: TypeDef) {
  mergingSource.value = t
  mergingTarget.value = ''
}

async function confirmMerge() {
  if (!mergingSource.value || !mergingTarget.value) return
  isMerging.value = true
  try {
    const res = await $fetch<{ success: boolean, data: { moved: number } }>('/api/memory/types/merge', {
      method: 'POST',
      body: { source: mergingSource.value.name, target: mergingTarget.value }
    })
    toast.add({ title: `已归并 ${res?.data?.moved ?? 0} 条记忆到 ${mergingTarget.value}`, color: 'success' })
    mergingSource.value = null
    mergingTarget.value = ''
    await load()
  } catch (err: unknown) {
    const msg = (err as { data?: { statusMessage?: string } })?.data?.statusMessage || '合并失败'
    toast.add({ title: msg, color: 'error' })
  } finally {
    isMerging.value = false
  }
}

/* ---------- 删除 ---------- */

const deletingType = ref<TypeDef | null>(null)
const isDeleting = ref(false)

async function confirmDelete() {
  if (!deletingType.value) return
  isDeleting.value = true
  try {
    await $fetch(`/api/memory/types/${encodeURIComponent(deletingType.value.name)}`, { method: 'DELETE' })
    toast.add({ title: `类型 ${deletingType.value.name} 已删除`, color: 'success' })
    deletingType.value = null
    await load()
  } catch (err: unknown) {
    const msg = (err as { data?: { statusMessage?: string } })?.data?.statusMessage || '删除失败'
    toast.add({ title: msg, color: 'error' })
  } finally {
    isDeleting.value = false
  }
}
</script>

<template>
  <div class="space-y-3">
    <!-- Help Tip -->
    <div class="p-3 rounded-lg bg-zinc-100 dark:bg-zinc-800/60 border border-zinc-200 dark:border-zinc-700/60 text-xs text-zinc-600 dark:text-zinc-300 flex items-start gap-2.5">
      <UIcon
        name="i-lucide-info"
        class="w-4 h-4 text-emerald-500 shrink-0 mt-0.5"
      />
      <div class="leading-relaxed">
        类型只承载展示元数据与归并语义，记忆的 <code class="font-mono">type</code> 字段本身开放自定义。预设类型可改标签/图标/颜色但不可删除；有存量引用的自定义类型请走「合并」归并到目标类型。
      </div>
    </div>

    <div
      v-if="isLoading"
      class="py-12 flex flex-col items-center justify-center gap-2 text-zinc-400"
    >
      <UIcon
        name="i-lucide-loader-2"
        class="w-6 h-6 animate-spin text-emerald-500"
      />
      <span class="text-xs">正在加载类型定义...</span>
    </div>

    <template v-else>
      <!-- 新建自定义类型 -->
      <div
        v-if="isCreating"
        class="p-3 rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-500/5 space-y-2.5"
      >
        <div class="flex items-center gap-2">
          <UInput
            v-model="newTypeName"
            size="sm"
            class="flex-1"
            placeholder="类型名（如 ApiDesign / Tooling，大小写不敏感归一）"
            @keydown.enter="saveEdit"
          />
          <UButton
            size="sm"
            color="neutral"
            :loading="isSaving"
            :disabled="!newTypeName.trim()"
            class="bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
            @click="saveEdit"
          >
            创建
          </UButton>
          <UButton
            size="sm"
            variant="ghost"
            color="neutral"
            @click="isCreating = false"
          >
            取消
          </UButton>
        </div>
        <div class="flex items-center gap-2 flex-wrap">
          <button
            v-for="icon in ICON_CHOICES"
            :key="icon"
            :class="[
              'w-7 h-7 rounded-md flex items-center justify-center border transition-all',
              editForm.icon === icon
                ? 'border-emerald-400 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                : 'border-zinc-200 dark:border-zinc-700 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200'
            ]"
            @click="editForm.icon = icon"
          >
            <UIcon
              :name="icon"
              class="w-4 h-4"
            />
          </button>
          <USeparator
            orientation="vertical"
            class="h-6 mx-1"
          />
          <button
            v-for="c in PALETTE"
            :key="c"
            :class="[
              'w-5 h-5 rounded-full border-2 transition-all',
              COLOR_DOT[c] ?? 'bg-zinc-500',
              editForm.color === c ? 'border-zinc-900 dark:border-white scale-110' : 'border-transparent opacity-60 hover:opacity-100'
            ]"
            @click="editForm.color = c"
          />
        </div>
      </div>

      <!-- 类型列表 -->
      <div class="divide-y divide-zinc-200 dark:divide-zinc-800 border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden bg-white dark:bg-zinc-900/50">
        <div
          v-for="t in sortedTypes"
          :key="t.name"
          class="p-3 flex items-center gap-3 hover:bg-zinc-50 dark:hover:bg-zinc-800/30"
        >
          <template v-if="editingName === t.name">
            <!-- 编辑态 -->
            <div class="flex-1 space-y-2.5">
              <div class="flex items-center gap-2">
                <UInput
                  v-model="editForm.label"
                  size="sm"
                  class="flex-1"
                  placeholder="显示名称"
                />
                <UButton
                  size="sm"
                  color="neutral"
                  :loading="isSaving"
                  class="bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                  @click="saveEdit"
                >
                  保存
                </UButton>
                <UButton
                  size="sm"
                  variant="ghost"
                  color="neutral"
                  @click="editingName = null"
                >
                  取消
                </UButton>
              </div>
              <div class="flex items-center gap-2 flex-wrap">
                <button
                  v-for="icon in ICON_CHOICES"
                  :key="icon"
                  :class="[
                    'w-7 h-7 rounded-md flex items-center justify-center border transition-all',
                    editForm.icon === icon
                      ? 'border-emerald-400 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                      : 'border-zinc-200 dark:border-zinc-700 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200'
                  ]"
                  @click="editForm.icon = icon"
                >
                  <UIcon
                    :name="icon"
                    class="w-4 h-4"
                  />
                </button>
                <USeparator
                  orientation="vertical"
                  class="h-6 mx-1"
                />
                <button
                  v-for="c in PALETTE"
                  :key="c"
                  :class="[
                    'w-5 h-5 rounded-full border-2 transition-all',
                    COLOR_DOT[c] ?? 'bg-zinc-500',
                    editForm.color === c ? 'border-zinc-900 dark:border-white scale-110' : 'border-transparent opacity-60 hover:opacity-100'
                  ]"
                  @click="editForm.color = c"
                />
              </div>
            </div>
          </template>

          <template v-else-if="mergingSource?.name === t.name">
            <!-- 合并态 -->
            <div class="flex-1 flex items-center gap-2 flex-wrap text-xs">
              <UBadge
                color="warning"
                variant="subtle"
                size="xs"
              >
                合并源
              </UBadge>
              <span class="text-zinc-600 dark:text-zinc-300">把 <b>{{ t.name }}</b> 的 {{ counts[t.name] || 0 }} 条记忆归并到</span>
              <USelectMenu
                v-model="mergingTarget"
                :items="sortedTypes.filter(x => x.name !== t.name).map(x => x.name)"
                placeholder="选择目标类型"
                size="sm"
                class="w-44"
              />
              <UButton
                size="sm"
                color="warning"
                :loading="isMerging"
                :disabled="!mergingTarget"
                @click="confirmMerge"
              >
                确认归并
              </UButton>
              <UButton
                size="sm"
                variant="ghost"
                color="neutral"
                @click="mergingSource = null"
              >
                取消
              </UButton>
            </div>
          </template>

          <template v-else>
            <!-- 展示态 -->
            <UIcon
              :name="t.icon"
              class="w-5 h-5 shrink-0"
              :class="COLOR_TEXT[t.color] || 'text-zinc-500'"
            />
            <div class="flex-1 min-w-0">
              <div class="flex items-center gap-2 flex-nowrap min-w-0">
                <span class="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate shrink min-w-0">{{ t.label }}</span>
                <span class="text-[10px] font-mono text-zinc-400 whitespace-nowrap shrink-0">{{ t.name }}</span>
                <UBadge
                  v-if="t.isPreset"
                  color="neutral"
                  variant="subtle"
                  size="xs"
                >
                  预设
                </UBadge>
              </div>
            </div>
            <span class="text-xs text-zinc-400 font-mono shrink-0">{{ counts[t.name] || 0 }} 条</span>
            <div class="flex items-center gap-1 shrink-0">
              <UButton
                size="xs"
                variant="ghost"
                color="neutral"
                icon="i-lucide-pencil"
                title="编辑标签 / 图标 / 颜色"
                @click="startEdit(t)"
              />
              <UButton
                size="xs"
                variant="ghost"
                color="neutral"
                icon="i-lucide-arrow-right-left"
                title="合并到其他类型"
                :disabled="(counts[t.name] || 0) === 0 && !t.isPreset"
                @click="startMerge(t)"
              />
              <UButton
                v-if="!t.isPreset"
                size="xs"
                variant="ghost"
                color="neutral"
                icon="i-lucide-trash-2"
                title="删除（需无记忆引用）"
                :disabled="(counts[t.name] || 0) > 0"
                @click="deletingType = t"
              />
            </div>
          </template>
        </div>
      </div>

      <!-- Footer -->
      <div class="flex items-center justify-between pt-3 border-t border-zinc-100 dark:border-zinc-800">
        <span class="text-xs text-zinc-400 font-mono">共 {{ types.length }} 个类型（{{ types.filter(x => !x.isPreset).length }} 个自定义）</span>
        <div class="flex items-center gap-2">
          <UButton
            size="sm"
            variant="outline"
            color="neutral"
            icon="i-lucide-plus"
            :disabled="isCreating"
            @click="startCreate"
          >
            新增类型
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

    <!-- 删除确认 -->
    <UModal
      :open="!!deletingType"
      :ui="{ content: 'max-w-sm' }"
      @update:open="(v: boolean) => { if (!v) deletingType = null }"
    >
      <template #content>
        <div class="p-5 space-y-3">
          <h3 class="text-sm font-bold text-zinc-900 dark:text-zinc-100">
            删除类型「{{ deletingType?.name }}」？
          </h3>
          <p class="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
            仅删除类型定义（显示名/图标），不影响任何记忆数据。该类型之后新保存的记忆将归入默认分类。
          </p>
          <div class="flex justify-end gap-2">
            <UButton
              size="sm"
              variant="ghost"
              color="neutral"
              @click="deletingType = null"
            >
              取消
            </UButton>
            <UButton
              size="sm"
              color="error"
              :loading="isDeleting"
              @click="confirmDelete"
            >
              删除
            </UButton>
          </div>
        </div>
      </template>
    </UModal>
  </div>
</template>
