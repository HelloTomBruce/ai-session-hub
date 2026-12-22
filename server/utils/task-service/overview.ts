/**
 * 项目进展速览聚合（RFC-002 §5 / §6）：任务状态分布 + pending 审批 + 最近决策
 * + 最近结论 + 相关会话（sessions_cache.cwd 前缀匹配 root_path，动态关联不落外键）。
 * REST /api/projects/[id]/overview 与 MCP get_project_overview 共用，防两处漂移。
 */
import { getHubDb } from '../db'
import { listTasks } from './store'
import type { Project } from './types'

export interface ProjectOverview {
  project: { id: string, name: string, rootPath: string, status: string, description?: string }
  taskSummary: ReturnType<typeof listTasks>['summary']
  pendingApprovals: Array<{ taskId: string, taskTitle: string, approvals: unknown[] }>
  recentDecisions: Array<Record<string, unknown>>
  recentConclusions: Array<Record<string, unknown>>
  sessions: { count: number, recent: Array<{ sessionId: string, platform: string, title: string, updatedAt: string }> }
  recentActivity: Array<{ taskId: string, field: string, at: string, from: string, to: string }>
}

const SESSION_LIMIT = 8
const RECENT_LIMIT = 5

export function getProjectOverview(project: Project): ProjectOverview {
  const { summary } = listTasks({ projectId: project.id }, { limit: 1 })
  const all = listTasks({ projectId: project.id }, { limit: 500 })

  const pendingApprovals = all.tasks
    .filter(t => (t.approvals ?? []).some(a => a.status === 'pending'))
    .map(t => ({
      taskId: t.id,
      taskTitle: t.title,
      approvals: (t.approvals ?? []).filter(a => a.status === 'pending')
    }))

  const recentDecisions = all.tasks
    .flatMap(t => (t.decisionLog ?? []).map(d => ({ taskId: t.id, taskTitle: t.title, ...d })))
    .slice(0, RECENT_LIMIT)

  const recentConclusions = all.tasks
    .flatMap(t => (t.conclusions ?? []).map(c => ({ taskId: t.id, taskTitle: t.title, ...c })))
    .slice(0, RECENT_LIMIT)

  const recentActivity = all.tasks
    .flatMap(t => (t.history ?? []).slice(0, 3).map(h => ({ taskId: t.id, taskTitle: t.title, ...h })))
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, RECENT_LIMIT)

  // 相关会话：root_path 前缀匹配会话 cwd（最长前缀语义已由 root_path 唯一性约束保证）
  const conn = getHubDb()
  let sessions: ProjectOverview['sessions'] = { count: 0, recent: [] }
  if (conn) {
    const count = (conn
      .prepare('SELECT COUNT(*) AS n FROM sessions_cache WHERE cwd LIKE ?')
      .get(`${project.rootPath}%`) as { n: number }).n
    const recent = conn
      .prepare('SELECT id, platform, title, updated_at FROM sessions_cache WHERE cwd LIKE ? ORDER BY updated_at DESC LIMIT ?')
      .all(`${project.rootPath}%`, SESSION_LIMIT) as Array<{ id: string, platform: string, title: string, updated_at: number }>
    sessions = {
      count,
      recent: recent.map(s => ({
        sessionId: s.id,
        platform: s.platform,
        title: s.title,
        updatedAt: new Date(s.updated_at).toISOString()
      }))
    }
  }

  return {
    project: {
      id: project.id,
      name: project.name,
      rootPath: project.rootPath,
      status: project.status,
      ...(project.description ? { description: project.description } : {})
    },
    taskSummary: summary,
    pendingApprovals,
    recentDecisions,
    recentConclusions,
    sessions,
    recentActivity
  }
}
