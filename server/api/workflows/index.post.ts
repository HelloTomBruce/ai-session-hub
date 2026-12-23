import { createWorkflow } from '../../utils/workflow-service/store'
import type { WorkflowStage } from '../../utils/workflow-service/types'
import { requireString, optionalString, optionalStringArray } from '../../utils/validate'

/** 创建工作流（按拓扑序建阶段任务 + 登记闸门） */
export default defineEventHandler(async (event) => {
  const body = await readJsonBody<Record<string, unknown>>(event)
  const workspacePath = requireString(body.workspacePath, { field: 'workspacePath', min: 1 })
  const name = requireString(body.name, { field: 'name', min: 1, max: 200 })
  const stagesRaw = body.stages
  if (!Array.isArray(stagesRaw) || stagesRaw.length === 0) {
    throw createError({ statusCode: 400, statusMessage: 'stages 不能为空' })
  }
  const stages = stagesRaw.map((raw: Record<string, unknown>, i: number) => {
    const dependsOn = optionalStringArray(raw.dependsOn, { field: 'dependsOn', maxItems: 20 }) ?? []
    const gate = optionalString(raw.gate, { field: 'gate', max: 20, oneOf: ['approval'] })
    const stage: Partial<WorkflowStage> & { title: string } = {
      id: optionalString(raw.id, { field: 'id', max: 100 }) ?? `stage-${i + 1}`,
      title: requireString(raw.title, { field: 'title', min: 1, max: 300 }),
      dependsOn
    }
    if (typeof raw.taskId === 'string' && raw.taskId) stage.taskId = raw.taskId
    const description = optionalString(raw.description, { field: 'description', max: 20000 })
    if (description) stage.description = description
    const priority = optionalString(raw.priority, { field: 'priority', max: 2, oneOf: ['P0', 'P1', 'P2'] })
    if (priority) stage.priority = priority as 'P0' | 'P1' | 'P2'
    if (gate) stage.gate = gate as 'approval'
    return stage
  })
  const result = createWorkflow(workspacePath, {
    name,
    description: optionalString(body.description, { field: 'description', max: 2000 }),
    stages
  })
  return { success: true, workflow: result.workflow, workspacePath: result.workspacePath }
})
