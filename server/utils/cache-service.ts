import { logger } from './logger'
import fs from 'node:fs'
import crypto from 'node:crypto'
import type Database from 'better-sqlite3'
import { pluginManager } from './plugin-manager'
import { INSERT_FTS_SQL, DELETE_FTS_SQL } from './cache-schema'
import { getHubDb, hubFile } from './db'
import { searchMessages, type SearchOptions, type SearchResponse } from './cache-search'
import { tagService } from './tag-service'
import { sanitizeSessions, sanitizeMessages } from './plugin-validate'
import type { SessionToolCall, UnifiedSession, SessionMessage, PlatformType } from './types'

interface SessionCacheRow {
  id: string
  platform: string
  category?: string
  title?: string
  cwd?: string
  created_at: number
  updated_at: number
  message_count?: number
  model?: string | null
  cost?: number | null
  status?: string | null
  raw_location?: string
  extra?: string
  tags?: string
}

interface MessageCacheRow {
  id: string
  role: string
  content?: string
  thought?: string | null
  tool_calls_json?: string | null
  timestamp?: number | null
  model?: string | null
}

export interface CacheStats {
  sessions: number
  messages: number
  fts_entries: number
  last_sync_at: string | null
  schema_version: number | null
  db_exists: boolean
}

class CacheService {
  private db: Database.Database | null = null
  private initialized = false
  private segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })

  /**
   * 挂上共享连接（连接建立与 Schema 迁移统一由 db.ts 负责）
   */
  init(): void {
    if (this.initialized && this.db) return
    this.db = getHubDb()
    this.initialized = this.db !== null
  }

  /**
   * 获取底层 SQLite 数据库连接
   */
  getDb(): Database.Database | null {
    this.init()
    return this.db
  }

  /**
   * 检查缓存是否可用
   */
  isAvailable(): boolean {
    // 惰性建连：首个请求就可能走缓存路径，避免冷启动时 isAvailable() 返回 false
    // 导致调用方回退到「直接读 adapter」的慢路径（表现为 total 抖动、首屏变慢）。
    this.init()
    return this.db !== null
  }

  /**
   * 获取缓存统计信息
   */
  getStats(): CacheStats {
    if (!this.db) {
      return {
        sessions: 0, messages: 0, fts_entries: 0,
        last_sync_at: null, schema_version: null,
        db_exists: fs.existsSync(hubFile('session-hub.db'))
      }
    }

    const sessions = (this.db.prepare(
      'SELECT COUNT(*) as c FROM sessions_cache'
    ).get() as { c: number }).c

    const messages = (this.db.prepare(
      'SELECT COUNT(*) as c FROM messages_cache'
    ).get() as { c: number }).c

    let fts_entries: number
    try {
      fts_entries = (this.db.prepare(
        'SELECT COUNT(*) as c FROM fts_messages'
      ).get() as { c: number }).c
    } catch {
      fts_entries = 0
    }

    const lastSync = this.db.prepare(
      'SELECT value FROM meta WHERE key = \'last_sync_at\''
    ).get() as { value: string } | undefined

    const sv = this.db.prepare(
      'SELECT value FROM meta WHERE key = \'schema_version\''
    ).get() as { value: string } | undefined

    return {
      sessions, messages, fts_entries,
      last_sync_at: lastSync?.value || null,
      schema_version: sv ? parseInt(sv.value, 10) : null,
      db_exists: true
    }
  }

  /**
   * 中英文分词辅助
   */
  segmentText(text: string): string {
    if (!text) return ''
    try {
      const segments = Array.from(this.segmenter.segment(text))
      return segments
        .map(s => s.segment)
        .filter(s => s.trim().length > 0)
        .join(' ')
    } catch {
      return text
    }
  }

  /**
   * 提取 Tool Calls 关键摘要（用于全文检索）。
   * 优先结构化遍历参数对象收集路径/命令片段；参数不是可遍历对象时
   * 回退到字符串正则（覆盖历史插件产出的预序列化形态）。
   */
  private extractToolSummary(toolCalls?: SessionToolCall[]): string {
    if (!toolCalls || !toolCalls.length) return ''
    const parts: string[] = []
    const pathPattern = /[\w\-./\\]+\.(?:[a-zA-Z0-9]{1,10})/g
    const cmdKeys = new Set(['command', 'cmd', 'script'])

    const collectFromValue = (value: unknown, depth: number) => {
      if (parts.length >= 15 || depth > 4) return
      if (typeof value === 'string') {
        const matches = value.match(pathPattern)
        if (matches) parts.push(...matches)
      } else if (Array.isArray(value)) {
        for (const item of value.slice(0, 10)) collectFromValue(item, depth + 1)
      } else if (value && typeof value === 'object') {
        for (const [key, v] of Object.entries(value)) {
          if (parts.length >= 15) break
          if (cmdKeys.has(key.toLowerCase()) && typeof v === 'string') parts.push(v)
          else collectFromValue(v, depth + 1)
        }
      }
    }

    for (const tool of toolCalls) {
      if (parts.length >= 15) break
      const name = tool.name || tool.type || ''
      if (name) parts.push(name)
      const args = tool.arguments || tool.args || tool.input
      if (args && typeof args === 'object') {
        collectFromValue(args, 0)
      } else if (typeof args === 'string') {
        // 非标准形态（预序列化字符串）：回退正则提取
        const matches = args.match(pathPattern)
        if (matches) parts.push(...matches)
      }
    }
    return parts.slice(0, 15).join(' ')
  }

  /**
   * 计算会话内容 Hash（用于增量比对，v10 及以前的合并哈希，仅作回填兼容）
   */
  private computeHash(session: UnifiedSession): string {
    const raw = JSON.stringify({
      id: session.id,
      title: session.title,
      updatedAt: session.updatedAt,
      messageCount: session.messageCount,
      cwd: session.cwd,
      extra: session.extra
    })
    return crypto.createHash('sha256').update(raw).digest('hex')
  }

  /**
   * v11 拆分哈希：元信息哈希（标题/cwd/模型等）变化只更新会话行与 FTS 标题列，
   * 不再触发消息与 FTS 索引的全量重建；内容哈希（updatedAt + messageCount）
   * 才驱动消息级重建。
   * 已知取舍：消息「原位编辑」但 updatedAt 与条数均不变的场景检测不到
   * （各 CLI 追加式写日志，实际不出现该形态）；如未来出现需换内容指纹。
   */
  private computeMetaHash(session: UnifiedSession): string {
    const raw = JSON.stringify({
      title: session.title,
      cwd: session.cwd,
      model: session.model,
      cost: session.cost,
      status: session.status,
      extra: session.extra
    })
    return crypto.createHash('sha256').update(raw).digest('hex')
  }

  private computeContentHash(session: UnifiedSession): string {
    const raw = JSON.stringify({
      updatedAt: session.updatedAt,
      messageCount: session.messageCount
    })
    return crypto.createHash('sha256').update(raw).digest('hex')
  }

  /**
   * 执行全量/增量同步
   */
  sync(): { synced: number, total: number, errors: number } {
    this.init()
    if (!this.db) {
      return { synced: 0, total: 0, errors: 1 }
    }

    const startedAt = Date.now()
    let syncedSessions = 0
    let totalSessions = 0
    let errors = 0

    const plugins = pluginManager.getActivePlugins()
    const deletedSessionIds = this.getDeletedSessionIds()
    const pluginSummary: Array<{ id: string, sessions: number, synced: number }> = []

    for (const plugin of plugins) {
      if (!plugin.isAvailable()) continue
      let pluginSynced = 0
      let pluginSessionCount = 0

      try {
        const sessions = sanitizeSessions(plugin.getSessions(), plugin.manifest.id)
        pluginSessionCount = sessions.length
        totalSessions += sessions.length

        for (const session of sessions) {
          // 跳过已被标记删除的会话，防止底层 CLI 对账或云同步自动复活
          if (deletedSessionIds.has(`${session.cli}:${session.id}`)) {
            continue
          }

          const metaHash = this.computeMetaHash(session)
          const contentHash = this.computeContentHash(session)
          const row = this.db!.prepare(
            'SELECT data_hash, meta_hash, content_hash FROM sessions_cache WHERE id = ? AND platform = ?'
          ).get(session.id, session.cli) as { data_hash: string | null, meta_hash: string | null, content_hash: string | null } | undefined

          // v11 双哈希就绪后走拆分比对；老行（meta_hash 为 NULL）回退合并哈希一次性回填
          const comparable = row && row.meta_hash !== null
          const metaChanged = !comparable || row.meta_hash !== metaHash
          const contentChanged = !comparable || row.content_hash !== contentHash

          if (comparable && !metaChanged && !contentChanged) {
            continue
          }

          if (comparable && metaChanged && !contentChanged) {
            // 仅元信息变化：更新会话行 + FTS 标题列，零消息重建
            try {
              this.buildMetaOnlyUpsert(session, metaHash, contentHash)()
              syncedSessions++
              pluginSynced++
            } catch (err) {
              logger.error(`[Cache] Error in meta-only upsert for ${session.cli}:${session.id}:`, err)
              errors++
            }
            continue
          }

          try {
            const messages = sanitizeMessages(plugin.getMessages(session.id, session), plugin.manifest.id, session.id)
            this.buildSessionUpsert(session, messages, contentHash, metaHash)()

            // Auto-tag session
            try {
              const msgList = messages.map((m: SessionMessage) => ({ role: m.role, content: m.content }))
              tagService.autoTagSession(session.id, session.cli, session.title, msgList)
            } catch {
              // tagging is best-effort
            }

            syncedSessions++
            pluginSynced++
          } catch (err) {
            logger.error(`[Cache] Error syncing session ${session.cli}:${session.id}:`, err)
            errors++
          }
        }
      } catch (err) {
        logger.error(`[Cache] Error syncing plugin ${plugin.manifest.id}:`, err)
        errors++
      }

      pluginSummary.push({ id: plugin.manifest.id, sessions: pluginSessionCount, synced: pluginSynced })
    }

    // 更新同步时间
    this.db.prepare(
      'INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)'
    ).run('last_sync_at', new Date().toISOString())

    // 落一条同步指标（Task 7），并顺手清理过期墓碑（Task 2）
    try {
      this.db.prepare(
        'INSERT INTO sync_runs (started_at, duration_ms, synced, total, errors, skipped, plugins_json) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(startedAt, Date.now() - startedAt, syncedSessions, totalSessions, errors, totalSessions - syncedSessions, JSON.stringify(pluginSummary))
    } catch {
      // 指标落库失败不影响同步结果
    }
    this.pruneExpiredTombstones()

    return { synced: syncedSessions, total: totalSessions, errors }
  }

  /**
   * 同步所有适配器会话（别名）
   */
  syncAll(): { synced: number, total: number, errors: number } {
    return this.sync()
  }

  /**
   * 强制全量重建索引：复用 schema 迁移的既有机制，
   * 哈希置空后下次 sync 所有会话重新建索引。
   */
  rebuildAll(): { synced: number, total: number, errors: number } {
    this.init()
    this.db?.prepare('UPDATE sessions_cache SET data_hash = NULL, meta_hash = NULL, content_hash = NULL').run()
    return this.sync()
  }

  /**
   * 清理过期墓碑（默认保留 30 天）。墓碑过期后若 CLI 数据仍在，
   * 会话会在下次同步时重新出现——这是预期行为：墓碑是「防误复活」，
   * 不是「永久删除」；永久删除需在 CLI 侧删数据文件。
   */
  pruneExpiredTombstones(ttlMs = 30 * 24 * 60 * 60 * 1000): number {
    this.init()
    if (!this.db) return 0
    try {
      const cutoff = Date.now() - ttlMs
      const res = this.db.prepare('DELETE FROM deleted_sessions WHERE deleted_at < ?').run(cutoff)
      if (res.changes > 0) {
        logger.info(`[Cache] Pruned ${res.changes} expired tombstones`)
      }
      return res.changes
    } catch (err) {
      logger.error('[Cache] Error pruning tombstones:', err)
      return 0
    }
  }

  /**
   * 最近 N 次同步指标（供 stats / insights 观测）
   */
  getRecentSyncRuns(limit = 20): Array<Record<string, unknown>> {
    this.init()
    if (!this.db) return []
    try {
      return this.db.prepare(
        'SELECT * FROM sync_runs ORDER BY started_at DESC LIMIT ?'
      ).all(Math.min(Math.max(1, limit), 100)) as Array<Record<string, unknown>>
    } catch {
      return []
    }
  }

  /**
   * 构造会话列表查询的 WHERE 条件（启用插件范围 + 平台 + 关键字）。
   * 返回 null 表示无匹配范围（无启用插件或平台未启用），调用方应直接返回空结果。
   */
  private buildSessionListConditions(
    platformFilter?: string,
    searchQuery?: string
  ): { whereSql: string, params: unknown[] } | null {
    const activePlugins = pluginManager.getActivePlugins()
    const activePluginIds = activePlugins.map(p => p.manifest.id)
    if (activePluginIds.length === 0) return null

    const conditions: string[] = []
    const params: unknown[] = []

    if (platformFilter && platformFilter !== 'all') {
      if (!activePluginIds.includes(platformFilter)) {
        return null
      }
      conditions.push('platform = ?')
      params.push(platformFilter)
    } else {
      // json_each 全参数化 IN 子句：值经 JSON 绑定，无运行时 SQL 拼接
      conditions.push('platform IN (SELECT value FROM json_each(?))')
      params.push(JSON.stringify(activePluginIds))
    }

    if (searchQuery) {
      // 已知限制：前导通配 %LIKE% 无法走索引，随会话总量线性扫描；
      // 列表入口因此必须配合 limit 使用。
      conditions.push('(title LIKE ? OR cwd LIKE ? OR id LIKE ? OR model LIKE ?)')
      const like = `%${searchQuery}%`
      params.push(like, like, like, like)
    }

    return { whereSql: ' WHERE ' + conditions.join(' AND '), params }
  }

  /**
   * 从缓存中获取会话列表（仅返回当前已启用的插件会话）。
   * options.limit 缺省或 <=0 时不加 LIMIT（供洞察统计等内部全量聚合）；
   * HTTP 列表入口必须显式传入 limit，防止响应体随会话总量无界膨胀，上限 5000。
   * options.offset 用于服务端分页（需配合 limit 使用）。
   */
  getCachedSessions(platformFilter?: string, searchQuery?: string, options: { limit?: number, offset?: number } = {}): UnifiedSession[] {
    this.init()
    if (!this.db) return []

    try {
      const built = this.buildSessionListConditions(platformFilter, searchQuery)
      if (!built) return []

      let sql = `SELECT * FROM sessions_cache${built.whereSql} ORDER BY updated_at DESC`
      const params = [...built.params]

      if (options.limit && options.limit > 0) {
        sql += ' LIMIT ?'
        params.push(Math.min(Math.trunc(options.limit), 5000))
        if (options.offset && options.offset > 0) {
          sql += ' OFFSET ?'
          params.push(Math.trunc(options.offset))
        }
      }

      const rows = this.db.prepare(sql).all(...params) as SessionCacheRow[]
      return rows.map(r => this.rowToSession(r)).filter(Boolean) as UnifiedSession[]
    } catch (err) {
      logger.error('[Cache] Error reading cached sessions:', err)
      return []
    }
  }

  /**
   * 统计符合过滤条件的会话总数（与 getCachedSessions 同条件、不受 LIMIT 影响），
   * 供列表入口在数据被截断返回时仍能给出精确 total。
   */
  countCachedSessions(platformFilter?: string, searchQuery?: string): number {
    this.init()
    if (!this.db) return 0

    try {
      const built = this.buildSessionListConditions(platformFilter, searchQuery)
      if (!built) return 0

      // 与 getCachedSessions 同构：whereSql 仅由内部固定片段组成，值全部经 params 绑定
      const countSql = `SELECT COUNT(*) as c FROM sessions_cache${built.whereSql}`
      const row = this.db
        .prepare(countSql)
        .get(...built.params) as { c: number } | undefined
      return row?.c ?? 0
    } catch (err) {
      logger.error('[Cache] Error counting cached sessions:', err)
      return 0
    }
  }

  /**
   * 单会话按需增量同步到缓存
   */
  syncSingleSession(platform: PlatformType, id: string): {
    session: UnifiedSession | null
    messages: SessionMessage[]
  } {
    this.init()
    if (this.isSessionDeleted(id, platform)) {
      return { session: null, messages: [] }
    }
    const detail = pluginManager.getMessages(platform, id)
    if (!detail.session || !this.db) {
      return detail
    }

    const { session, messages } = detail
    const metaHash = this.computeMetaHash(session)
    const contentHash = this.computeContentHash(session)

    try {
      this.buildSessionUpsert(session, messages, contentHash, metaHash)()
    } catch (err) {
      logger.error('[Cache] Error in syncSingleSession:', err)
    }

    return this.getCachedSessionDetail(platform, id)
  }

  /**
   * 仅元信息变化的轻量 upsert：更新 sessions_cache 行 + FTS 标题列，
   * 不触碰 messages_cache / 不重建 FTS 内容索引。
   * 用于标题、tags 等元数据变更场景，避免上千条消息的无谓重插。
   */
  private buildMetaOnlyUpsert(session: UnifiedSession, metaHash: string, contentHash: string): () => void {
    const db = this.db!
    return db.transaction(() => {
      db.prepare(`
        UPDATE sessions_cache SET
          title = CASE WHEN ? != '' THEN ? ELSE title END,
          cwd = ?,
          model = ?,
          cost = ?,
          status = ?,
          meta_hash = ?,
          content_hash = ?,
          extra = ?
        WHERE id = ? AND platform = ?
      `).run(
        session.title, session.title,
        session.cwd,
        session.model || null,
        session.cost || null,
        session.status || null,
        metaHash,
        contentHash,
        session.extra ? JSON.stringify(session.extra) : '{}',
        session.id, session.cli
      )

      // FTS 标题列同步（标签/cwd 变化不进 FTS，保持与 updateSessionTitle 一致的处理粒度）
      try {
        const segmented = this.segmentText(session.title || '')
        db.prepare(
          'UPDATE fts_messages SET title = ? WHERE session_id = ? AND platform = ?'
        ).run(segmented, session.id, session.cli)
      } catch {
        // fts entry may be missing
      }
    })
  }

  /**
   * 会话 upsert 共用事务体（sync 与 syncSingleSession 共用）：
   * sessions_cache 行 upsert + 旧消息/FTS 清理 + 消息与分词 FTS 重建。
   * 返回事务函数，由调用方决定执行时机；autoTag 由调用方在事务外执行。
   */
  private buildSessionUpsert(session: UnifiedSession, messages: SessionMessage[], contentHash: string, metaHash?: string): () => void {
    const db = this.db!
    const legacyHash = this.computeHash(session) // v10 兼容回填
    return db.transaction(() => {
      db.prepare(`
        INSERT INTO sessions_cache
          (id, platform, category, title, cwd, model, cost, status, message_count,
           created_at, updated_at, raw_location, data_hash, meta_hash, content_hash, extra)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          platform = excluded.platform,
          category = excluded.category,
          title = CASE WHEN excluded.title != '' THEN excluded.title ELSE sessions_cache.title END,
          cwd = excluded.cwd,
          model = excluded.model,
          cost = excluded.cost,
          status = excluded.status,
          message_count = excluded.message_count,
          updated_at = excluded.updated_at,
          raw_location = excluded.raw_location,
          data_hash = excluded.data_hash,
          meta_hash = excluded.meta_hash,
          content_hash = excluded.content_hash,
          extra = excluded.extra
      `).run(
        session.id, session.cli, session.category,
        session.title, session.cwd,
        session.model || null,
        session.cost || null,
        session.status || null,
        session.messageCount || 0,
        session.createdAt, session.updatedAt,
        session.rawLocation, legacyHash,
        metaHash ?? null, contentHash,
        session.extra ? JSON.stringify(session.extra) : '{}'
      )

      // 删除旧消息与旧 FTS 索引后重建
      db.prepare(
        'DELETE FROM messages_cache WHERE session_id = ? AND platform = ?'
      ).run(session.id, session.cli)
      db.prepare(DELETE_FTS_SQL).run(session.id)

      const insertMsg = db.prepare(`
        INSERT OR REPLACE INTO messages_cache
          (id, session_id, platform, role, content, thought, tool_calls_json, timestamp, model)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      const insertFts = db.prepare(INSERT_FTS_SQL)

      const tagsStr = Array.isArray(session.extra?.tags) ? (session.extra.tags as string[]).join(' ') : ''
      const segmentedTags = this.segmentText(tagsStr)
      const segmentedTitle = this.segmentText(session.title || '')

      for (const [idx, msg] of messages.entries()) {
        const rawMsgId = msg.id || String(idx)
        const msgId = `${session.cli}_${session.id}_${rawMsgId}`
        const contentStr = typeof msg.content === 'string' ? msg.content : (msg.content ? JSON.stringify(msg.content) : '')
        const thoughtStr = typeof msg.thought === 'string' ? msg.thought : (msg.thought ? JSON.stringify(msg.thought) : null)
        const toolCallsStr = msg.toolCalls ? JSON.stringify(msg.toolCalls) : '[]'

        insertMsg.run(
          msgId, session.id, session.cli,
          msg.role || 'user', contentStr,
          thoughtStr,
          toolCallsStr,
          typeof msg.timestamp === 'number' ? msg.timestamp : null,
          msg.model ? String(msg.model) : null
        )

        if ((msg.role === 'user' || msg.role === 'assistant') && (contentStr || msg.toolCalls?.length)) {
          const toolSummary = this.extractToolSummary(msg.toolCalls)
          const fullContent = contentStr.slice(0, 50000)
          const segmentedContent = this.segmentText(fullContent)
          const segmentedToolSummary = this.segmentText(toolSummary)

          insertFts.run(
            segmentedContent,
            segmentedTitle,
            segmentedToolSummary,
            session.cwd || '',
            segmentedTags,
            rawMsgId,
            session.id,
            session.cli,
            msg.role
          )
        }
      }
    })
  }

  /**
   * 从缓存中获取单个会话详情
   */
  getCachedSessionDetail(platform: PlatformType, id: string): {
    session: UnifiedSession | null
    messages: SessionMessage[]
  } {
    this.init()
    if (!this.db) return { session: null, messages: [] }

    try {
      const srow = this.db.prepare(
        'SELECT * FROM sessions_cache WHERE id = ? AND platform = ?'
      ).get(id, platform) as SessionCacheRow | undefined

      if (!srow) return { session: null, messages: [] }

      const mrows = this.db.prepare(
        'SELECT * FROM messages_cache WHERE session_id = ? AND platform = ? ORDER BY timestamp ASC'
      ).all(id, platform) as MessageCacheRow[]

      return {
        session: this.rowToSession(srow),
        messages: mrows.map(r => this.rowToMessage(r)).filter(Boolean) as SessionMessage[]
      }
    } catch (err) {
      logger.error('[Cache] Error reading cached session detail:', err)
      return { session: null, messages: [] }
    }
  }

  /**
   * FTS5 全文搜索（支持中英文分词与多维联合过滤）
   */
  search(query: string, options: SearchOptions = {}): SearchResponse {
    this.init()
    const limit = Math.min(100, Math.max(1, options.limit ?? 20))
    if (!this.db) {
      return { results: [], total: 0, query, page: 1, pageSize: limit }
    }
    return searchMessages(this.db, this.segmenter, query, options)
  }

  private rowToSession(row: SessionCacheRow): UnifiedSession | null {
    if (!row) return null
    const extra = (row.extra ? this.safeJsonParse<Record<string, unknown>>(row.extra) : {}) as Record<string, unknown>
    if (row.tags) {
      try {
        extra.tags = JSON.parse(row.tags) as string[]
      } catch {
        extra.tags = []
      }
    }
    return {
      id: row.id,
      cli: row.platform,
      category: (row.category || 'cli') as UnifiedSession['category'],
      title: row.title || '',
      cwd: row.cwd || '',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messageCount: row.message_count || 0,
      model: row.model || undefined,
      cost: row.cost || undefined,
      status: row.status || undefined,
      rawLocation: row.raw_location || '',
      extra
    }
  }

  private rowToMessage(row: MessageCacheRow): SessionMessage | null {
    if (!row) return null
    return {
      id: row.id,
      role: row.role as SessionMessage['role'],
      content: row.content || '',
      thought: row.thought || undefined,
      toolCalls: row.tool_calls_json ? this.safeJsonParse<SessionToolCall[]>(row.tool_calls_json) as SessionToolCall[] : undefined,
      timestamp: row.timestamp || undefined,
      model: row.model || undefined
    }
  }

  private safeJsonParse<T = unknown>(str: string): T | string {
    try {
      return JSON.parse(str) as T
    } catch {
      return str
    }
  }

  /**
   * 更新缓存中指定会话的标题
   */
  updateSessionTitle(sessionId: string, platform: string, newTitle: string): boolean {
    this.init()
    if (!this.db) return false
    try {
      const tx = this.db.transaction(() => {
        this.db!.prepare(
          'UPDATE sessions_cache SET title = ?, updated_at = ? WHERE id = ? AND platform = ?'
        ).run(newTitle, Date.now(), sessionId, platform)

        try {
          const segmented = this.segmentText(newTitle)
          this.db!.prepare(
            'UPDATE fts_messages SET title = ? WHERE session_id = ? AND platform = ?'
          ).run(segmented, sessionId, platform)
        } catch {
          // fts entry may be missing
        }
      })
      tx()
      return true
    } catch (err) {
      logger.error('[Cache] Error updating session title:', err)
      return false
    }
  }

  /**
   * 从缓存中获取各平台的会话统计数量（仅统计已启用的插件）
   */
  getCachedStats(): { total: number, counts: Record<string, number> } {
    this.init()
    const counts: Record<string, number> = {}
    const activePlugins = pluginManager.getActivePlugins()
    for (const plugin of activePlugins) {
      counts[plugin.manifest.id] = 0
    }

    if (!this.db || activePlugins.length === 0) {
      return { total: 0, counts }
    }

    try {
      const activePluginIds = activePlugins.map(p => p.manifest.id)
      // json_each 全参数化 IN 子句：值经 JSON 绑定，无运行时 SQL 拼接
      const rows = this.db.prepare(
        'SELECT platform, COUNT(*) as count FROM sessions_cache WHERE platform IN (SELECT value FROM json_each(?)) GROUP BY platform'
      ).all(JSON.stringify(activePluginIds)) as { platform: string, count: number }[]

      let total = 0
      for (const row of rows) {
        if (row.platform in counts) {
          counts[row.platform] = row.count
          total += row.count
        }
      }

      return { total, counts }
    } catch (err) {
      logger.error('[Cache] Error getting cached platform stats:', err)
      return { total: 0, counts }
    }
  }

  /**
   * 从缓存中删除会话及相关消息和 FTS 索引
   */
  deleteFromCache(sessionId: string, platform: string): boolean {
    this.init()
    if (!this.db) return false
    try {
      const tx = this.db.transaction(() => {
        this.db!.prepare('DELETE FROM fts_messages WHERE session_id = ?').run(sessionId)
        this.db!.prepare('DELETE FROM messages_cache WHERE session_id = ? AND platform = ?').run(sessionId, platform)
        this.db!.prepare('DELETE FROM sessions_cache WHERE id = ? AND platform = ?').run(sessionId, platform)
        try {
          this.db!.prepare('DELETE FROM session_diagnoses WHERE session_id = ? AND platform = ?').run(sessionId, platform)
        } catch {
          // 容错：表可能尚未初始化
        }
        try {
          this.db!.prepare(
            'INSERT OR REPLACE INTO deleted_sessions (id, platform, deleted_at) VALUES (?, ?, ?)'
          ).run(sessionId, platform, Date.now())
        } catch {
          // 容错：表可能尚未初始化
        }
      })
      tx()
      return true
    } catch (err) {
      logger.error('[Cache] Error deleting from cache:', err)
      return false
    }
  }

  /**
   * 检查会话是否已被标记为删除（墓碑状态）
   */
  isSessionDeleted(sessionId: string, platform: string): boolean {
    this.init()
    if (!this.db) return false
    try {
      const row = this.db.prepare('SELECT 1 FROM deleted_sessions WHERE id = ? AND platform = ?').get(sessionId, platform)
      return Boolean(row)
    } catch {
      return false
    }
  }

  /**
   * 获取所有已被用户删除的会话集合，格式为 Set<'platform:id'>
   */
  getDeletedSessionIds(platform?: string): Set<string> {
    this.init()
    const set = new Set<string>()
    if (!this.db) return set
    try {
      const rows = platform
        ? (this.db.prepare('SELECT id, platform FROM deleted_sessions WHERE platform = ?').all(platform) as Array<{ id: string, platform: string }>)
        : (this.db.prepare('SELECT id, platform FROM deleted_sessions').all() as Array<{ id: string, platform: string }>)
      for (const row of rows) {
        set.add(`${row.platform}:${row.id}`)
      }
    } catch {
      // 容错
    }
    return set
  }

  /**
   * 恢复被标记为删除的会话（撤销墓碑）
   */
  restoreDeletedSession(sessionId: string, platform: string): boolean {
    this.init()
    if (!this.db) return false
    try {
      this.db.prepare('DELETE FROM deleted_sessions WHERE id = ? AND platform = ?').run(sessionId, platform)
      return true
    } catch {
      return false
    }
  }
}

// 导出单例
export const cacheService = new CacheService()
