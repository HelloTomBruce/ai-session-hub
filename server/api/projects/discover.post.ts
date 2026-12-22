import { syncProjectsFromSessions } from '../../utils/task-service/project-discovery'
import { requireNumber } from '../../utils/validate'

/** 从会话 cwd 自动识别并补建项目（幂等；minSessions 门槛可调，默认 2） */
export default defineEventHandler(async (event) => {
  const q = getQuery(event)
  const minSessions = requireNumber(q.minSessions, { field: 'minSessions', min: 1, max: 100, fallback: 2 })
  const result = syncProjectsFromSessions({ minSessions })
  return { success: true, ...result }
})
