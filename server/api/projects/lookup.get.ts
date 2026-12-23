import { listProjects } from '../../utils/task-service/projects-store'
import { requireString } from '../../utils/validate'

/** 按会话 cwd 反查所属项目（最长前缀匹配 root_path，供会话详情页项目徽标用） */
export default defineEventHandler((event) => {
  const q = getQuery(event)
  const cwd = requireString(q.cwd, { field: 'cwd', min: 1 })
  const normalized = cwd.replace(/\/+$/, '')
  const match = listProjects({ includeArchived: true })
    .filter(p => normalized === p.rootPath || normalized.startsWith(`${p.rootPath}/`))
    .sort((a, b) => b.rootPath.length - a.rootPath.length)[0]
  return { success: true, project: match ?? null }
})
