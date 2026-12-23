import { getProjectByPath, listProjects } from '../../utils/task-service/projects-store'
import { listWorkflows, getWorkflowStageStates } from '../../utils/workflow-service/store'
import { optionalString } from '../../utils/validate'

/** 工作流列表（projectId 或 workspacePath 过滤；含每阶段实时状态） */
export default defineEventHandler((event) => {
  const q = getQuery(event)
  const projectId = optionalString(q.projectId, { field: 'projectId', max: 100 })
  const workspacePath = optionalString(q.workspacePath, { field: 'workspacePath', max: 500 })
  let projectIdResolved = projectId
  if (!projectIdResolved && workspacePath) {
    projectIdResolved = getProjectByPath(workspacePath)?.id
  }
  if (!projectIdResolved) {
    // 无过滤：跨项目列出（附项目名）
    const projectName = new Map(listProjects().map(p => [p.id, p.name]))
    return {
      success: true,
      workflows: listWorkflows().map((w) => {
        const { stages } = getWorkflowStageStates(w)
        return { ...w, projectName: projectName.get(w.projectId) ?? '', stages }
      })
    }
  }
  return {
    success: true,
    workflows: listWorkflows(projectIdResolved).map((w) => {
      const { stages } = getWorkflowStageStates(w)
      return { ...w, stages }
    })
  }
})
