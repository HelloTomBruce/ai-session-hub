import { createTask, createTasks } from '../../utils/task-service/store'
import { requireString, optionalString } from '../../utils/validate'
import { normalizeRunTarget } from '../../utils/task-service/types'

/** 创建任务（单条 body 或 tasks[] 批量） */
export default defineEventHandler(async (event) => {
  const body = await readJsonBody<Record<string, unknown>>(event)
  const workspacePath = requireString(body.workspacePath, { field: 'workspacePath', min: 1 })
  const runTarget = normalizeRunTarget(body.runTarget)

  if (Array.isArray(body.tasks) && body.tasks.length > 0) {
    const items = (body.tasks as Array<Record<string, unknown>>).map(t => ({
      title: requireString(t.title, { field: 'title', min: 1, max: 300 }),
      description: optionalString(t.description, { field: 'description', max: 20000 }),
      priority: optionalString(t.priority, { field: 'priority', max: 2, oneOf: ['P0', 'P1', 'P2'] }) as 'P0' | 'P1' | 'P2' | undefined,
      tags: Array.isArray(t.tags) ? (t.tags as string[]).map(String) : undefined,
      assignee: optionalString(t.assignee, { field: 'assignee', max: 100 }),
      dependsOn: Array.isArray(t.dependsOn) ? (t.dependsOn as string[]).map(String) : undefined,
      ...(runTarget ? { runTarget } : {})
    }))
    const created = createTasks(workspacePath, items)
    return { success: true, tasks: created }
  }

  const task = createTask(workspacePath, {
    title: requireString(body.title, { field: 'title', min: 1, max: 300 }),
    description: optionalString(body.description, { field: 'description', max: 20000 }),
    priority: optionalString(body.priority, { field: 'priority', max: 2, oneOf: ['P0', 'P1', 'P2'] }) as 'P0' | 'P1' | 'P2' | undefined,
    tags: Array.isArray(body.tags) ? (body.tags as string[]).map(String) : undefined,
    assignee: optionalString(body.assignee, { field: 'assignee', max: 100 }),
    dependsOn: Array.isArray(body.dependsOn) ? (body.dependsOn as string[]).map(String) : undefined,
    ...(runTarget ? { runTarget } : {})
  })
  return { success: true, task }
})
