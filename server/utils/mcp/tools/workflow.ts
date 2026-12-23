/**
 * workflow MCP 工具（RFC-003 W1）：向所有接入的 agent 暴露工作流通道 A 能力。
 * W1 action 面：create（建工作流+阶段任务+闸门登记）/ status（DAG 状态视图）/
 * list。run/pause/cancel 属于 W2/W3（通道 B 与调度器），本期不暴露。
 */
import path from 'node:path'
import { mcpLogger } from '../../mcp-logger'
import { getProjectByPath } from '../../task-service/projects-store'
import { createRun, listRuns } from '../../workflow-service/runs-store'
import { probeAllExecutors } from '../../workflow-service/executors/executor-registry'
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
    const gate = typeof rawStage.gate === 'string' && rawStage.gate === 'approval' ? 'approval' as const : undefined
    const stage: Partial<WorkflowStage> & { title: string } = {
      id: typeof rawStage.id === 'string' && rawStage.id ? rawStage.id : `stage-${i + 1}`,
      title,
      dependsOn: Array.isArray(rawStage.dependsOn) ? (rawStage.dependsOn as string[]).map(String) : []
    }
    if (typeof rawStage.taskId === 'string' && rawStage.taskId) stage.taskId = rawStage.taskId
    if (typeof rawStage.description === 'string') stage.description = rawStage.description
    if (typeof rawStage.priority === 'string') stage.priority = rawStage.priority as 'P0' | 'P1' | 'P2'
    if (gate) stage.gate = gate
    return stage
  })
}

export const WorkflowTool: McpToolDefinition = {
  name: 'workflow',
  wrapsUntrusted: true,
  description: `Create and track multi-stage workflows on the shared task board (channel A: pull-based relay — stages become regular tasks with dependencies; agents pick them up via workspace_task get_ready_tasks as dependencies complete).

Actions:
- create: define a workflow {name, stages[]}. Each stage: {title, description?, priority?, dependsOn: [stage ids], gate?: "approval"}. Stages are created (topological order) as regular tasks with translated dependencies. Use gate:"approval" on a stage to require human sign-off before downstream stages are released (human approves on the session-hub board).
- status: per-stage live view {stageId, taskId, taskStatus, ready, blockedByApproval, dangling} — use this to report workflow progress.
- list: workflows of a project.
- run: start a run of a workflow (channel B — headless executor spawns agent CLI per stage). Returns runId with status "pending-confirm" — a human must confirm on the session-hub board before processes are spawned (agents can never self-start). ALWAYS confirm with the user before calling run.
- runs: list runs of a workflow (stage statuses, executors, session bindings).
- executors: probe available agent CLIs (pi/dsh/claude/codex) with versions.
- pause/resume/cancel: lifecycle control of a run (runId required). cancel kills running executor processes and cancels pending stages; completed stages are kept.

Workflow rules: stages flow automatically when dependencies complete (no polling needed — pull channel); gate approvals must be resolved by the human on the session-hub board (agents can never self-approve); after resolve the downstream task auto-resumes and becomes ready.`,
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['create', 'status', 'list', 'run', 'runs', 'executors', 'pause', 'resume', 'cancel'], description: 'Action to perform' },
      workspacePath: { type: 'string', description: 'Project root absolute path (required for create)' },
      projectId: { type: 'string', description: 'Project id — alternative filter for list' },
      workflowId: { type: 'string', description: 'Workflow id, required for status/run/runs' },
      executor: { type: 'string', description: 'run: preferred executor id (pi/dsh/claude/codex; probe first). Omit = pull-only channel A' },
      permission: { type: 'string', enum: ['read-only', 'workspace-write', 'full'], description: 'run: executor permission level (default workspace-write)' },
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
        description: 'create: workflow stages (topological order will be resolved automatically)'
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
      return { ...w, stages }
    })
    return {
      ok: true, action, count: workflows.length,
      workflows: workflows.map(w => ({
        id: w.id,
        name: w.name,
        status: w.status,
        stages: w.stages.map(st => ({
          id: st.id, taskId: st.taskId, title: st.title, taskStatus: st.taskStatus,
          ready: st.ready, blockedByApproval: st.blockedByApproval, dangling: st.dangling
        }))
      })),
      message: `${workflows.length} workflow(s)`
    }
  }

  if (action === 'status') {
    const workflowId = typeof args.workflowId === 'string' && args.workflowId
      ? args.workflowId
      : (() => {
          throw new Error('Missing required \'workflowId\' for status')
        })()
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

  if (action === 'run') {
    const workflowId = requireString(args, 'workflowId')
    // W2：无 preferredTool 或全部探测不可用时保持 pending-confirm 等人确认/转通道 A
    const executorId = typeof args.executor === 'string' && args.executor ? args.executor : undefined
    const run = createRun({ workflowId, preferredExecutor: executorId })
    if (executorId) {
      const probes = await probeAllExecutors()
      const probe = probes.find(p => p.id === executorId)
      if (!probe || !probe.available) {
        return { ok: false, action, error: `executor ${executorId} 不可用: ${probe?.reason ?? 'unknown'}（可先调 executors action 探测）` }
      }
    }
    return {
      ok: true, action,
      runId: run.id,
      status: run.status,
      stages: run.stages?.map(st => ({ stageId: st.stageId, taskId: st.taskId, status: st.status })),
      message: `Run ${run.id} created (status: ${run.status}). `
        + (executorId
          ? `通道 B 预选 ${executorId}——人在 session-hub 确认后开始 spawn 进程。立即停止，不要轮询。`
          : '未指定 executor：确认后将走通道 A（任务就绪由在线 agent 拉取）。立即停止，不要轮询。'),
      nextStep: '人在 session-hub 前端或 REST POST /api/runs/:id/confirm 确认'
    }
  }

  if (action === 'runs') {
    const workflowId = typeof args.workflowId === 'string' && args.workflowId ? args.workflowId : undefined
    const runs = listRuns(workflowId)
    return {
      ok: true, action, count: runs.length,
      runs: runs.map(r => ({
        id: r.id, status: r.status,
        startedAt: r.startedAt, finishedAt: r.finishedAt,
        stages: r.stages?.map(st => ({
          stageId: st.stageId, taskId: st.taskId, status: st.status,
          executor: st.executor, sessionId: st.sessionId, lastError: st.lastError
        }))
      }))
    }
  }

  if (action === 'executors') {
    return { ok: true, action, executors: await probeAllExecutors() }
  }

  if (action === 'create') {
    const workspacePath = typeof args.workspacePath === 'string' && args.workspacePath
      ? path.resolve(args.workspacePath)
      : (() => { throw new Error('Missing required \'workspacePath\'') })()
    const name = typeof args.name === 'string' && args.name.trim()
      ? args.name.trim()
      : (() => {
          throw new Error('Missing required \'name\'')
        })()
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

  if (action === 'pause' || action === 'resume' || action === 'cancel') {
    const runId = requireString(args, 'runId')
    const { pauseRun, resumeRun, cancelRun } = await import('../../workflow-service/scheduler')
    const fn = action === 'pause' ? pauseRun : action === 'resume' ? resumeRun : cancelRun
    const run = fn(runId)
    if (!run) throw new Error(`Run ${runId} 不存在或状态不允许 ${action}`)
    return {
      ok: true, action, runId: run.id, status: run.status,
      message: `Run ${run.id} → ${run.status}`
    }
  }

  throw new Error(`Unknown action "${action}"`)
}
