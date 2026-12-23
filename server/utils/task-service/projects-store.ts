/**
 * 项目存储（RFC-002 §3）：projects 表 CRUD。
 * 自 store.ts 拆出（⑥ 项目/任务两个聚合分开维护）；
 * 任务侧经 ensureProjectForWorkspace 使用，其余调用方从 store.ts 转导出兼容。
 */
import path from 'node:path'
import { logger } from '../logger'
import { db, normalizePath, nowIso, shortHash } from './shared'
import type { Project } from './types'

export function createProject(input: {
  name: string
  rootPath: string
  description?: string
  source?: 'auto' | 'manual'
}): Project {
  const rootPath = normalizePath(input.rootPath)
  const conn = db()
  const existing = getProjectByPath(rootPath)
  if (existing) return existing
  const now = nowIso()
  const project: Project = {
    id: `proj-${shortHash(rootPath)}`,
    name: input.name.trim() || path.basename(rootPath) || 'root',
    rootPath,
    description: input.description,
    status: 'active',
    createdAt: now,
    updatedAt: now
  }
  conn
    .prepare(
      `INSERT INTO projects (id, name, root_path, description, status, created_at, updated_at)
       VALUES (@id, @name, @rootPath, @description, @status, @createdAt, @updatedAt)`
    )
    .run({
      id: project.id,
      name: project.name,
      rootPath: project.rootPath,
      description: project.description ?? '',
      status: project.status,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt
    })
  logger.info(`[task-service] project created ${project.id} (${project.rootPath})`)
  return project
}

interface ProjectRow {
  id: string
  name: string
  root_path: string
  description: string | null
  status: string
  source?: string
  created_at: string
  updated_at: string
}

function rowToProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    rootPath: row.root_path,
    description: row.description || undefined,
    status: row.status === 'archived' ? 'archived' : 'active',
    source: row.source === 'auto' ? 'auto' : 'manual',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export function getProjectByPath(rootPath: string): Project | undefined {
  const row = db()
    .prepare(`SELECT * FROM projects WHERE root_path = ?`)
    .get(normalizePath(rootPath)) as ProjectRow | undefined
  return row ? rowToProject(row) : undefined
}

export function getProjectById(id: string): Project | undefined {
  const row = db().prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as ProjectRow | undefined
  return row ? rowToProject(row) : undefined
}

/** 更新项目（名称/描述/归档） */
export function updateProject(
  id: string,
  patch: { name?: string, description?: string, status?: 'active' | 'archived' }
): Project {
  const conn = db()
  const row = conn.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as ProjectRow | undefined
  if (!row) throw new Error(`Project ${id} not found`)
  const next: Project = {
    ...rowToProject(row),
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.description !== undefined ? { description: patch.description } : {}),
    ...(patch.status !== undefined ? { status: patch.status } : {}),
    updatedAt: nowIso()
  }
  conn
    .prepare(`UPDATE projects SET name = @name, description = @description, status = @status, updated_at = @updated_at WHERE id = @id`)
    .run({
      id: next.id,
      name: next.name,
      description: next.description ?? '',
      status: next.status,
      updated_at: next.updatedAt
    })
  return next
}

export function listProjects(opts?: { includeArchived?: boolean }): Project[] {
  const rows = db()
    .prepare(
      opts?.includeArchived === false
        ? `SELECT * FROM projects WHERE status = 'active' ORDER BY updated_at DESC`
        : `SELECT * FROM projects ORDER BY updated_at DESC`
    )
    .all() as ProjectRow[]
  return rows.map(rowToProject)
}

/**
 * 按工作区路径拿项目：存在即返回，不存在按 basename 建项目（幂等）。
 * 迁移与 store 内部使用——对 agent 不静默建项目（工具层自行提示）。
 */
export function ensureProjectForWorkspace(workspacePath: string): Project {
  const rootPath = normalizePath(workspacePath)
  return getProjectByPath(rootPath) ?? createProject({ name: path.basename(rootPath), rootPath })
}
