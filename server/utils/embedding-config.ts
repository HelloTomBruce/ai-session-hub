import { logger } from './logger'
import fs from 'node:fs'
import path from 'node:path'
import { getHubDb, hubHome } from './db'

/**
 * Embedding Provider 设置存储（记忆召回语义向量，TASK-017）。
 *
 * 对齐 llm-provider-config.ts 的成熟模式：
 * - 文件优先：`~/.session-hub/embedding-provider.json`（经 hubHome() 统一入口，测试可隔离）
 * - 文件不存在时退回环境变量 HUB_EMBEDDING / HUB_EMBEDDING_URL / HUB_EMBEDDING_MODEL /
 *   HUB_EMBEDDING_API_KEY（历史 .env 用户行为不变；一旦从 UI 保存过，文件生效）
 * - 任何非法值经 normalizeSettings 收敛到契约内，不让手写坏配置炸掉保存/召回
 */

export type EmbeddingProviderType = 'off' | 'ollama' | 'openai'

export interface EmbeddingSettings {
  provider: EmbeddingProviderType
  url: string
  model: string
  apiKey: string
}

export const VALID_EMBEDDING_PROVIDERS: readonly EmbeddingProviderType[] = ['off', 'ollama', 'openai']

const CONFIG_FILE = 'embedding-provider.json'
const DEFAULT_MODEL = 'bge-m3'

const DEFAULT_SETTINGS: EmbeddingSettings = {
  provider: 'off',
  url: '',
  model: DEFAULT_MODEL,
  apiKey: ''
}

/** provider 对应的默认端点（off 无端点意义） */
export function defaultEmbeddingUrlFor(provider: EmbeddingProviderType): string {
  if (provider === 'ollama') return 'http://127.0.0.1:11434'
  if (provider === 'openai') return 'https://api.openai.com/v1'
  return ''
}

/**
 * 配置归一化：
 * - provider 不在白名单 → 退回 off
 * - provider 非 off 且 url 为空 → 按 provider 取默认端点；所有 url 去尾斜杠
 * - model 为空 → bge-m3
 */
export function normalizeEmbeddingSettings(raw: Partial<EmbeddingSettings> | null | undefined): EmbeddingSettings {
  const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) } as EmbeddingSettings
  const provider = (VALID_EMBEDDING_PROVIDERS as string[]).includes(String(merged.provider))
    ? (merged.provider as EmbeddingProviderType)
    : 'off'

  const url = String(merged.url || '').trim().replace(/\/+$/, '') || defaultEmbeddingUrlFor(provider)
  const model = String(merged.model || '').trim() || DEFAULT_MODEL
  return {
    provider,
    url,
    model,
    apiKey: String(merged.apiKey || '')
  }
}

/** 环境变量兜底（文件不存在时的历史行为；语义与旧 memory-embedding.readConfig 一致） */
export function deriveEmbeddingFromEnv(env: NodeJS.ProcessEnv = process.env): Partial<EmbeddingSettings> {
  const raw = (env.HUB_EMBEDDING || 'off').trim().toLowerCase()
  return {
    provider: raw === 'ollama' || raw === 'openai' ? (raw as EmbeddingProviderType) : 'off',
    url: env.HUB_EMBEDDING_URL?.trim() || '',
    model: env.HUB_EMBEDDING_MODEL?.trim() || '',
    apiKey: env.HUB_EMBEDDING_API_KEY?.trim() || ''
  }
}

export function getEmbeddingSettings(): EmbeddingSettings {
  const configPath = path.join(hubHome(), CONFIG_FILE)
  try {
    if (fs.existsSync(configPath)) {
      const data = fs.readFileSync(configPath, 'utf-8')
      return normalizeEmbeddingSettings(JSON.parse(data) as Partial<EmbeddingSettings>)
    }
  } catch (err) {
    logger.error('[Embedding Config] Failed to read settings:', err)
  }
  return normalizeEmbeddingSettings(deriveEmbeddingFromEnv())
}

export function saveEmbeddingSettings(
  patch: Partial<EmbeddingSettings>,
  opts: { clearApiKey?: boolean } = {}
): EmbeddingSettings {
  const current = getEmbeddingSettings()
  // 空字符串的 apiKey 视为「不修改」，避免前端留空保存把已有 key 抹掉；
  // 显式 clearApiKey=true 才是清除语义（UI 的「清除已存 Key」按钮）
  const effective: Partial<EmbeddingSettings> = { ...patch }
  if (opts.clearApiKey) {
    effective.apiKey = ''
  } else if (effective.apiKey !== undefined && String(effective.apiKey).trim() === '') {
    delete effective.apiKey
  }
  // 关键：剔除 undefined 值的键——undefined 参与展开会把已存值覆盖成 undefined
  // （表现为「留空保存静默清掉 apiKey」，路由层 optionalString 缺省即 undefined）
  const definedPatch = Object.fromEntries(
    Object.entries(effective).filter(([, v]) => v !== undefined)
  ) as Partial<EmbeddingSettings>

  const updated = normalizeEmbeddingSettings({ ...current, ...definedPatch })

  try {
    const dir = hubHome()
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    const filePath = path.join(dir, CONFIG_FILE)
    fs.writeFileSync(filePath, JSON.stringify(updated, null, 2), 'utf-8')
    // 含明文 apiKey，收敛文件权限到属主可读写
    fs.chmodSync(filePath, 0o600)
  } catch (err) {
    logger.error('[Embedding Config] Failed to save settings:', err)
  }

  return updated
}

/** apiKey 掩码（GET 回显用；不回传原文） */
export function maskEmbeddingApiKey(apiKey: string): string {
  if (!apiKey) return ''
  return `${apiKey.slice(0, 4)}••••••••${apiKey.slice(-4)}`
}

/**
 * 重嵌建议的数据驱动判定（评审 C3）：
 * provider 非 off 且「当前模型匹配的向量数 < 记忆总数」即建议重嵌——
 * 覆盖换模型、部分重嵌失败、首次启用等所有场景；全量重嵌完成后自然归 false。
 */
export function getEmbeddingVectorStatus(): { memories: number, matchedVectors: number, suggestReembed: boolean } {
  try {
    const s = getEmbeddingSettings()
    const db = getHubDb()
    if (!db) return { memories: 0, matchedVectors: 0, suggestReembed: false }
    const memories = (db.prepare('SELECT COUNT(*) AS c FROM memories').get() as { c: number }).c
    if (s.provider === 'off') return { memories, matchedVectors: 0, suggestReembed: false }
    const matchedVectors = (db.prepare('SELECT COUNT(*) AS c FROM memory_embeddings WHERE model = ?').get(s.model) as { c: number }).c
    return { memories, matchedVectors, suggestReembed: memories > 0 && matchedVectors < memories }
  } catch (err) {
    logger.error('[Embedding Config] Failed to get vector status:', err)
    return { memories: 0, matchedVectors: 0, suggestReembed: false }
  }
}
