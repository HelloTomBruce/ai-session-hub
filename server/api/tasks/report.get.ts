import { exportSummaryReport } from '../../utils/task-service/store'
import { getProjectById } from '../../utils/task-service/projects-store'
import { optionalString } from '../../utils/validate'

/** query 逗号串 → 合法 sections 数组 */
function parseSections(raw?: string): ('deliverables' | 'insights' | 'completed' | 'pending')[] | undefined {
  const valid: ('deliverables' | 'insights' | 'completed' | 'pending')[] = ['deliverables', 'insights', 'completed', 'pending']
  const parts = raw?.split(',').map(x => x.trim()).filter(Boolean).filter(x => valid.includes(x as typeof valid[number]))
  return parts && parts.length > 0 ? (parts as typeof valid) : undefined
}

/** 交付总结报告（Markdown） */
export default defineEventHandler((event) => {
  const q = getQuery(event)
  const projectId = optionalString(q.projectId, { field: 'projectId', max: 100 })
  const workspacePath = optionalString(q.workspacePath, { field: 'workspacePath', max: 500 })
  if (projectId) {
    const project = getProjectById(projectId)
    if (!project) throw createError({ statusCode: 404, statusMessage: '项目不存在' })
    const report = exportSummaryReport(
      { projectId },
      project.name,
      {
        ...(parseSections(optionalString(q.sections, { field: 'sections', max: 60 }))
          ? { sections: parseSections(optionalString(q.sections, { field: 'sections', max: 60 })) }
          : {}),
        ...(optionalString(q.since, { field: 'since', max: 40 }) ? { since: optionalString(q.since, { field: 'since', max: 40 }) } : {})
      }
    )
    return { success: true, report }
  }
  if (!workspacePath) {
    throw createError({ statusCode: 400, statusMessage: 'workspacePath 或 projectId 必传其一' })
  }
  const sections = parseSections(optionalString(q.sections, { field: 'sections', max: 60 }))
  const since = optionalString(q.since, { field: 'since', max: 40 })
  const report = exportSummaryReport(
    { workspacePath },
    workspacePath,
    {
      ...(sections ? { sections } : {}),
      ...(since ? { since } : {})
    }
  )
  return { success: true, report }
})
