/**
 * AI 会话效能诊断开关（TASK-012）：默认关闭，显式开启才允许诊断端点调用 LLM。
 * 四个 HTTP 端点（evaluate.post / evaluate/stream.post / diagnose.post / diagnose/stream.post）
 * 统一经此判断，避免各自内联解析导致行为漂移。
 */
export function isDiagnosisEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = (env.HUB_DIAGNOSIS || '').trim().toLowerCase()
  return flag === 'on' || flag === '1' || flag === 'true'
}
