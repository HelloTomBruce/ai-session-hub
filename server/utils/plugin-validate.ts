import { logger } from './logger'
import type { UnifiedSession, SessionMessage } from './types'

/**
 * 插件输出轻量校验（Task 3：格式漂移防御）。
 *
 * 背景：各 CLI 插件读宿主工具的本地数据目录，CLI 升级后格式可能漂移
 * （字段缺失、类型变化）。漂移数据进缓存后会污染列表页 / FTS / 洞察。
 * 这里在 plugin 与 cache 之间加一道零依赖的形状校验：
 *   - 硬错误（id 非字符串、createdAt 非数字等）：剔除该条并记日志
 *   - 软问题（title 缺失、messageCount 异常等）：兜底修正，不剔除
 *
 * 与 server/utils/validate.ts 的分工：那是 HTTP 入参校验（抛 400），
 * 这是插件输出校验（best-effort 清洗 + 观测日志），不做业务校验。
 */

const MAX_SESSION_ID_LEN = 512
const MAX_TITLE_LEN = 1024
const MAX_CONTENT_LEN = 2_000_000

function asString(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v
  if (v == null) return fallback
  return String(v)
}

function asNumber(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

/** 校验并清洗单个会话；返回 null 表示硬错误、应剔除 */
export function sanitizeSession(raw: unknown, pluginId: string): UnifiedSession | null {
  if (!raw || typeof raw !== 'object') {
    logger.warn(`[PluginValidate] ${pluginId}: session is not an object, dropped`)
    return null
  }
  const s = raw as Record<string, unknown>

  const id = s.id
  const cli = s.cli
  if (typeof id !== 'string' || !id || id.length > MAX_SESSION_ID_LEN) {
    logger.warn(`[PluginValidate] ${pluginId}: invalid session id (${typeof id}), dropped`)
    return null
  }
  if (typeof cli !== 'string' || !cli) {
    logger.warn(`[PluginValidate] ${pluginId}: session ${id} missing cli, dropped`)
    return null
  }
  if (typeof s.createdAt !== 'number' || typeof s.updatedAt !== 'number') {
    logger.warn(`[PluginValidate] ${pluginId}: session ${id} has non-numeric timestamps, dropped`)
    return null
  }

  return {
    id,
    cli,
    category: s.category === 'app' ? 'app' : 'cli',
    title: asString(s.title).slice(0, MAX_TITLE_LEN),
    cwd: asString(s.cwd),
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    messageCount: asNumber(s.messageCount),
    model: typeof s.model === 'string' ? s.model : undefined,
    cost: typeof s.cost === 'number' ? s.cost : undefined,
    status: typeof s.status === 'string' ? s.status : undefined,
    rawLocation: asString(s.rawLocation),
    extra: (s.extra && typeof s.extra === 'object' ? s.extra : {}) as Record<string, unknown>
  }
}

const VALID_ROLES = new Set(['user', 'assistant', 'system', 'tool'])

/** 校验并清洗单条消息；返回 null 表示应剔除 */
export function sanitizeMessage(raw: unknown, pluginId: string, sessionId: string): SessionMessage | null {
  if (!raw || typeof raw !== 'object') {
    logger.warn(`[PluginValidate] ${pluginId}: message in ${sessionId} is not an object, dropped`)
    return null
  }
  const m = raw as Record<string, unknown>

  const role = asString(m.role, 'user')
  if (!VALID_ROLES.has(role)) {
    logger.warn(`[PluginValidate] ${pluginId}: message in ${sessionId} has unknown role "${role}", kept as user`)
  }

  let content: string
  if (typeof m.content === 'string') {
    content = m.content
  } else if (m.content == null) {
    content = ''
  } else {
    try {
      content = JSON.stringify(m.content)
    } catch {
      content = ''
    }
  }
  if (content.length > MAX_CONTENT_LEN) {
    logger.warn(`[PluginValidate] ${pluginId}: oversized message content (${content.length} chars) in ${sessionId}, truncated`)
    content = content.slice(0, MAX_CONTENT_LEN)
  }

  return {
    id: typeof m.id === 'string' ? m.id : undefined,
    role: (VALID_ROLES.has(role) ? role : 'user') as SessionMessage['role'],
    content,
    thought: typeof m.thought === 'string' ? m.thought : undefined,
    toolCalls: Array.isArray(m.toolCalls) ? m.toolCalls as SessionMessage['toolCalls'] : undefined,
    timestamp: typeof m.timestamp === 'number' ? m.timestamp : undefined,
    model: typeof m.model === 'string' ? m.model : undefined
  }
}

/** 批量清洗会话列表，返回合法子集 */
export function sanitizeSessions(rawList: unknown, pluginId: string): UnifiedSession[] {
  if (!Array.isArray(rawList)) {
    logger.warn(`[PluginValidate] ${pluginId}: getSessions() did not return an array`)
    return []
  }
  const out: UnifiedSession[] = []
  for (const raw of rawList) {
    const s = sanitizeSession(raw, pluginId)
    if (s) out.push(s)
  }
  if (out.length < rawList.length) {
    logger.warn(`[PluginValidate] ${pluginId}: dropped ${rawList.length - out.length}/${rawList.length} invalid sessions`)
  }
  return out
}

/** 批量清洗消息列表，返回合法子集 */
export function sanitizeMessages(rawList: unknown, pluginId: string, sessionId: string): SessionMessage[] {
  if (!Array.isArray(rawList)) return []
  const out: SessionMessage[] = []
  for (const raw of rawList) {
    const m = sanitizeMessage(raw, pluginId, sessionId)
    if (m) out.push(m)
  }
  return out
}
