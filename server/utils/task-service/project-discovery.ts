/**
 * 从会话自动识别项目（RFC-002 增强）：sessions_cache.cwd 是现成的项目归属信号，
 * 聚类出候选根目录并自动建项目——用户无需手动录入。
 *
 * 启发式：
 * - 按精确 cwd 聚类取会话数（同一 repo 的会话 cwd 通常即项目根）
 * - root 命中既有项目（自身或其子路径）则跳过，绝不重复建
 * - 黑名单排除明显非项目目录（/tmp、用户主目录本身、Desktop/Downloads 等）
 * - minSessions 门槛（默认 2）：单次会话的临时目录不成项目；minSessions=1 时全量收
 * - 建出的项目 source='auto'，可被用户归档/改名，与手动项目同权
 */
import { getHubDb } from '../db'
import { logger } from '../logger'
import { createProject, getProjectByPath, listProjects } from './projects-store'
import os from 'node:os'
import path from 'node:path'

/** 排除的目录名（这些目录下的会话多为临时/下载，不成项目） */
const NON_PROJECT_BASENAMES = new Set([
  'tmp', 'temp', 'Downloads', 'Desktop', 'Documents', '.cache', 'node_modules'
])

function isPlausibleProjectRoot(
  rootPath: string,
  home: string,
  excludePrefixes: string[]
): boolean {
  if (rootPath === home || rootPath === '/' || rootPath.length <= 1) return false
  if (excludePrefixes.some(prefix => rootPath === prefix || rootPath.startsWith(`${prefix}/`))) return false
  if (rootPath.startsWith(path.join(home, 'Library'))) return false
  // 全路径段检查：父级目录命中黑名单（如 ~/Downloads/junk）同样排除
  const segments = rootPath.split('/').filter(Boolean)
  if (segments.some(seg => NON_PROJECT_BASENAMES.has(seg) || seg.startsWith('.'))) return false
  return true
}

export interface SyncProjectsResult {
  created: Array<{ id: string, name: string, rootPath: string, sessionCount: number }>
  skipped: number
}

/** 扫描 sessions_cache.cwd 聚类，自动补建缺失项目（幂等可重跑） */
export function syncProjectsFromSessions(opts?: {
  minSessions?: number
  /** 额外排除的路径前缀；默认排除系统临时目录与 /tmp（临时目录不成项目），测试可置空 */
  excludePrefixes?: string[]
}): SyncProjectsResult {
  const minSessions = opts?.minSessions ?? 2
  const excludePrefixes = opts?.excludePrefixes ?? [os.tmpdir(), '/tmp']
  const conn = getHubDb()
  if (!conn) return { created: [], skipped: 0 }

  const rows = conn
    .prepare(`SELECT cwd, COUNT(*) AS n FROM sessions_cache WHERE cwd != '' GROUP BY cwd`)
    .all() as Array<{ cwd: string, n: number }>

  const home = os.homedir()
  const existing = listProjects({ includeArchived: true }).map(p => p.rootPath)
  const created: SyncProjectsResult['created'] = []
  let skipped = 0

  for (const { cwd, n } of rows) {
    const rootPath = cwd.replace(/\/+$/, '')
    if (n < minSessions) {
      skipped++
      continue
    }
    if (!isPlausibleProjectRoot(rootPath, home, excludePrefixes)) {
      skipped++
      continue
    }
    // 已有项目覆盖该路径（项目 root 是 cwd 本身或其祖先）则不重复建
    const covered = existing.some(p => rootPath === p || rootPath.startsWith(`${p}/`))
    if (covered || getProjectByPath(rootPath)) {
      skipped++
      continue
    }
    const project = createProject({ name: path.basename(rootPath), rootPath })
    // createProject 默认 source 列由 DDL default 'manual' 兜底；此处显式置 auto
    conn.prepare(`UPDATE projects SET source = 'auto' WHERE id = ?`).run(project.id)
    existing.push(project.rootPath)
    created.push({ id: project.id, name: project.name, rootPath: project.rootPath, sessionCount: n })
    logger.info(`[task-service] project auto-discovered from sessions: ${project.id} (${project.rootPath}, ${n} sessions)`)
  }

  return { created, skipped }
}
