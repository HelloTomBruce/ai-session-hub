import { exportSummaryReport } from '../../utils/task-service/store'
import { requireString, optionalString } from '../../utils/validate'

/** 交付总结报告（Markdown） */
export default defineEventHandler((event) => {
  const q = getQuery(event)
  const workspacePath = requireString(q.workspacePath, { field: 'workspacePath', min: 1 })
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
