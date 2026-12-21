import { logger } from './logger'
import { normalizeTitleForDedup, contentSimilarity, memorySimilarity, canonicalMemoryType, deriveConfidence } from './harvest-dedup'
import { tokenizeRecallQuery, parseRecallWeights, rankRecallCandidates } from './recall-ranking'
import { embedText, upsertMemoryVector, deleteMemoryVector, getMemoryVectors } from './memory-embedding'
import { getGraphVisualizationData } from './memory-graph'
import { recallStats } from './recall-stats'
import { getHubDb } from './db'
import type {
  MemoryGraphItem,
  MemoryRecallItem,
  MemoryGraphQueryOptions,
  GraphVisualizationData,
  ProjectEntity,
  TechConceptEntity,
  ProblemEntity,
  PatternSnippetEntity,
  MemoryDbRow
} from './memory-types'
import { parseMemoryRow } from './memory-types'

/** 同键写入互斥（内存级）：防止并发 saveMemoryWithDedup 双双 miss 产生重复节点 */
const memoryWriteChains = new Map<string, Promise<unknown>>()

/** 分词实现位于 recall-ranking.ts（纯排序模块）；此处 re-export 保持既有引用方兼容 */
export { tokenizeRecallQuery } from './recall-ranking'

export async function withMemoryWriteLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = memoryWriteChains.get(key) ?? Promise.resolve()
  const next = prev.catch(() => {}).then(fn)
  memoryWriteChains.set(key, next)
  try {
    return await next
  } finally {
    if (memoryWriteChains.get(key) === next) memoryWriteChains.delete(key)
  }
}

/** 统一去重写入的动作语义 */
export type MemoryDedupAction = 'created' | 'updated-session' | 'updated-title' | 'superseded' | 'semantic-duplicate' | 'draft-skipped'

/** 语义去重阈值：summary/content 相似度达到该值的「换标题重复」不再静默新建 */
export const SEMANTIC_DUP_SIMILARITY = 0.9

export interface SaveWithDedupResult {
  item: MemoryGraphItem
  dedup: MemoryDedupAction
}

class MemoryService {
  /** 存储层句柄（RFC-001 后为 SQLite；不可用时抛错，由各方法 catch 降级） */
  private getDb() {
    const db = getHubDb()
    if (!db) throw new Error('[MemoryService] 记忆存储不可用（数据库未初始化）')
    return db
  }

  /**
   * 统一去重写入（P1 质量管线）：所有写入路径（评估沉淀/手动提炼/MCP）唯一入口。
   *
   * 去重语义（源自原 knowledge-harvest.persistDraft，收敛至此）：
   * 1. 同源会话去重：sourceMeta.sessionId+platform 命中 → 原地更新（updated-session）
   * 2. 同类型同规范化标题命中：
   *    - 内容相似度 ≥ 0.8 → 原地更新（updated-title）
   *    - 内容演进 → 新建 + SUPERSEDES 边（superseded）
   * 3. 语义兜底：同类型候选 summary/content 相似度 ≥ 0.9 的「换标题重复」
   *    → 不新建，返回既有记忆（semantic-duplicate）；调用方显式传 supersededIds 时放行走演进
   * 4. 无命中 → 新建（created）
   */
  async saveMemoryWithDedup(
    item: Partial<MemoryGraphItem> & { title: string, content: string },
    sessionKey?: { sessionId: string, platform: string }
  ): Promise<SaveWithDedupResult> {
    // 会话键回填：调用方未在 sourceMeta 中携带 sessionKey 时自动注入，
    // 保证「按 sessionKey 去重」与「节点记录的溯源信息」一致（旧实现二者会脱节）
    if (sessionKey?.sessionId && item.sourceMeta?.sessionId !== sessionKey.sessionId) {
      item = {
        ...item,
        sourceMeta: { ...item.sourceMeta, sessionId: sessionKey.sessionId, platform: sessionKey.platform }
      }
    }
    const normTitle = normalizeTitleForDedup(item.title)
    const type = canonicalMemoryType(item.type || 'BestPractice')
    // 同键串行化：带会话键的写入（评估沉淀/手工捕获主路径）按会话键互斥；
    // 无会话键的手工资产退化按 类型+标题 键互斥
    const lockKey = sessionKey?.sessionId
      ? `session:${sessionKey.platform}:${sessionKey.sessionId}`
      : `title:${type}:${normTitle}`
    return withMemoryWriteLock(lockKey, () =>
      this.saveMemoryWithDedupInner(item, sessionKey, type, normTitle)
    )
  }

  private async saveMemoryWithDedupInner(
    item: Partial<MemoryGraphItem> & { title: string, content: string },
    sessionKey: { sessionId: string, platform: string } | undefined,
    type: string,
    normTitle: string
  ): Promise<SaveWithDedupResult> {
    // draft 不得降级覆盖 confirmed（TASK-008）：收割草稿重复命中已确认记忆时保留原状，
    // 否则同会话重复收割 / 同标题命中会把已确认记忆写回草稿并退出召回池
    const incomingIsDraft = (item.status || 'confirmed') === 'draft'

    // 1. 同源会话去重（sourceMetaJson 粗筛 + JS 精校，替代旧的全量 listMemories(500)）
    if (sessionKey?.sessionId) {
      const bySession = await this.findMemoryBySessionKey(sessionKey)
      if (bySession) {
        if (incomingIsDraft && bySession.status !== 'draft') {
          return { item: bySession, dedup: 'draft-skipped' }
        }
        const saved = await this.saveMemory({ ...item, id: bySession.id, createdAt: bySession.createdAt })
        return { item: saved, dedup: 'updated-session' }
      }
    }

    // 2. 同类型同标题去重
    const byTitle = await this.findMemoryByTitle(type, normTitle)
    if (byTitle) {
      // 同上：草稿不降级 confirmed，也不得借「演进」挤掉已确认记忆（supersede 会把它踢出召回）
      if (incomingIsDraft && byTitle.status !== 'draft') {
        return { item: byTitle, dedup: 'draft-skipped' }
      }
      const sim = contentSimilarity(byTitle.content, item.content)
      if (sim >= 0.8) {
        const saved = await this.saveMemory({ ...item, id: byTitle.id, createdAt: byTitle.createdAt })
        return { item: saved, dedup: 'updated-title' }
      }
      // 内容演进：新建 + SUPERSEDES（合并调用方显式指定的 supersededIds，去重）
      const mergedSuperseded = Array.from(new Set([...(item.supersededIds || []), byTitle.id]))
      const saved = await this.saveMemory({ ...item, supersededIds: mergedSuperseded })
      return { item: saved, dedup: 'superseded' }
    }

    // 3. 语义兜底：同类型候选中拦截「换标题的重复」（标题去重的漏网场景）。
    //    命中时不静默新建，返回既有记忆作为唯一事实源；调用方确需演进时，
    //    显式传 supersededIds 走演进链（此 bypass 在上方 title 路径同样生效）。
    if (!item.supersededIds?.length) {
      const bySemantic = await this.findSemanticDuplicate(type, item)
      if (bySemantic) {
        return { item: bySemantic, dedup: 'semantic-duplicate' }
      }
    }

    const saved = await this.saveMemory(item)
    // 显式 supersededIds 的演进写入：节点虽为新建，动作标签应如实反映演进语义
    return { item: saved, dedup: item.supersededIds?.length ? 'superseded' : 'created' }
  }

  /**
   * 定向查询：同类型候选中的「换标题重复」——summary/content 相似度 ≥ 阈值即视为重复。
   * 候选窗口 200 条（按 updated_at 取最近 200 条同类型记忆）。
   */
  private async findSemanticDuplicate(
    type: string,
    item: Partial<MemoryGraphItem> & { title: string, content: string }
  ): Promise<MemoryGraphItem | null> {
    try {
      // 最新候选优先：超出 200 窗口时优先覆盖最近写入的记忆
      const rows = this.getDb().prepare(
        'SELECT * FROM memories WHERE type = ? ORDER BY updated_at DESC LIMIT 200'
      ).all(type) as unknown as MemoryDbRow[]
      const incoming = {
        title: item.title,
        summary: item.summary || '',
        content: item.content
      }
      let best: MemoryGraphItem | null = null
      let bestScore = 0
      for (const row of rows) {
        const candidate = parseMemoryRow(row)
        if (!candidate.id) continue
        const score = memorySimilarity(incoming, {
          title: candidate.title,
          summary: candidate.summary || '',
          content: candidate.content
        })
        if (score > bestScore) {
          bestScore = score
          best = candidate
        }
      }
      return bestScore >= SEMANTIC_DUP_SIMILARITY ? best : null
    } catch (err) {
      logger.error('[MemoryService] Error in findSemanticDuplicate:', err)
      return null
    }
  }

  /**
   * 定向查询：同源会话记忆（sourceMetaJson LIKE 粗筛 + JS 精校 platform/sessionId）
   */
  private async findMemoryBySessionKey(sessionKey: { sessionId: string, platform: string }): Promise<MemoryGraphItem | null> {
    try {
      const rows = this.getDb().prepare(
        'SELECT * FROM memories WHERE source_meta_json LIKE ?'
      ).all(`%"sessionId":"${sessionKey.sessionId}"%`) as unknown as MemoryDbRow[]
      for (const row of rows) {
        const candidate = parseMemoryRow(row)
        if (
          candidate.sourceMeta?.sessionId === sessionKey.sessionId
          && candidate.sourceMeta?.platform === sessionKey.platform
        ) {
          return candidate
        }
      }
      return null
    } catch (err) {
      logger.error('[MemoryService] Error in findMemoryBySessionKey:', err)
      return null
    }
  }

  private async findMemoryByTitle(type: string, normTitle: string): Promise<MemoryGraphItem | null> {
    try {
      const row = this.getDb().prepare(
        'SELECT * FROM memories WHERE type = ? AND lower(title) = ? LIMIT 1'
      ).get(type, normTitle) as unknown as MemoryDbRow | undefined
      if (!row) return null
      return parseMemoryRow(row)
    } catch (err) {
      logger.error('[MemoryService] Error in findMemoryByTitle:', err)
      return null
    }
  }

  /**
   * 保存或更新记忆（含实体关联与 SUPERSEDES 演进边）。
   * RFC-001：存储已迁至 SQLite；实体关联存 JSON 列，SUPERSEDES 存 memory_edges 表。
   * 节点 upsert 与边重建在单事务内完成，失败整体回滚；其他记忆指向本节点的入边不受影响。
   */
  async saveMemory(item: Partial<MemoryGraphItem> & { title: string, content: string }): Promise<MemoryGraphItem> {
    const db = this.getDb()
    const now = Date.now()
    const id = item.id || `mem_${now}_${Math.random().toString(36).slice(2, 7)}`
    const type = canonicalMemoryType(item.type || 'BestPractice')
    // 标题规范化存储（trim + 折叠连续空白）：保证 lower() 粗筛与 JS 精校一致
    const title = item.title.trim().replace(/\s+/g, ' ')
    const summary = item.summary || title
    const projects: ProjectEntity[] = item.projects || []
    const techConcepts: TechConceptEntity[] = item.techConcepts || []
    const problems: ProblemEntity[] = item.problems || []
    const snippets: PatternSnippetEntity[] = item.snippets || []
    // 置信度推导（TASK-005）：密度因子 + 硬证据顶棚，替代「人人 90」默认分
    const confidence = deriveConfidence({
      content: item.content,
      entityCount: projects.filter(p => p.name).length
        + techConcepts.filter(t => t.name).length
        + problems.filter(pb => pb.title).length,
      snippetCount: snippets.filter(s => s.code).length,
      hasSessionProvenance: !!item.sourceMeta?.sessionId,
      explicitConfidence: typeof item.confidence === 'number' ? item.confidence : undefined
    })
    const tags = Array.isArray(item.tags) ? item.tags : []
    const sourceMeta = item.sourceMeta || {}
    // P2 状态分层：draft（低置信/证据存疑，不进召回）| confirmed（默认）
    const status = item.status === 'draft' ? 'draft' : 'confirmed'
    const supersededIds = Array.isArray(item.supersededIds) ? item.supersededIds : []

    // createdAt 保留：优先调用方显式指定，其次库内既有值（修复更新路径重置演进历史）。
    // 同时取出旧正文，用于判断本次是否内容变更（决定 embedding 失败时是否清掉旧向量）
    let existingCreatedAt: number | null = null
    let existingContent: string | null = null
    let existingTitle: string | null = null
    let existingSummary: string | null = null
    try {
      const row = db.prepare('SELECT created_at, content, title, summary FROM memories WHERE id = ?')
        .get(id) as { created_at: number | null, content: string | null, title: string | null, summary: string | null } | undefined
      if (row) {
        if (row.created_at != null) existingCreatedAt = row.created_at
        existingContent = row.content
        existingTitle = row.title
        existingSummary = row.summary
      }
    } catch {
      // 查询失败按无既有值处理
    }
    const createdAt = item.createdAt || existingCreatedAt || now
    const contentChanged = existingContent !== null
      && (existingTitle !== title || existingSummary !== summary || existingContent !== item.content)
    const updatedAt = now

    const run = db.transaction(() => {
      db.prepare(`
        INSERT INTO memories
          (id, type, title, summary, content, confidence, tags_json, source_meta_json,
           status, projects_json, tech_concepts_json, problems_json, snippets_json,
           created_at, updated_at)
        VALUES (@id, @type, @title, @summary, @content, @confidence, @tags_json, @source_meta_json,
           @status, @projects_json, @tech_concepts_json, @problems_json, @snippets_json,
           @created_at, @updated_at)
        ON CONFLICT(id) DO UPDATE SET
          type = excluded.type,
          title = excluded.title,
          summary = excluded.summary,
          content = excluded.content,
          confidence = excluded.confidence,
          tags_json = excluded.tags_json,
          source_meta_json = excluded.source_meta_json,
          status = excluded.status,
          projects_json = excluded.projects_json,
          tech_concepts_json = excluded.tech_concepts_json,
          problems_json = excluded.problems_json,
          snippets_json = excluded.snippets_json,
          updated_at = excluded.updated_at
      `).run({
        id,
        type,
        title,
        summary,
        content: item.content,
        confidence,
        tags_json: JSON.stringify(tags),
        source_meta_json: JSON.stringify(sourceMeta),
        status,
        projects_json: JSON.stringify(projects),
        tech_concepts_json: JSON.stringify(techConcepts),
        problems_json: JSON.stringify(problems),
        snippets_json: JSON.stringify(snippets),
        created_at: createdAt,
        updated_at: updatedAt
      })

      // 清理本节点旧 SUPERSEDES 出边后重建（保留其他记忆指向本节点的入边，与原 Grafeo 语义一致）
      db.prepare('DELETE FROM memory_edges WHERE from_id = ? AND type = ?').run(id, 'SUPERSEDES')
      for (const oldId of supersededIds) {
        if (!oldId || oldId === id) continue
        db.prepare('INSERT OR IGNORE INTO memory_edges (from_id, to_id, type, created_at) VALUES (?, ?, ?, ?)')
          .run(id, oldId, 'SUPERSEDES', now)
      }
    })
    run()

    // TASK-009：尽力向量化（provider=off 或失败时静默跳过，词面信号兜底；不阻塞保存结果）。
    // 内容变更但未能重嵌时删除旧向量，避免陈旧语义继续参与召回。
    try {
      const emb = await embedText(`${title}\n${summary}\n${item.content}`.slice(0, 4000))
      if (emb) upsertMemoryVector(id, emb.model, emb.vec)
      else if (contentChanged) deleteMemoryVector(id)
    } catch (err) {
      logger.warn('[MemoryService] vector upsert failed:', err instanceof Error ? err.message : String(err))
    }

    return {
      id,
      title,
      type,
      summary,
      content: item.content,
      confidence,
      tags,
      sourceMeta,
      status,
      createdAt,
      updatedAt,
      projects,
      techConcepts,
      problems,
      snippets,
      supersededIds
    }
  }

  /**
   * 根据 ID 获取完整记忆节点及 SUPERSEDES 演进关联
   */
  async getMemory(id: string, options: { trackUse?: boolean } = {}): Promise<MemoryGraphItem | null> {
    // P3 闭环：记录实际拉取（区别于召回命中，权重更高）；存在性校验等内部路径可关闭
    if (options.trackUse !== false) recallStats.logUse(id)
    try {
      const db = this.getDb()
      const row = db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as unknown as MemoryDbRow | undefined
      if (!row) return null
      const item = parseMemoryRow(row)
      const supRows = db.prepare('SELECT to_id FROM memory_edges WHERE from_id = ? AND type = \'SUPERSEDES\'').all(id) as Array<{ to_id: string }>
      item.supersededIds = supRows.map(r => r.to_id)
      const supByRows = db.prepare('SELECT from_id FROM memory_edges WHERE to_id = ? AND type = \'SUPERSEDES\'').all(id) as Array<{ from_id: string }>
      item.supersededByIds = supByRows.map(r => r.from_id)
      return item
    } catch (err) {
      logger.error('[MemoryService] Error getting memory:', err)
      return null
    }
  }

  /**
   * 列出记忆（RFC-001：SQLite 全量读 + JS 过滤，语义与原 Grafeo 版一致）
   */
  async listMemories(options: MemoryGraphQueryOptions = {}): Promise<{ items: MemoryGraphItem[], total: number }> {
    try {
      const db = this.getDb()
      const rows = db.prepare('SELECT * FROM memories ORDER BY updated_at DESC').all() as unknown as MemoryDbRow[]
      if (rows.length === 0) return { items: [], total: 0 }

      let items: MemoryGraphItem[] = rows.map(r => parseMemoryRow(r))

      // 类型过滤（原 Grafeo 版走 SQL WHERE，全量读后改 JS 过滤）
      if (options.type && options.type !== 'all') items = items.filter(i => i.type === options.type)

      // 结构化过滤（实体在 JSON 列内）：project 名称精确 / 项目 cwd 包含 / tech 名称精确
      if (options.project) items = items.filter(i => i.projects.some(p => p.name === options.project))
      if (options.cwd) items = items.filter(i => i.projects.some(p => p.cwd.includes(options.cwd!)))
      if (options.tech) items = items.filter(i => i.techConcepts.some(t => t.name === options.tech))

      // 客户端/内存层关键词模糊过滤（应对混合检索）：分词后 OR 匹配，
      // 任一词元命中任一字段即保留（多词自然语言查询不再要求整串连续出现）
      if (options.search) {
        const tokens = tokenizeRecallQuery(options.search)
        if (tokens.length > 0) {
          items = items.filter((item) => {
            const haystacks = [
              item.title,
              item.summary,
              item.content,
              item.tags.join(' '),
              item.techConcepts.map(t => t.name).join(' '),
              item.problems.map(p => p.title).join(' ')
            ].map(f => f.toLowerCase())
            return tokens.some(tok => haystacks.some(h => h.includes(tok)))
          })
        }
      }

      const total = items.length
      const offset = options.offset || 0
      const limit = options.limit || 50
      const paginated = items.slice(offset, offset + limit)
      this.attachSupersedeEdges(paginated)

      return { items: paginated, total }
    } catch (err) {
      logger.error('[MemoryService] Error listing memories:', err)
      return { items: [], total: 0 }
    }
  }

  /**
   * 批量填充 SUPERSEDES 双向演进关联（出边 supersededIds / 入边 supersededByIds），
   * 供界面渲染「已被替代」徽标与详情演进链；SUPERSEDES 边量级极小，一次全表读避免 N+1。
   */
  private attachSupersedeEdges(items: MemoryGraphItem[]): void {
    try {
      const rows = this.getDb().prepare('SELECT from_id, to_id FROM memory_edges WHERE type = \'SUPERSEDES\'').all() as Array<{ from_id: string, to_id: string }>
      if (rows.length === 0) return
      const outMap = new Map<string, string[]>()
      const inMap = new Map<string, string[]>()
      const push = (map: Map<string, string[]>, key: string, val: string) => {
        const list = map.get(key)
        if (list) list.push(val)
        else map.set(key, [val])
      }
      for (const r of rows) {
        if (!r.from_id || !r.to_id) continue
        push(outMap, r.from_id, r.to_id)
        push(inMap, r.to_id, r.from_id)
      }
      for (const item of items) {
        item.supersededIds = outMap.get(item.id) || []
        item.supersededByIds = inMap.get(item.id) || []
      }
    } catch (err) {
      logger.error('[MemoryService] Error in attachSupersedeEdges:', err)
    }
  }

  /**
   * 删除指定记忆及关联边
   */
  async deleteMemory(id: string): Promise<boolean> {
    try {
      const db = this.getDb()
      // DETACH DELETE 语义：删记忆行 + 双向边 + 向量（实体边不落库，随 JSON 列消失）。
      // 返回是否真的删除了记忆（旧实现无论是否存在都返回 true，调用方无法区分 404）。
      const run = db.transaction(() => {
        const info = db.prepare('DELETE FROM memories WHERE id = ?').run(id)
        db.prepare('DELETE FROM memory_edges WHERE from_id = ? OR to_id = ?').run(id, id)
        db.prepare('DELETE FROM memory_embeddings WHERE id = ?').run(id)
        return info.changes > 0
      })
      return run()
    } catch (err) {
      logger.error('[MemoryService] Error deleting memory:', err)
      return false
    }
  }

  /**
   * 实现已拆分至 memory-graph.ts（两阶段取数，修复行级 LIMIT 截断，详见该文件）；
   * 此处保留委托以维持 MemoryService 公共 API 与既有调用方/测试不变。
   */
  async getGraphData(options: { type?: string, project?: string, limit?: number } = {}): Promise<GraphVisualizationData> {
    return getGraphVisualizationData(options)
  }

  /**
   * 知识图谱元数据（动态提取已存在的所有类型、项目、技术栈与统计）
   * RFC-001：从 memories 表行 + JSON 实体列聚合（与原 Grafeo 节点扫描等价）
   */
  async getDistinctMeta(): Promise<{
    types: Array<{ name: string, count: number }>
    projects: ProjectEntity[]
    techConcepts: TechConceptEntity[]
    total: number
  }> {
    try {
      const db = this.getDb()
      const rows = db.prepare('SELECT type, projects_json, tech_concepts_json FROM memories').all() as Array<{ type: string, projects_json: string | null, tech_concepts_json: string | null }>

      const typeCountMap = new Map<string, number>()
      const projectMap = new Map<string, ProjectEntity>()
      const techMap = new Map<string, TechConceptEntity>()
      let total = 0

      for (const r of rows) {
        const typeName = r.type || 'Other'
        typeCountMap.set(typeName, (typeCountMap.get(typeName) || 0) + 1)
        total++

        try {
          for (const p of JSON.parse(r.projects_json || '[]') as ProjectEntity[]) {
            if (p.name && !projectMap.has(p.name)) projectMap.set(p.name, { name: p.name, cwd: p.cwd || '' })
          }
        } catch {
          // 忽略损坏 JSON 行
        }
        try {
          for (const t of JSON.parse(r.tech_concepts_json || '[]') as TechConceptEntity[]) {
            if (t.name && !techMap.has(t.name)) techMap.set(t.name, { name: t.name, category: t.category || 'other' })
          }
        } catch {
          // 忽略损坏 JSON 行
        }
      }

      const types = Array.from(typeCountMap.entries()).map(([name, count]) => ({ name, count }))
      const projects = Array.from(projectMap.values())
      const techConcepts = Array.from(techMap.values())
      return { types, projects, techConcepts, total }
    } catch (err) {
      logger.error('[MemoryService] Error getting distinct meta:', err)
      return { types: [], projects: [], techConcepts: [], total: 0 }
    }
  }

  /**
   * 针对开发场景的智能记忆召回 (MCP & Agent 上下文注入)
   */
  async recallMemories(params: {
    query?: string
    cwd?: string
    tech?: string[]
    type?: string
    limit?: number
    /** 调用来源标识（mcp / rest），用于召回事件归因 */
    source?: string
    /** 查询向量注入（评测基准/测试用确定性实现）；缺省时按 HUB_EMBEDDING 配置在线向量化 */
    queryVector?: number[]
  }): Promise<MemoryRecallItem[]> {
    // 候选池不带 search 前置过滤（TASK-009）：CONTAINS 会杀死语义召回——同义不同词的
    // 记忆根本进不了候选；相关度区分交给多信号排序在全量池（500 封顶）内完成
    const { items } = await this.listMemories({
      type: params.type,
      cwd: params.cwd,
      limit: 500
    })

    // P2 质量门：draft（低置信/证据存疑）不进召回，仅在 memory 页可见可提升
    const recallable = items.filter(item => item.status !== 'draft')

    // P3 时效治理：被新版本 SUPERSEDES 的旧节点退出召回（演进链由新版承接）
    const supersededOldIds = await this.getSupersededIds()
    const active = supersededOldIds.size > 0
      ? recallable.filter(item => !supersededOldIds.has(item.id))
      : recallable

    // ---- TASK-009 多信号排序：cosine(语义) + lexical(词面覆盖) + engagement(反馈)
    //      + freshness(时效) + confidence(校准后) + techBoost，权重经 HUB_RECALL_WEIGHTS 可配 ----
    const queryTokens = tokenizeRecallQuery(params.query || '')
    let queryVec = params.queryVector ?? null
    let queryModel: string | undefined
    if (!queryVec && (params.query || '').trim()) {
      const emb = await embedText(params.query || '')
      if (emb) {
        queryVec = emb.vec
        queryModel = emb.model
      }
    }
    // 只取与查询向量同模型、同维度的候选向量：换模型后旧向量自动失效
    const vecMap = queryVec
      ? getMemoryVectors(active.map(i => i.id), { model: queryModel, dim: queryVec.length })
      : new Map<string, number[]>()
    const statsMap = recallStats.getAll()
    const techSet = new Set((params.tech || []).map(t => t.toLowerCase()))

    const ranked = rankRecallCandidates(
      queryTokens,
      queryVec,
      active.map(item => ({
        ...item, // 泛型透传完整字段（toRecallItem 需要 tags/techConcepts/projects 等）
        vec: vecMap.get(item.id) ?? null,
        stats: statsMap.get(item.id) ?? null,
        techBoost: techSet.size > 0
          ? item.techConcepts.filter(t => techSet.has(t.name.toLowerCase())).length / techSet.size
          : 0
      })),
      parseRecallWeights(process.env.HUB_RECALL_WEIGHTS),
      Date.now()
    )

    const limited = ranked.slice(0, params.limit || 10)
    // P3 闭环：记录召回命中（供后续质量分与热度统计）
    recallStats.logRecall(limited.map(item => item.id))
    // 召回效果度量（曝光侧）：记录本次调用的 cwd/来源等上下文，供摩擦率归因分析
    recallStats.logRecallEvent({
      cwd: params.cwd,
      type: params.type,
      query: params.query,
      memoryIds: limited.map(item => item.id),
      source: params.source
    })

    return limited.map(item => this.toRecallItem(item))
  }

  /** P3：被新版本覆盖（SUPERSEDES 入边）的记忆 id 集合 */
  private async getSupersededIds(): Promise<Set<string>> {
    try {
      const rows = this.getDb().prepare(
        'SELECT DISTINCT to_id AS id FROM memory_edges WHERE type = \'SUPERSEDES\''
      ).all() as Array<{ id: string }>
      const ids = new Set<string>()
      for (const row of rows) {
        if (row.id) ids.add(row.id)
      }
      return ids
    } catch {
      return new Set()
    }
  }

  /**
   * P2 状态提升：draft → confirmed（memory 页人工确认入口）
   */
  async confirmMemory(id: string): Promise<boolean> {
    try {
      this.getDb().prepare(
        'UPDATE memories SET status = \'confirmed\', updated_at = ? WHERE id = ?'
      ).run(Date.now(), id)
      return true
    } catch (err) {
      logger.error('[MemoryService] Error confirming memory:', err)
      return false
    }
  }

  /**
   * 裁剪为召回轻量项：去掉 content / snippets / supersededIds 等大字段，
   * 供 MCP recall_memories 与 REST /api/memory/recall 返回。
   * 完整内容通过 getMemory(id) 拉取。
   */
  private toRecallItem(item: MemoryGraphItem): MemoryRecallItem {
    return {
      id: item.id,
      title: item.title,
      type: item.type,
      summary: item.summary,
      confidence: item.confidence,
      tags: item.tags,
      updatedAt: item.updatedAt,
      projects: item.projects.map(p => ({ name: p.name, cwd: p.cwd })),
      techConcepts: item.techConcepts.map(t => ({ name: t.name, category: t.category })),
      problems: item.problems.map(p => ({ title: p.title }))
    }
  }
}

export const memoryService = new MemoryService()
