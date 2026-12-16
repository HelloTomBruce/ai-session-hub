import { evaluateSessionValue, type EvaluationContext } from '@session-hub/analyzer'
import { knowledgeService } from '../../../utils/knowledge-service'
import { cacheService } from '../../../utils/cache-service'
import { getSessionMessages } from '../../../utils/session-service'
import { getLLMProviderSettings } from '../../../utils/llm-provider-config'
import { isDiagnosisEnabled } from '../../../utils/diagnosis-flag'
import type { PlatformType, UnifiedSession, SessionMessage } from '../../../utils/types'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const query = getQuery(event)
  const platform = (query.platform ? String(query.platform) : 'pi') as PlatformType
  const body = await readBody(event).catch(() => ({}))

  if (!id) {
    throw createError({ statusCode: 400, statusMessage: 'Missing session id' })
  }
  if (!isDiagnosisEnabled()) {
    throw createError({
      statusCode: 409,
      statusMessage: '诊断功能默认已关闭（HUB_DIAGNOSIS 未开启）。如需使用会话效能诊断，请设置环境变量 HUB_DIAGNOSIS=on 后重启服务。'
    })
  }

  // 1. Get cached session or adapter session
  const detail = cacheService.getCachedSessionDetail(platform, id)
  let session: UnifiedSession | null = detail.session
  let messages: SessionMessage[] = detail.messages

  if (!session || messages.length === 0) {
    const raw = getSessionMessages(platform, id)
    if (!session && raw.session) session = raw.session
    if (messages.length === 0 && raw.messages) messages = raw.messages
  }

  if (!session) {
    session = {
      id,
      cli: platform,
      category: 'cli',
      title: body.title || '会话',
      cwd: body.cwd || process.cwd(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messageCount: messages.length,
      rawLocation: ''
    }
  }

  const activeSession: UnifiedSession = session

  // 2. Build Evaluation Context
  const evalCtx: EvaluationContext = {
    sessionId: activeSession.id,
    platform: activeSession.cli,
    title: activeSession.title,
    cwd: activeSession.cwd,
    createdAt: activeSession.createdAt,
    updatedAt: activeSession.updatedAt,
    messages: messages.map(m => ({
      role: m.role,
      content: m.content,
      thought: m.thought,
      toolCalls: m.toolCalls
    }))
  }

  // 4. Run Evaluation Engine
  const llmProvider = getLLMProviderSettings()
  const report = await evaluateSessionValue(evalCtx, {
    llmProvider: llmProvider.enabled ? llmProvider : undefined
  })

  // 5. Save Evaluation Cache
  knowledgeService.saveEvaluation(report, activeSession.cli)

  // 6. 资产沉淀统一走流式接口的 LLM 抽取；非流式仅保存评估（候选状态不落假资产）
  return {
    success: true,
    data: report,
    harvestStatus: report.isWorthSaving ? 'candidate' : 'skipped'
  }
})
