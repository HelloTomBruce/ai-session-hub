import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import Database from 'better-sqlite3'
import type {
  SessionPlugin,
  SessionPluginManifest,
  UnifiedSession,
  SessionMessage,
  CreateSessionPayload,
  UpdateSessionPayload
} from '@session-hub/core'

interface CodexThreadRow {
  id: string
  title?: string
  name?: string
  first_user_message?: string
  preview?: string
  rollout_path?: string
  created_at?: number
  created_at_ms?: number
  updated_at?: number
  updated_at_ms?: number
  cwd?: string
  model?: string
  model_provider?: string
  tokens_used?: number
  archived?: number
}

export class CodexPlugin implements SessionPlugin {
  readonly manifest: SessionPluginManifest = {
    id: 'codex',
    headless: {
      command: 'codex',
      args: ['exec', '{promptFile}'],
      permissionArgs: {
        'read-only': ['--sandbox', 'read-only'],
        'full': ['--sandbox', 'danger-full-access']
      }
    },
    name: 'Codex App',
    category: 'app',
    icon: 'i-lucide-cpu',
    version: '1.0.0',
    description: 'OpenAI 官方 Codex 桌面客户端，支持沙箱会话与 Rollout 线程跟踪',
    author: 'Session Hub Team',
    type: 'npm',
    defaultEnabled: true
  }

  private dbPath: string

  constructor(customDbPath?: string) {
    this.dbPath = customDbPath || path.join(os.homedir(), '.codex', 'state_5.sqlite')
  }

  isAvailable(): boolean {
    return fs.existsSync(this.dbPath)
  }

  private getDb(readonly = true): Database.Database {
    return new Database(this.dbPath, { readonly, fileMustExist: true })
  }

  private findRolloutPath(id: string, storedPath?: string): string {
    if (storedPath && fs.existsSync(storedPath)) return storedPath

    const homeDir = os.homedir()
    const codexSessionsDir = path.join(homeDir, '.codex', 'sessions')
    if (fs.existsSync(codexSessionsDir)) {
      const queue = [codexSessionsDir]
      while (queue.length > 0) {
        const curr = queue.shift()!
        try {
          const entries = fs.readdirSync(curr, { withFileTypes: true })
          for (const entry of entries) {
            const full = path.join(curr, entry.name)
            if (entry.isDirectory()) {
              queue.push(full)
            } else if (entry.isFile() && entry.name.endsWith('.jsonl') && entry.name.includes(id)) {
              return full
            }
          }
        } catch {
          // ignore
        }
      }
    }

    const archDir = path.join(homeDir, '.codex', 'archived_sessions')
    if (fs.existsSync(archDir)) {
      try {
        const files = fs.readdirSync(archDir)
        for (const f of files) {
          if (f.includes(id) && f.endsWith('.jsonl')) {
            return path.join(archDir, f)
          }
        }
      } catch {
        // ignore
      }
    }

    return ''
  }

  private formatTitle(row: CodexThreadRow): string {
    if (row.title && row.title.trim()) return row.title.trim()
    if (row.name && row.name.trim()) return row.name.trim()
    let raw = row.first_user_message || row.preview || ''

    if (raw.includes('TRANSCRIPT START')) {
      const match = raw.match(/\[\d+\]\s*user:\s*([\s\S]+?)(?=\n\s*\[\d+\]|\n\s*>>>|$)/)
      if (match && match[1]) {
        raw = match[1].trim()
      }
    }

    if (raw.includes('## My request:')) {
      const reqMatch = raw.match(/##\s*My request:\s*([\s\S]+?)(?=\n\s*##|\n\s*\[|$)/)
      if (reqMatch && reqMatch[1]) {
        raw = reqMatch[1].trim()
      }
    }

    raw = raw
      .replace(/^#+\s+/gm, '')
      .replace(/\r?\n+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()

    if (raw.length > 80) {
      raw = raw.slice(0, 80) + '...'
    }

    return raw || `Codex Thread ${row.id.slice(0, 8)}`
  }

  getSessions(): UnifiedSession[] {
    if (!this.isAvailable()) return []
    let db: Database.Database | undefined
    try {
      db = this.getDb(true)
      const rows = db.prepare(`
        SELECT id, name, rollout_path, created_at, updated_at, created_at_ms, updated_at_ms, cwd, title, first_user_message, model, model_provider, tokens_used, archived, preview
        FROM threads
        WHERE (archived = 0 OR archived IS NULL)
        ORDER BY COALESCE(updated_at_ms, updated_at * 1000) DESC
      `).all() as CodexThreadRow[]

      return rows.map((row: CodexThreadRow) => {
        const createdAt = row.created_at_ms || (Number(row.created_at) * 1000)
        const updatedAt = row.updated_at_ms || (Number(row.updated_at) * 1000)
        return {
          id: row.id,
          cli: 'codex',
          category: 'app',
          title: this.formatTitle(row),
          cwd: row.cwd || '',
          createdAt,
          updatedAt,
          model: row.model || row.model_provider,
          cost: row.tokens_used ? (row.tokens_used / 1000000) * 2.5 : undefined,
          status: row.archived ? 'Archived' : 'Active',
          rawLocation: row.rollout_path || this.dbPath,
          extra: {
            rollout_path: row.rollout_path,
            tokens_used: row.tokens_used
          }
        }
      })
    } catch {
      return []
    } finally {
      if (db) db.close()
    }
  }

  getMessages(id: string, session?: UnifiedSession): SessionMessage[] {
    const rolloutPath = this.findRolloutPath(id, session?.extra?.rollout_path as string | undefined)
    const messages: SessionMessage[] = []

    if (rolloutPath && fs.existsSync(rolloutPath)) {
      try {
        const lines = fs.readFileSync(rolloutPath, 'utf-8').split('\n').filter(Boolean)
        for (const line of lines) {
          try {
            const parsed = JSON.parse(line)
            const type = parsed.type
            const payload = parsed.payload || {}

            if (type === 'response_item' && payload.type === 'message') {
              const role = payload.role || 'assistant'
              let content = ''
              if (Array.isArray(payload.content)) {
                for (const c of payload.content) {
                  if (c.text || c.input_text || c.output_text) {
                    content += (content ? '\n\n' : '') + (c.text || c.input_text || c.output_text)
                  }
                }
              }
              if (content) {
                messages.push({
                  id: payload.id,
                  role,
                  content,
                  timestamp: parsed.timestamp ? new Date(parsed.timestamp).getTime() : undefined
                })
              }
            } else if (type === 'response_item' && payload.type === 'function_call') {
              // Codex 的工具调用（exec_command / apply_patch / write_stdin ...）
              // arguments 是 JSON 字符串，解析为对象；cmd 数组额外拍平成 command 字符串，
              // 供评估证据层 / 工具时间线直接消费。
              const rawArgs = typeof payload.arguments === 'string' ? payload.arguments : ''
              let parsedArgs: Record<string, unknown> | undefined
              if (rawArgs) {
                try {
                  const v = JSON.parse(rawArgs)
                  if (v && typeof v === 'object') parsedArgs = v as Record<string, unknown>
                } catch {
                  // apply_patch 等非 JSON 文本参数原样保留
                  parsedArgs = { input: rawArgs }
                }
              }
              if (parsedArgs && Array.isArray(parsedArgs.cmd)) {
                const flat = (parsedArgs.cmd as unknown[])
                  .filter((c): c is string => typeof c === 'string')
                  .join(' ')
                if (flat) parsedArgs.command = flat
              }
              const lastMsg = messages[messages.length - 1]
              if (!lastMsg || lastMsg.role !== 'assistant') {
                messages.push({
                  id: payload.id,
                  role: 'assistant',
                  content: '',
                  timestamp: parsed.timestamp ? new Date(parsed.timestamp).getTime() : undefined
                })
              }
              const host = messages[messages.length - 1]
              if (host) {
                host.toolCalls = [
                  ...(host.toolCalls || []),
                  {
                    id: payload.call_id || payload.id,
                    name: payload.name || 'unknown',
                    type: 'function_call',
                    arguments: parsedArgs || {}
                  }
                ]
              }
            } else if (type === 'response_item' && payload.type === 'function_call_output') {
              // 按 call_id 回填工具输出（截断保护，避免缓存膨胀）
              const callId = payload.call_id
              const outputRaw = typeof payload.output === 'string'
                ? payload.output
                : JSON.stringify(payload.output ?? '')
              if (callId) {
                for (let i = messages.length - 1; i >= 0; i--) {
                  const m = messages[i]
                  const tc = m?.toolCalls?.find(t => (t.id ?? undefined) === callId)
                  if (tc) {
                    tc.output = outputRaw.length > 4000 ? `${outputRaw.slice(0, 4000)}...[truncated]` : outputRaw
                    break
                  }
                }
              }
            } else if (type === 'event_msg') {
              const item = payload.item || {}
              if (item.type === 'UserMessage' && item.content) {
                let text = ''
                for (const c of item.content) {
                  if (c.text) text += (text ? '\n\n' : '') + c.text
                }
                if (text && !messages.some(m => m.content === text)) {
                  messages.push({
                    id: item.id,
                    role: 'user',
                    content: text,
                    timestamp: parsed.timestamp ? new Date(parsed.timestamp).getTime() : undefined
                  })
                }
              } else if (item.type === 'AgentMessage' && item.content) {
                let text = ''
                for (const c of item.content) {
                  if (c.text) text += (text ? '\n\n' : '') + c.text
                }
                if (text && !messages.some(m => m.content === text)) {
                  messages.push({
                    id: item.id,
                    role: 'assistant',
                    content: text,
                    timestamp: parsed.timestamp ? new Date(parsed.timestamp).getTime() : undefined
                  })
                }
              } else if (item.type === 'Reasoning' && item.summary_text?.length) {
                const thought = item.summary_text.join('\n')
                const lastMsg = messages[messages.length - 1]
                if (lastMsg && lastMsg.role === 'assistant') {
                  lastMsg.thought = thought
                }
              }
            }
          } catch {
            // skip malformed
          }
        }
      } catch (e) {
        console.error('Error reading codex rollout jsonl:', e)
      }
    }

    if (messages.length === 0 && session) {
      messages.push({
        role: 'user',
        content: session.title,
        timestamp: session.createdAt
      })
    }

    return messages
  }

  updateSession(id: string, payload: UpdateSessionPayload): boolean {
    if (!this.isAvailable()) return false
    let db: Database.Database | undefined
    try {
      db = this.getDb(false)
      if (payload.title) {
        const res = db.prepare(`UPDATE threads SET title = ?, name = ?, updated_at_ms = ? WHERE id = ?`).run(payload.title, payload.title, Date.now(), id)
        return res.changes > 0
      }
    } catch (e) {
      console.error('[CodexPlugin] Failed updating session:', e)
    } finally {
      if (db) db.close()
    }
    return false
  }

  deleteSession(id: string): boolean {
    if (!this.isAvailable()) return false
    let db: Database.Database | undefined
    try {
      db = this.getDb(false)
      const nowSec = Math.floor(Date.now() / 1000)
      const nowMs = Date.now()
      db.prepare(`UPDATE threads SET archived = 1, archived_at = ?, updated_at = ?, updated_at_ms = ? WHERE id = ?`).run(nowSec, nowSec, nowMs, id)
      return true
    } finally {
      if (db) db.close()
    }
  }

  createSession(payload: CreateSessionPayload): UnifiedSession {
    const targetCwd = payload.cwd || os.homedir()
    const now = Date.now()
    const id = `session_${Math.random().toString(36).substring(2, 10)}_${Date.now()}`

    if (this.isAvailable()) {
      let db: Database.Database | undefined
      try {
        db = this.getDb(false)
        db.prepare(`
          INSERT INTO threads (id, rollout_path, created_at, updated_at, source, model_provider, cwd, title, sandbox_policy, approval_mode, created_at_ms, updated_at_ms)
          VALUES (?, '', ?, ?, 'app', 'openai', ?, ?, 'standard', 'auto', ?, ?)
        `).run(id, Math.floor(now / 1000), Math.floor(now / 1000), targetCwd, payload.title || 'New Codex Thread', now, now)
      } finally {
        if (db) db.close()
      }
    }

    return {
      id,
      cli: 'codex',
      category: 'app',
      title: payload.title || `Codex ${id.slice(0, 8)}`,
      cwd: targetCwd,
      createdAt: now,
      updatedAt: now,
      rawLocation: this.dbPath
    }
  }
}

export const plugin = new CodexPlugin()
export default plugin
