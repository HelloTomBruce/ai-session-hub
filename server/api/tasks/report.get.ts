import { exportSummaryReport, getProjectById } from '../../utils/task-service/store'
import { optionalString } from '../../utils/validate'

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
        ...(optionalString(q.sections, { field: 'sections', max: 60 })
          ? { sections: optionalString(q.sections, { field: 'sections', max: 60 })!.split(',').map(x => x.trim()).filter(x => ['deliverables', 'insights', 'completed', 'pending'].includes(x)) as ('deliverables' | 'insights' | 'completed' | 'pending')[] }
          : {}),
        ...(optionalString(q.since, { field: 'since', max: 40 }) ? { since: optionalString(q.since, { field: 'since', max: 40 }) } : {})
      }
    )
    return { success: true, report }
  }
  if (!workspacePath) {
    throw createError({ statusCode: 400, statusMessage: 'workspacePath 或 projectId 必传其一' })
  }
  // query 参数以逗号分隔串传入（如 sections=completed,pending）
  const sectionsRaw = optionalString(q.sections, { field: 'sections', max: 60 })
  const sections = sectionsRaw?.split(',').map(x => x.trim()).filter(Boolean).filter(x => ['deliverables', 'insights', 'completed', 'pending'].includes(x))
  const since = optionalString(q.since, { field: 'since', max: 40 })
  const report = exportSummaryReport(
    { workspacePath },
    workspacePath,
    {
      ...(sections && sections.length > 0 ? { sections: sections as ('deliverables' | 'insights' | 'completed' | 'pending')[] } : {}),
      ...(since ? { since } : {})
    }
  )
  return { success: true, report }
})
