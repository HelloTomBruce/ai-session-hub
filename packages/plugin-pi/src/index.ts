import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type {
  SessionPlugin,
  SessionPluginManifest,
  UnifiedSession,
  SessionMessage,
  SessionToolCall,
  CreateSessionPayload,
  UpdateSessionPayload
} from '@session-hub/core'

interface PiTextPart {
  type: 'text'
  text: string
}

interface PiThinkingPart {
  type: 'thinking'
  thinking: string
}

interface PiToolPart {
  type: 'toolCall' | 'toolUse'
  [key: string]: unknown
}

type PiContentPart = PiTextPart | PiThinkingPart | PiToolPart

interface PiLine {
  id?: string
  type?: string
  timestamp?: string | number
  model?: string
  title?: string
  cwd?: string
  modelId?: string
  message?: {
    role?: string
    content?: string | PiContentPart[]
    model?: string
  }
}

/**
 * pi 原生消息角色清单（观测自会话 JSONL：user/assistant/system/toolResult）。
 * pi 若新增原生角色：在联合中补充 + 在 PI_ROLE_MAP 中补映射——
 * 映射完备性由编译器强制（Record<PiNativeRole, ...>），漏映射直接报类型错误。
 */
type PiNativeRole = 'user' | 'assistant' | 'system' | 'toolResult'

/** pi 原生角色 → 统一 SessionMessage 角色 */
const PI_ROLE_MAP: Record<PiNativeRole, SessionMessage['role']> = {
  user: 'user',
  assistant: 'assistant',
  system: 'system',
  toolResult: 'tool'
}

/**
 * Pi CLI 独立 npm 插件包实现
 */
export class PiPlugin implements SessionPlugin {
  readonly manifest: SessionPluginManifest = {
    id: 'pi',
    headless: {
      command: 'pi',
      args: ['-p', '{promptFile}'],
      permissionArgs: { full: ['--yolo'] },
      sessionHintRegex: 'session[ :]+([a-z0-9-]{8,})'
    },
    name: 'Pi CLI',
    category: 'cli',
    icon: 'i-lucide-terminal',
    version: '1.0.0',
    description: '轻量级多模型终端 Agent，支持树状会话、Skill 与 MCP 工具',
    author: 'Session Hub Team',
    type: 'npm',
    defaultEnabled: true
  }

  private baseDir: string

  constructor(customBaseDir?: string) {
    this.baseDir = customBaseDir || path.join(os.homedir(), '.pi', 'agent', 'sessions')
  }

  isAvailable(): boolean {
    return fs.existsSync(this.baseDir)
  }

  private readJsonl<T>(filePath: string): T[] {
    try {
      if (!fs.existsSync(filePath)) return []
      const raw = fs.readFileSync(filePath, 'utf-8')
      const lines = raw.split('\n')
      const items: T[] = []
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          items.push(JSON.parse(trimmed) as T)
        } catch {
          // ignore invalid json line
        }
      }
      return items
    } catch {
      return []
    }
  }

  getSessions(): UnifiedSession[] {
    const sessions: UnifiedSession[] = []
    if (!this.isAvailable()) return sessions

    try {
      const projectDirs = fs.readdirSync(this.baseDir)
      for (const pDir of projectDirs) {
        const fullPDir = path.join(this.baseDir, pDir)
        if (!fs.statSync(fullPDir).isDirectory()) continue

        // 递归收集会话文件：新版 pi CLI 布局为
        // <项目>/<时间戳_会话id>/<子会话id>/run-0/session.jsonl（可能任意深度），
        // 同时兼容旧版平铺 <项目>/<id>.jsonl。注意排除 subagent-artifacts 下的
        // *_transcript.jsonl（它们不是会话；之前递归扫描把它们误当成了会话）。
        const relFiles = fs.readdirSync(fullPDir, { recursive: true, encoding: 'utf-8' })
        for (const relFile of relFiles) {
          if (!relFile.endsWith('.jsonl')) continue
          const fileName = path.basename(relFile)
          const isFlatLegacy = !relFile.includes('/') && !relFile.includes('\\')
          if (fileName !== 'session.jsonl' && !isFlatLegacy) continue
          const filePath = path.join(fullPDir, relFile)
          try {
            const stat = fs.statSync(filePath)
            const lines = this.readJsonl<PiLine>(filePath)

            // 回退 id 必须全局唯一：新版所有会话文件名都是 session.jsonl，
            // 用 basename 会在缺少 session 记录时全部碰撞；用相对路径去掉扩展名兜底
            let id = relFile.replace(/\\/g, '/').replace(/\.jsonl$/, '')
            let cwd = ''
            let title = ''
            let model = ''
            let messageCount = 0

            for (const parsed of lines) {
              if (parsed.type === 'session') {
                id = parsed.id || id
                cwd = parsed.cwd || cwd
                if (parsed.title) title = parsed.title
              } else if (parsed.type === 'custom_title' && parsed.title) {
                title = parsed.title
              } else if (parsed.type === 'model_change') {
                model = parsed.modelId || model
              } else if (parsed.type === 'message') {
                messageCount++
                if (!title && parsed.message?.role === 'user') {
                  const text = typeof parsed.message.content === 'string'
                    ? parsed.message.content
                    : Array.isArray(parsed.message.content)
                      ? parsed.message.content.find((c): c is PiTextPart => c.type === 'text')?.text || ''
                      : ''
                  if (text) title = text.slice(0, 100).replace(/\n/g, ' ')
                }
              }
            }

            sessions.push({
              id,
              cli: 'pi',
              category: 'cli',
              title: title || `Pi Session ${id.slice(0, 8)}`,
              cwd: cwd || pDir.replace(/^--/, '/').replace(/--$/, '').replace(/-/g, '/'),
              createdAt: stat.birthtimeMs || stat.ctimeMs,
              updatedAt: stat.mtimeMs,
              messageCount,
              model,
              rawLocation: filePath
            })
          } catch {
            // skip unreadable session file
          }
        }
      }
    } catch {
      // ignore scanning errors
    }

    return sessions
  }

  getMessages(_id: string, session?: UnifiedSession): SessionMessage[] {
    if (!session || !fs.existsSync(session.rawLocation)) return []
    const lines = this.readJsonl<PiLine>(session.rawLocation)
    const messages: SessionMessage[] = []

    for (const parsed of lines) {
      if (parsed.type === 'message') {
        // 角色归一化：pi 原生 toolResult（工具执行结果）→ 统一 'tool'，否则会被
        // plugin-validate 白名单降级为 user，污染 FTS 角色过滤、analyzer 证据
        // 归因（role==='tool' 分支永不命中）与价值评估。
        // 未收录的新原生角色不静默映射：透传原值交 plugin-validate 兜底
        // （白名单外降级 user + 警告日志），保持对新格式的可观测性。
        const rawRole = parsed.message?.role
        const mapped = rawRole ? PI_ROLE_MAP[rawRole as PiNativeRole] : undefined
        const role: SessionMessage['role'] = mapped ?? ((rawRole || 'assistant') as SessionMessage['role'])
        let content = ''
        let thought = ''
        const toolCalls: SessionToolCall[] = []

        if (typeof parsed.message?.content === 'string') {
          content = parsed.message.content
        } else if (Array.isArray(parsed.message?.content)) {
          for (const part of parsed.message.content) {
            if (part.type === 'text') content += (content ? '\n' : '') + part.text
            if (part.type === 'thinking') thought += (thought ? '\n' : '') + part.thinking
            if (part.type === 'toolCall' || part.type === 'toolUse') toolCalls.push(part)
          }
        }

        messages.push({
          id: parsed.id,
          role,
          content: content || (thought ? `*(Thinking)*\n${thought}` : ''),
          timestamp: parsed.timestamp ? new Date(parsed.timestamp).getTime() : undefined,
          model: parsed.model || parsed.message?.model,
          toolCalls: toolCalls.length ? toolCalls : undefined,
          thought: thought || undefined
        })
      }
    }

    return messages
  }

  createSession(payload: CreateSessionPayload): UnifiedSession {
    const targetCwd = payload.cwd || os.homedir()
    const now = Date.now()
    const id = `session_${Math.random().toString(36).substring(2, 10)}_${Date.now()}`
    const folderName = `--${targetCwd.replace(/^\//, '').replace(/\//g, '-')}--`
    const piDir = path.join(this.baseDir, folderName)
    if (!fs.existsSync(piDir)) fs.mkdirSync(piDir, { recursive: true })

    const filePath = path.join(piDir, `${id}.jsonl`)
    const sessionHeader = JSON.stringify({
      type: 'session',
      version: 3,
      id,
      timestamp: new Date().toISOString(),
      cwd: targetCwd
    })

    let content = sessionHeader + '\n'
    if (payload.initialPrompt) {
      content += JSON.stringify({
        type: 'message',
        id: `msg_${Math.random().toString(36).substring(2, 8)}`,
        timestamp: new Date().toISOString(),
        message: {
          role: 'user',
          content: payload.initialPrompt,
          timestamp: Date.now()
        }
      }) + '\n'
    }

    fs.writeFileSync(filePath, content, 'utf-8')

    return {
      id,
      cli: 'pi',
      category: 'cli',
      title: payload.title || payload.initialPrompt || `Pi Session ${id.slice(0, 8)}`,
      cwd: targetCwd,
      createdAt: now,
      updatedAt: now,
      messageCount: payload.initialPrompt ? 1 : 0,
      rawLocation: filePath
    }
  }

  updateSession(id: string, payload: UpdateSessionPayload): boolean {
    if (!payload.title) return false
    const session = this.getSessions().find(s => s.id === id)
    if (!session || !fs.existsSync(session.rawLocation)) return false

    try {
      const raw = fs.readFileSync(session.rawLocation, 'utf-8')
      const lines: string[] = raw.split('\n').filter(Boolean)
      let customTitleFound = false
      const updatedLines = lines.map((line: string) => {
        try {
          const parsed = JSON.parse(line)
          if (parsed.type === 'session') {
            parsed.title = payload.title
            return JSON.stringify(parsed)
          } else if (parsed.type === 'custom_title') {
            customTitleFound = true
            parsed.title = payload.title
            parsed.updatedAt = Date.now()
            return JSON.stringify(parsed)
          }
        } catch {
          // ignore non-json line
        }
        return line
      })

      if (!customTitleFound) {
        const customTitleObj = {
          type: 'custom_title',
          title: payload.title,
          updatedAt: Date.now()
        }
        updatedLines.splice(1, 0, JSON.stringify(customTitleObj))
      }

      fs.writeFileSync(session.rawLocation, updatedLines.join('\n') + '\n', 'utf-8')
      return true
    } catch (e) {
      console.error('[PiPlugin] Failed updating session title:', e)
      return false
    }
  }

  deleteSession(id: string): boolean {
    const session = this.getSessions().find(s => s.id === id)
    if (!session || !fs.existsSync(session.rawLocation)) {
      return true
    }
    try {
      fs.unlinkSync(session.rawLocation)
      return true
    } catch {
      return true
    }
  }
}

export const plugin = new PiPlugin()
export default plugin
