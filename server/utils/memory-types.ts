/**
 * AI Session Hub - 记忆图谱模块数据结构与类型定义
 */

export type PresetMemoryType
  = | 'ADR'
    | 'Gotcha'
    | 'BestPractice'
    | 'Pattern'
    | 'Workflow'
    | 'Config'
    | 'Security'
    | 'Performance'
    | 'ApiSpec'

export type MemoryType = PresetMemoryType | (string & {})

export interface MemoryNodeData {
  id: string
  title: string
  type: MemoryType
  summary: string
  content: string
  confidence: number
  tags: string[]
  sourceMeta?: {
    platform?: string
    extractedAt?: number
    sourceExcerpt?: string
    /** 证据锚定：抽取自会话的原句引用（P1 质量管线） */
    evidenceQuotes?: string[]
    /** 证据校验结果：通过数/总数（由管线写入，非 LLM 自报） */
    evidenceVerified?: { passed: number, total: number }
    // Rubric v2 评估沉淀溯源
    sessionId?: string
    sessionTitle?: string
    score?: number
    grade?: string
    category?: string
    evaluatorVersion?: number
    extra?: Record<string, unknown>
  }
  createdAt: number
  updatedAt: number
  /** P2 状态分层：draft（低置信/证据存疑，不进召回）| confirmed（默认，含存量） */
  status?: 'confirmed' | 'draft'
}

export interface ProjectEntity {
  name: string
  cwd: string
}

export interface TechConceptEntity {
  name: string
  category?: string // 'framework' | 'library' | 'language' | 'tool' | 'db' | 'infra' | 'other'
}

export interface ProblemEntity {
  title: string
  symptom?: string
  errorCode?: string
}

export interface PatternSnippetEntity {
  title?: string
  code: string
  language?: string
  rules?: string
}

export interface MemoryGraphItem extends MemoryNodeData {
  projects: ProjectEntity[]
  techConcepts: TechConceptEntity[]
  problems: ProblemEntity[]
  snippets: PatternSnippetEntity[]
  /** 出边：本记忆演进替代的旧记忆 id 列表（getMemory / listMemories 填充） */
  supersededIds?: string[]
  /** 入边：替代本记忆的新记忆 id 列表（getMemory / listMemories 填充；非空表示本记忆已被替代、退出召回） */
  supersededByIds?: string[]
}

/**
 * 召回场景的轻量返回项（L0/L1 级）：不含 content / snippets 等大字段。
 * 语义：recall = 发现，详情用 getMemory(id) 拉取完整 MemoryGraphItem。
 */
export interface MemoryRecallItem {
  id: string
  title: string
  type: string
  summary: string
  confidence: number
  tags: string[]
  updatedAt: number
  projects: ProjectEntity[]
  techConcepts: TechConceptEntity[]
  problems: { title: string }[]
}

export interface MemoryExtractInput {
  sessionTitle?: string
  /** 会话溯源（写入 sourceMeta，并作为统一去重的同源会话键） */
  sessionId?: string
  cwd?: string
  platform?: string
  messagesContent: string
  userInstructions?: string
  /** 抽取引导（注入到 system prompt 的定向约束：评估分类引导 / 用户自由指引） */
  guidance?: string
}

export interface MemoryGraphQueryOptions {
  type?: string
  project?: string
  cwd?: string
  tech?: string
  search?: string
  limit?: number
  offset?: number
}

export interface GraphVisualizationData {
  nodes: Array<{
    id: string
    label: string
    name: string
    type?: string
    color?: string
    data: Record<string, unknown>
  }>
  edges: Array<{
    id: string
    source: string
    target: string
    label: string
    type: string
  }>
}

/** memories 表行形状（RFC-001，SQLite 存储） */
export interface MemoryDbRow {
  id: string
  type: string
  title: string
  summary: string | null
  content: string | null
  confidence: number | null
  tags_json: string | null
  source_meta_json: string | null
  status: string | null
  projects_json: string | null
  tech_concepts_json: string | null
  problems_json: string | null
  snippets_json: string | null
  created_at: number | null
  updated_at: number | null
}

/** 行 → 记忆项（JSON 列解析，容错损坏 JSON） */
export function parseMemoryRow(row: MemoryDbRow): MemoryGraphItem {
  const parse = <T>(json: string | null | undefined, fallback: T): T => {
    try {
      return JSON.parse(json || '') as T
    } catch {
      return fallback
    }
  }
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    summary: row.summary || row.title,
    content: row.content || '',
    confidence: row.confidence ?? 90,
    tags: parse(row.tags_json, [] as string[]),
    sourceMeta: parse(row.source_meta_json, {} as MemoryNodeData['sourceMeta']),
    status: row.status === 'draft' ? 'draft' : 'confirmed',
    createdAt: row.created_at ?? 0,
    updatedAt: row.updated_at ?? 0,
    projects: parse(row.projects_json, [] as ProjectEntity[]),
    techConcepts: parse(row.tech_concepts_json, [] as TechConceptEntity[]),
    problems: parse(row.problems_json, [] as ProblemEntity[]),
    snippets: parse(row.snippets_json, [] as PatternSnippetEntity[]),
    supersededIds: [],
    supersededByIds: []
  }
}
