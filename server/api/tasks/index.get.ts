import { listTasks } from '../../utils/task-service/store'
import { optionalString, optionalBool, requireNumber } from '../../utils/validate'
import type { TaskStatus } from '../../utils/task-service/types'

const STATUSES = ['todo', 'in_progress', 'review', 'done', 'blocked', 'archived']

/** 任务列表：workspacePath 或 projectId 二选一作 scope，支持过滤/分页 */
export default defineEventHandler((event) => {
  const q = getQuery(event)
  const projectId = optionalString(q.projectId, { field: 'projectId', max: 100 })
  const workspacePath = optionalString(q.workspacePath, { field: 'workspacePath', max: 500 })
  // 不传 scope = 全局跨项目列表（全局任务板用）
  const scope = projectId
    ? { projectId }
    : workspacePath
      ? { workspacePath: workspacePath!.replace(/\/+$/, '') }
      : {}
  const statuses = optionalString(q.statuses, { field: 'statuses', max: 100 })
    ?.split(',').map(s => s.trim()).filter(s => STATUSES.includes(s)) as TaskStatus[] | undefined
  const result = listTasks(scope, {
    ...(optionalString(q.search, { field: 'search', max: 200 }) ? { search: optionalString(q.search, { field: 'search', max: 200 }) } : {}),
    ...(optionalString(q.status, { field: 'status', max: 20, oneOf: STATUSES }) ? { status: optionalString(q.status, { field: 'status', max: 20, oneOf: STATUSES }) as TaskStatus } : {}),
    ...(statuses && statuses.length > 0 ? { statuses } : {}),
    ...(optionalString(q.priority, { field: 'priority', max: 2, oneOf: ['P0', 'P1', 'P2'] }) ? { priority: optionalString(q.priority, { field: 'priority', max: 2, oneOf: ['P0', 'P1', 'P2'] }) as 'P0' | 'P1' | 'P2' } : {}),
    ...(optionalString(q.assignee, { field: 'assignee', max: 100 }) ? { assignee: optionalString(q.assignee, { field: 'assignee', max: 100 }) } : {}),
    ...(optionalString(q.updatedSince, { field: 'updatedSince', max: 40 }) ? { updatedSince: optionalString(q.updatedSince, { field: 'updatedSince', max: 40 }) } : {}),
    ...(optionalBool(q.hasPendingApproval, 'hasPendingApproval') !== undefined ? { hasPendingApproval: optionalBool(q.hasPendingApproval, 'hasPendingApproval') } : {}),
    ...(optionalBool(q.readyOnly, 'readyOnly') === true ? { readyOnly: true } : {}),
    ...(optionalBool(q.includeArchived, 'includeArchived') === false ? { includeArchived: false } : {}),
    limit: requireNumber(q.limit, { field: 'limit', min: 1, max: 500, fallback: 50 }),
    offset: requireNumber(q.offset, { field: 'offset', min: 0, fallback: 0 }),
    withWorkspace: true
  })
  return { success: true, ...result }
})
