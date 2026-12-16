import { logger } from './logger'
import { grafeoService } from './grafeo-service'
import type {
  GraphVisualizationData,
  ProblemEntity,
  ProjectEntity,
  RawMemoryNode,
  TechConceptEntity
} from './memory-types'

/**
 * 记忆图谱可视化取数（从 memory-service 拆出，保持该文件规模可控）。
 *
 * 两阶段取数：Phase 1 先取 distinct Memory（type/project 过滤与 limit 限额都作用在
 * 「记忆条数」维度），Phase 2 再按边类型定向展开所选记忆的实体边。
 * 旧实现把 LIMIT 放在「Memory × 4 个 OPTIONAL MATCH」展开后的行上，多实体记忆
 * 占多行，限额被行稀释，图谱只能看到零头（192 条库实测默认仅返回 34 条）。
 */

// 图谱两阶段取数的行形状：Phase 1 单列 [m]；Phase 2 定向边查询 [m, entity]（列缺省时为 null）
type MemOnlyRow = [RawMemoryNode | null]
type MemGraphRow = [RawMemoryNode | null, RawMemoryNode | null]
type ProjGraphRow = [RawMemoryNode | null, ProjectEntity | null]
type TechGraphRow = [RawMemoryNode | null, TechConceptEntity | null]
type ProbGraphRow = [RawMemoryNode | null, ProblemEntity | null]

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

/**
 * 获取用于前端可视化拓扑图谱的数据 (Nodes & Edges)。
 * options.limit 钳位 1..500，默认 200，作用于 distinct Memory 条数而非展开行数。
 */
export async function getGraphVisualizationData(
  options: { type?: string, project?: string, limit?: number } = {}
): Promise<GraphVisualizationData> {
  await grafeoService.init()
  try {
    // LIMIT 不支持参数化，此处先收敛为安全整数（截断小数 + 钳位）再内联
    const limit = Math.trunc(Math.min(Math.max(Number(options.limit) || 200, 1), 500))

    // ---- Phase 1: distinct Memory（过滤与限额都在记忆维度） ----
    const memLines: string[] = ['MATCH (m:Memory)']
    const memParams: Record<string, unknown> = {}
    if (options.project && options.project !== 'all') {
      // 只保留关联指定项目的记忆（等价旧实现的 p.name = $project 行过滤）
      memLines.push('MATCH (m)-[:APPLIES_TO]->(pf:Project {name: $project})')
      memParams.project = options.project
    }
    if (options.type && options.type !== 'all') {
      memLines.push('WHERE m.type = $type')
      memParams.type = options.type
    }
    const memRes = await grafeoService.execute(
      `${memLines.join('\n')}\nRETURN m\nLIMIT ${limit}`,
      memParams
    )
    // SAFETY: RETURN 单列 m，Grafeo 行即 [m]。
    const memRows = (memRes.rows() || []) as unknown as MemOnlyRow[]
    const memories = memRows
      .map(([m]) => m)
      .filter((m): m is RawMemoryNode => !!m && !!m.id)
    if (memories.length === 0) return { nodes: [], edges: [] }
    const ids = memories.map(m => m.id as string)

    const nodesMap = new Map<string, GraphVisualizationData['nodes'][0]>()
    const edgesMap = new Map<string, GraphVisualizationData['edges'][0]>()

    // Memory 节点（Phase 1 已去重，limit 内全量收录）
    for (const m of memories) {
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
    }

    // ---- Phase 2: 按边类型定向展开实体边（行数被 Phase 1 记忆数约束，无需 LIMIT） ----
    const projRes = await grafeoService.execute(`
      MATCH (m:Memory)-[:APPLIES_TO]->(p:Project)
      WHERE m.id IN $ids
      RETURN m, p
    `, { ids })
    // SAFETY: RETURN 两列 [m, p]，与 ProjGraphRow 元组一致。
    for (const [m, p] of (projRes.rows() || []) as unknown as ProjGraphRow[]) {
      if (!m?.id || !p?.name) continue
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
      edgesMap.set(edgeId, {
        id: edgeId,
        source: m.id,
        target: pId,
        label: 'APPLIES_TO',
        type: 'APPLIES_TO'
      })
    }

    const techRes = await grafeoService.execute(`
      MATCH (m:Memory)-[:RELATES_TO]->(t:TechConcept)
      WHERE m.id IN $ids
      RETURN m, t
    `, { ids })
    // SAFETY: RETURN 两列 [m, t]，与 TechGraphRow 元组一致。
    for (const [m, t] of (techRes.rows() || []) as unknown as TechGraphRow[]) {
      if (!m?.id || !t?.name) continue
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
      edgesMap.set(edgeId, {
        id: edgeId,
        source: m.id,
        target: tId,
        label: 'RELATES_TO',
        type: 'RELATES_TO'
      })
    }

    const probRes = await grafeoService.execute(`
      MATCH (m:Memory)-[:SOLVES]->(pb:Problem)
      WHERE m.id IN $ids
      RETURN m, pb
    `, { ids })
    // SAFETY: RETURN 两列 [m, pb]，与 ProbGraphRow 元组一致。
    for (const [m, pb] of (probRes.rows() || []) as unknown as ProbGraphRow[]) {
      if (!m?.id || !pb?.title) continue
      // 节点 id 用完整标题：此前 slice(0, 30) 会让前 30 字符相同的不同 Problem
      // 折叠进同一个节点（显示层静默合并），实体边因此指向不存在的节点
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
      edgesMap.set(edgeId, {
        id: edgeId,
        source: m.id,
        target: pbId,
        label: 'SOLVES',
        type: 'SOLVES'
      })
    }

    const supRes = await grafeoService.execute(`
      MATCH (m:Memory)-[:SUPERSEDES]->(old:Memory)
      WHERE m.id IN $ids
      RETURN m, old
    `, { ids })
    // SAFETY: RETURN 两列 [m, old]，与 MemGraphRow 元组一致。
    for (const [m, old] of (supRes.rows() || []) as unknown as MemGraphRow[]) {
      if (!m?.id || !old?.id) continue
      const edgeId = `${m.id}-SUPERSEDES->${old.id}`
      edgesMap.set(edgeId, {
        id: edgeId,
        source: m.id,
        target: old.id,
        label: 'SUPERSEDES',
        type: 'SUPERSEDES'
      })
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
