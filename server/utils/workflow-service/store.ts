/**
 * 工作流存储（RFC-003 §12.2）：workflows 表 CRUD + 阶段任务建立。
 * - 创建按拓扑序逐个建任务（前驱先建拿 taskId），stage 依赖翻译为 task dependsOn
 * - stages JSON 自包含（taskId 回填），视图实时 join tasks 推导就绪/阻塞
 * - 零新状态机：放行语义 = task-service isTaskReady 依赖判定
 */
import crypto from 'node:crypto'
import path from 'node:path'
import { getHubDb } from '../db'
import { logger } from '../logger'
import { isTaskReady } from '../task-service/pipeline'
import { createTask, getTask, listTasks } from '../task-service/store'
import { ensureProjectForWorkspace, getProjectById } from '../task-service/projects-store'
import type { ProjectTask } from '../task-service/types'
import type { CreateWorkflowInput, Workflow, WorkflowStage, WorkflowStageState } from './types'

interface WorkflowRow {
  id: string
  project_id: string
  name: string
  description: string | null
  stages: string
  status: string
  created_at: string
  updated_at: string
}

function rowToWorkflow(row: WorkflowRow): Workflow {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    description: row.description || undefined,
    stages: JSON.parse(row.stages) as WorkflowStage[],
    status: (['active', 'done', 'archived'].includes(row.status) ? row.status : 'active') as Workflow['status'],
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function db() {
  const conn = getHubDb()
  if (!conn) throw new Error('[workflow-service] SQLite 连接不可用（getHubDb 返回 null）')
  return conn
}

function hash10(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 10)
}

/**
 * 创建工作流：按拓扑序逐个建任务（前驱先建拿 taskId），stage 依赖翻译为
 * task dependsOn；stages JSON 回填 taskId 后落库。
 */
export function createWorkflow(
  workspacePath: string,
  input: CreateWorkflowInput
): { workflow: Workflow, workspacePath: string } {
  if (!input.name?.trim()) throw new Error('Workflow name is required')
  const rawStages = input.stages ?? []
  if (rawStages.length === 0) throw new Error('Workflow requires at least one stage')

  const wsPath = path.resolve(workspacePath)
  const project = ensureProjectForWorkspace(wsPath)
  const now = new Date().toISOString()
  const wfId = `wf-${hash10(`${project.id}:${input.name}:${now}`)}`

  // 拓扑排序（Kahn；检测环与未知前驱）
  const resolved = new Set<string>()
  const ordered: WorkflowStage[] = []
  let pending = rawStages.map((st, i) => ({
    id: st.id ?? `stage-${i + 1}`,
    taskId: st.taskId,
    title: st.title,
    description: st.description,
    priority: st.priority,
    dependsOn: [...(st.dependsOn ?? [])],
    ...(st.gate ? { gate: st.gate } : {})
  })) as WorkflowStage[]
  while (pending.length > 0) {
    const ready = pending.filter(st => st.dependsOn.every(dep => resolved.has(dep)))
    if (ready.length === 0) {
      throw new Error(`stages 存在循环依赖或未知前驱: ${pending.map(p => p.title).join(', ')}`)
    }
    for (const st of ready) {
      resolved.add(st.id)
      ordered.push(st)
    }
    pending = pending.filter(st => !ready.includes(st))
  }

  // 逐个（拓扑序）建任务；stage 依赖翻译为前驱 stage 的 taskId
  const stageTaskId = new Map<string, string>()
  for (const stage of ordered) {
    if (stage.taskId) {
      stageTaskId.set(stage.id, stage.taskId)
      continue
    }
    const task = createTask(wsPath, {
      title: stage.title,
      description: stage.description,
      priority: stage.priority,
      dependsOn: stage.dependsOn.map(dep => stageTaskId.get(dep)).filter((x): x is string => !!x)
    })
    stageTaskId.set(stage.id, task.id)
    stage.taskId = task.id
  }

  const workflow: Workflow = {
    id: wfId,
    projectId: project.id,
    name: input.name.trim(),
    description: input.description,
    stages: ordered,
    status: 'active',
    createdAt: now,
    updatedAt: now
  }

  db()
    .prepare(
      `INSERT INTO workflows (id, project_id, name, description, stages, status, created_at, updated_at)
       VALUES (@id, @projectId, @name, @description, @stages, @status, @createdAt, @updatedAt)`
    )
    .run({
      id: workflow.id,
      projectId: workflow.projectId,
      name: workflow.name,
      description: workflow.description ?? '',
      stages: JSON.stringify(workflow.stages),
      status: workflow.status,
      createdAt: workflow.createdAt,
      updatedAt: workflow.updatedAt
    })
  logger.info(`[workflow-service] workflow created ${workflow.id} (${workflow.stages.length} stages)`)
  return { workflow, workspacePath: wsPath }
}

export function getWorkflowById(id: string): Workflow | undefined {
  const row = db().prepare(`SELECT * FROM workflows WHERE id = ?`).get(id) as WorkflowRow | undefined
  return row ? rowToWorkflow(row) : undefined
}

export function listWorkflows(projectId?: string, opts?: { includeArchived?: boolean }): Workflow[] {
  // projectId 为 undefined 时不传绑定参数（better-sqlite3 对 undefined 绑定抛 RangeError）
  const rows = (
    projectId
      ? db().prepare(`SELECT * FROM workflows WHERE project_id = ? ORDER BY created_at DESC`).all(projectId)
      : db().prepare(`SELECT * FROM workflows ORDER BY created_at DESC`).all()
  ) as WorkflowRow[]
  return rows
    .map(rowToWorkflow)
    .filter(w => opts?.includeArchived === false ? w.status !== 'archived' : true)
}

export function updateWorkflowStatus(id: string, status: Workflow['status']): Workflow | undefined {
  const conn = db()
  conn
    .prepare(`UPDATE workflows SET status = ?, updated_at = ? WHERE id = ?`)
    .run(status, new Date().toISOString(), id)
  return getWorkflowById(id)
}

export function deleteWorkflow(id: string): boolean {
  // 仅删 workflow 记录；阶段任务保留（任务板事实源不随打包视图删除）
  return db().prepare(`DELETE FROM workflows WHERE id = ?`).run(id).changes > 0
}

/**
 * 阶段实时状态视图：join tasks 推导就绪/阻塞/悬空（RFC-003 §12.2）。
 * 悬空 = 阶段任务被删除 → dangling 提示，绝不阻塞读写。
 */
export function getWorkflowStageStates(workflow: Workflow): {
  workflow: Workflow
  stages: WorkflowStageState[]
  workspacePath?: string
} {
  const project = getProjectById(workflow.projectId)
  if (!project) {
    return { workflow, stages: [] }
  }
  const wsPath = project.rootPath
  const taskById = new Map<string, ProjectTask>()
  for (const t of listTasks({ workspacePath: wsPath }, { limit: 500 }).tasks) {
    taskById.set(t.id, t)
  }

  const stages: WorkflowStageState[] = workflow.stages.map((st) => {
    const task = st.taskId ? taskById.get(st.taskId) : undefined
    const depTasks = st.dependsOn
      .map(dep => workflow.stages.find(x => x.id === dep))
      .filter((x): x is WorkflowStage => !!x)
      .map(x => (x.taskId ? taskById.get(x.taskId) : undefined))
      .filter(Boolean) as ProjectTask[]
    return {
      ...st,
      ...(task ? { taskStatus: task.status } : {}),
      ready: !!task && isTaskReady(task, depTasks.length > 0 ? [...taskById.values()] : [task!]),
      blockedByApproval: !!(task?.approvals ?? []).some(a => a.status === 'pending'),
      dangling: !!st.taskId && !task
    }
  })
  return { workflow, stages, workspacePath: wsPath }
}

/** 工作流是否全部阶段完成（done 联动判定） */
export function isWorkflowComplete(workflow: Workflow): boolean {
  const project = getProjectById(workflow.projectId)
  if (!project) return false
  return workflow.stages.every(st =>
    st.taskId ? getTask(project.rootPath, st.taskId)?.status === 'done' : false
  )
}
