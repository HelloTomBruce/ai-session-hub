/**
 * workflow MCP 工具（RFC-003 范围收敛版）：把多阶段任务打包为工作流——
 * 阶段即任务、依赖自动翻译、闸门阶段完成后需人批红放行下游。
 * 通道 A（拉取接力）：阶段就绪由在线 agent 经 workspace_task get_ready_tasks
 * 认领执行。执行器/Run 派发（通道 B）已裁撤，如需无人值守另行立项。
 */
import path from 'node:path'
import { getProjectByPath } from '../../task-service/projects-store'
import { mcpLogger } from '../../mcp-logger'
import {
  createWorkflow,
  getWorkflowById,
  getWorkflowStageStates,
  listWorkflows
} from '../../workflow-service/store'
import type { WorkflowStage } from '../../workflow-service/types'

import type { McpToolDefinition } from '../tool-types'

function requireString(args: Record<string, unknown>, field: string): string {
  const v = args[field]
  if (typeof v !== 'string' || !v.trim()) throw new Error(`Missing required '${field}'`)
  return v.trim()
}

function parseStages(raw: unknown): Array<Partial<WorkflowStage> & { title: string }> {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('stages 不能为空（至少一个阶段，title 必填）')
  }
  return (raw as Array<Record<string, unknown>>).map((rawStage, i) => {
    const title = typeof rawStage.title === 'string' && rawStage.title.trim()
      ? rawStage.title.trim()
      : (() => { throw new Error(`stages[${i}].title 必填`) })()
    const stage: Partial<WorkflowStage> & { title: string } = {
      id: typeof rawStage.id === 'string' && rawStage.id ? rawStage.id : `stage-${i + 1}`,
      title,
      dependsOn: Array.isArray(rawStage.dependsOn) ? (rawStage.dependsOn as string[]).map(String) : []
    }
    if (typeof rawStage.description === 'string') stage.description = rawStage.description
    if (typeof rawStage.priority === 'string') stage.priority = rawStage.priority as 'P0' | 'P1' | 'P2'
    if (rawStage.gate === 'approval') stage.gate = 'approval'
    return stage
  })
}

export const WorkflowTool: McpToolDefinition = {
  name: 'workflow',
  wrapsUntrusted: true,
  description: `Package multi-stage plans into workflows on the shared task board (stages become regular tasks with automatic dependency translation; agents execute them via workspace_task as dependencies complete — pull channel).

Actions:
- create: define a workflow {name, stages[]}. Each stage: {title, description?, priority?, dependsOn: [stage ids], gate?: "approval"}. gate:"approval" = after the stage completes, downstream stages are held (blocked) until a human approves on the session-hub board.
- status: per-stage live view {stageId, taskId, taskStatus, ready, blockedByApproval} — use this to report workflow progress.
- list: workflows of a project.

Rules: stages flow automatically when dependencies complete (no polling needed); gate approvals are resolved ONLY by the human on the session-hub board (agents can never self-approve); after approval the blocked task auto-resumes and becomes ready for pickup.`,
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['create', 'status', 'list'], description: 'Action to perform' },
      workspacePath: { type: 'string', description: 'Project root absolute path (required for create)' },
      projectId: { type: 'string', description: 'Project id — alternative filter for list' },
      workflowId: { type: 'string', description: 'Workflow id, required for status' },
      name: { type: 'string', description: 'create: workflow name' },
      description: { type: 'string', description: 'create: workflow description' },
      stages: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Stage id (defaults stage-N)' },
            title: { type: 'string' },
            description: { type: 'string' },
            priority: { type: 'string', enum: ['P0', 'P1', 'P2'] },
            dependsOn: { type: 'array', items: { type: 'string' }, description: 'Predecessor stage ids' },
            gate: { type: 'string', enum: ['approval'], description: 'Require human approval before releasing downstream stages' }
          },
          required: ['title']
        },
        description: 'create: workflow stages (dependency order resolved automatically)'
      }
    },
    required: ['action']
  },

  async handler({ args, name, startTime }) {
    const action = (args.action as string) || ''
    try {
      const result = await dispatch(action, args)
      mcpLogger.addLog({
        type: 'tool', name, params: args, status: 'success',
        durationMs: Date.now() - startTime,
        responsePreview: typeof result.message === 'string' ? result.message : action
      })
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      mcpLogger.addLog({
        type: 'tool', name, params: args, status: 'error',
        durationMs: Date.now() - startTime, error: message
      })
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: false, action, error: message }, null, 2) }],
        isError: true
      }
    }
  }
}

async function dispatch(action: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (action === 'list') {
    const projectId = typeof args.projectId === 'string' ? args.projectId : undefined
    const ws = typeof args.workspacePath === 'string' ? path.resolve(args.workspacePath) : undefined
    const pid = projectId ?? (ws ? getProjectByPath(ws)?.id : undefined)
    const workflows = listWorkflows(pid).map((w) => {
      const { stages } = getWorkflowStageStates(w)
      return {
        id: w.id, name: w.name, status: w.status,
        stages: stages.map(st => ({
          id: st.id, taskId: st.taskId, title: st.title, taskStatus: st.taskStatus,
          ready: st.ready, blockedByApproval: st.blockedByApproval, dangling: st.dangling
        }))
      }
    })
    return { ok: true, action, count: workflows.length, workflows, message: `${workflows.length} workflow(s)` }
  }

  if (action === 'status') {
    const workflowId = requireString(args, 'workflowId')
    const workflow = getWorkflowById(workflowId)
    if (!workflow) throw new Error(`Workflow ${workflowId} not found`)
    const { stages } = getWorkflowStageStates(workflow)
    const doneCount = stages.filter(st => st.taskStatus === 'done').length
    const readyStages = stages.filter(st => st.ready)
    return {
      ok: true, action,
      workflow: { id: workflow.id, name: workflow.name, status: workflow.status },
      progress: `${doneCount}/${stages.length} stages done`,
      stages: stages.map(st => ({
        id: st.id, taskId: st.taskId, title: st.title,
        taskStatus: st.taskStatus, ready: st.ready,
        blockedByApproval: st.blockedByApproval, gate: st.gate, dangling: st.dangling
      })),
      message: `Workflow "${workflow.name}": ${doneCount}/${stages.length} done.`
        + (readyStages.length > 0
          ? ` Ready for pickup: ${readyStages.map(st => `${st.id}(${st.taskId})`).join(', ')}.`
          : '')
        + (workflow.status === 'done' ? ' Workflow complete.' : '')
    }
  }

  if (action === 'create') {
    const workspacePath = typeof args.workspacePath === 'string' && args.workspacePath
      ? path.resolve(args.workspacePath)
      : (() => { throw new Error('Missing required \'workspacePath\'') })()
    const name = requireString(args, 'name')
    const stages = parseStages(args.stages)
    const { workflow } = createWorkflow(workspacePath, {
      name,
      description: typeof args.description === 'string' ? args.description : undefined,
      stages
    })
    const gated = workflow.stages.filter(st => st.gate === 'approval').length
    return {
      ok: true, action,
      workflowId: workflow.id,
      stages: workflow.stages.map(st => ({ id: st.id, taskId: st.taskId, title: st.title, gate: st.gate })),
      message: `Workflow "${workflow.name}" created with ${workflow.stages.length} stage task(s)`
        + (gated > 0 ? ` and ${gated} approval gate(s)` : '')
        + `. Agents pick stages via get_ready_tasks as dependencies complete. Use status for progress.`
    }
  }

  throw new Error(`Unknown action "${action}"`)
}
