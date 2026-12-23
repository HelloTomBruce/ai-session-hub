import fs from 'node:fs/promises'
import pathMod from 'node:path'
import { getHubDb } from '../../../utils/db'
import { getRun } from '../../../utils/workflow-service/runs-store'
import { optionalString } from '../../../utils/validate'

/** Run 日志（拼接各阶段日志文件文本；SSE tail 在 W5 前端打磨时叠加） */
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const q = getQuery(event)
  const stageRunId = optionalString(q.stageRunId, { field: 'stageRunId', max: 100 })
  const run = getRun(id!)
  if (!run) throw createError({ statusCode: 404, statusMessage: 'Run 不存在' })

  const hubHome = process.env.HUB_HOME?.trim() || pathMod.join(process.env.HOME ?? '', '.session-hub')
  const dir = pathMod.join(hubHome, 'logs', 'workflow-runs', id!)
  const files = stageRunId
    ? [pathMod.join(dir, `${stageRunId}.log`)]
    : (run.stages ?? []).map(st => pathMod.join(dir, `${st.id}.log`))

  const logs: Array<{ stageRunId: string, content: string }> = []
  for (const file of files) {
    try {
      logs.push({ stageRunId: pathMod.basename(file, '.log'), content: await fs.readFile(file, 'utf-8') })
    } catch {
      // 该阶段尚无日志
    }
  }
  void getHubDb
  return { success: true, logs }
})
