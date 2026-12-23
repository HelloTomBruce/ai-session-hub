/**
 * ContextPack 的记忆召回封装（RFC-003 §13.3）：
 * 调 memoryService.recallMemories 取项目相关经验（Gotcha/ADR 优先），
 * 截断到预算内；空结果返回 undefined（不渲染该段）。
 */
import { memoryService } from '../memory-service'

export async function recallMemoriesForContext(cwd: string, maxChars: number): Promise<string | undefined> {
  try {
    const memories = await memoryService.recallMemories({
      query: '避坑 经验 架构决策 gotcha',
      cwd,
      limit: 3,
      source: 'workflow-engine'
    })
    if (memories.length === 0) return undefined
    const perMax = Math.max(200, Math.floor(maxChars / memories.length))
    const lines = memories.map(m =>
      `- [${m.type}] ${m.title}：${(m.summary ?? '').slice(0, perMax)}`
    )
    const text = lines.join('\n')
    return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text
  } catch {
    // 记忆服务不可用不阻塞派发
    return undefined
  }
}
