import { logger } from './logger'
import { getHubDb } from './db'
import { parseMemoryRow } from './memory-types'
import type { GraphVisualizationData, MemoryDbRow } from './memory-types'

/**
 * 记忆图谱可视化取数（从 memory-service 拆出，保持该文件规模可控）。
 *
 * RFC-001：数据源为 SQLite memories 表 + memory_edges 表（实体在 memories 的 JSON 列内，
 * 可视化时在 JS 侧聚合出实体节点；SUPERSEDES 演进边走 memory_edges）。
 */

// 颜色与分类映射
const TYPE_COLORS: Record<string, string> = {
  ADR: '#3b82f6', // blue
  Gotcha: '#ef4444', // red
  BestPractice: '#10b981', // green
  Pattern: '#8b5cf6', // purple
  Workflow: '#f59e0b', // amber
  Config: '#06b6d4', // cyan
  Security: '#e11d48', // rose
  Performance: '#ec4899', // pink
  ApiSpec: '#6366f1' // indigo
}

export async function getGraphVisualizationData(
  options: { type?: string, project?: string, limit?: number } = {}
): Promise<GraphVisualizationData> {
  const db = getHubDb()
  if (!db) return { nodes: [], edges: [] }
  try {
    // LIMIT 钳位 1..500（默认 200）并参数化绑定
    const limit = Math.trunc(Math.min(Math.max(Number(options.limit) || 200, 1), 500))

    // Phase 1: 读最近 limit 条记忆——type 与 project 过滤都在 SQL 中先于 LIMIT 完成。
    // project 在 JSON 列内，用 json_each 展开后按 name 精确匹配（等价旧实现 MATCH 里先过滤再 LIMIT）；
    // 若先 LIMIT 再 JS 过滤，命中项目的历史记忆会被截断丢失
    const conditions: string[] = []
    const params: unknown[] = []
    if (options.type && options.type !== 'all') {
      conditions.push('type = ?')
      params.push(options.type)
    }
    if (options.project && options.project !== 'all') {
      conditions.push('EXISTS (SELECT 1 FROM json_each(memories.projects_json) je WHERE json_extract(je.value, \'$.name\') = ?)')
      params.push(options.project)
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
    const rows = db.prepare(
      `SELECT * FROM memories ${where} ORDER BY updated_at DESC LIMIT ?`
    ).all(...params, limit) as unknown as MemoryDbRow[]

    const nodesMap = new Map<string, GraphVisualizationData['nodes'][0]>()
    const edgesMap = new Map<string, GraphVisualizationData['edges'][0]>()

    for (const row of rows) {
      const m = parseMemoryRow(row)
      if (!m.id) continue
      const color = TYPE_COLORS[m.type || ''] || '#64748b'
      nodesMap.set(m.id, {
        id: m.id,
        label: 'Memory',
        name: m.title || m.id,
        type: m.type,
        color,
        data: {
          type: m.type,
          summary: m.summary,
          confidence: m.confidence,
          updatedAt: m.updatedAt
        }
      })

      // 实体节点与边
      for (const p of m.projects) {
        if (!p.name) continue
        const pId = `proj_${p.name}`
        if (!nodesMap.has(pId)) {
          nodesMap.set(pId, {
            id: pId,
            label: 'Project',
            name: p.name,
            color: '#0284c7',
            data: { cwd: p.cwd }
          })
        }
        const edgeId = `${m.id}->${pId}`
        edgesMap.set(edgeId, { id: edgeId, source: m.id, target: pId, label: 'APPLIES_TO', type: 'APPLIES_TO' })
      }
      for (const t of m.techConcepts) {
        if (!t.name) continue
        const tId = `tech_${t.name}`
        if (!nodesMap.has(tId)) {
          nodesMap.set(tId, {
            id: tId,
            label: 'TechConcept',
            name: t.name,
            color: '#10b981',
            data: { category: t.category }
          })
        }
        const edgeId = `${m.id}->${tId}`
        edgesMap.set(edgeId, { id: edgeId, source: m.id, target: tId, label: 'RELATES_TO', type: 'RELATES_TO' })
      }
      for (const pb of m.problems) {
        if (!pb.title) continue
        // 节点 id 用完整标题：避免截断让不同 Problem 静默折叠进同一节点
        const pbId = `prob_${pb.title}`
        if (!nodesMap.has(pbId)) {
          nodesMap.set(pbId, {
            id: pbId,
            label: 'Problem',
            name: pb.title,
            color: '#f43f5e',
            data: { symptom: pb.symptom, errorCode: pb.errorCode }
          })
        }
        const edgeId = `${m.id}->${pbId}`
        edgesMap.set(edgeId, { id: edgeId, source: m.id, target: pbId, label: 'SOLVES', type: 'SOLVES' })
      }
    }

    // SUPERSEDES 演进边（memory_edges 表）
    const supRows = db.prepare(
      'SELECT from_id AS source, to_id AS target FROM memory_edges WHERE type = \'SUPERSEDES\''
    ).all() as Array<{ source: string, target: string }>
    for (const r of supRows) {
      const edgeId = `${r.source}-SUPERSEDES->${r.target}`
      edgesMap.set(edgeId, { id: edgeId, source: r.source, target: r.target, label: 'SUPERSEDES', type: 'SUPERSEDES' })
    }

    const nodes = Array.from(nodesMap.values())
    const nodeIds = new Set(nodes.map(n => n.id))
    // 丢弃端点不在当前结果集内的边（SUPERSEDES 目标可能已被过滤或截断）
    const edges = Array.from(edgesMap.values()).filter(e => nodeIds.has(e.source) && nodeIds.has(e.target))

    return { nodes, edges }
  } catch (err) {
    logger.error('[MemoryGraph] Error getting graph data:', err)
    return { nodes: [], edges: [] }
  }
}
