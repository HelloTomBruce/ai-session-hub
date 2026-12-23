/**
 * Executor 接口契约（RFC-003 §13.2）：通道 B 的工具适配层。
 * 每个适配器自持命令映射（flag 以 probe 实测为准），权限档位映射到各工具沙箱参数。
 */
import type { spawn } from 'node:child_process'

export type PermissionLevel = 'read-only' | 'workspace-write' | 'full'

export interface ExecutorProbe {
  available: boolean
  version?: string
  reason?: string
}

export interface ExecutorReceipt {
  ok: boolean
  exitCode?: number
  /** 失败原因（超时/spawn error），引擎持久化到 stageRun.last_error */
  lastError?: string
  /** 优先取 agent 自报（SOP conclude 时上报）；headless 下由适配器从输出尾迹尽力提取 */
  sessionHint?: { platform: string, sessionId?: string }
  durationMs: number
  /** stdout 尾部 1-2 行，供 engine-crafted 结论引用 */
  summaryLine?: string
}

export interface StageDispatchInfo {
  runId: string
  stageRunId: string
  taskId: string
  title: string
  cwd: string
}

export interface ExecutorRunOptions {
  timeoutMs: number
  permission: PermissionLevel
  /** 流式日志回调（落盘 + SSE） */
  onLog: (line: string) => void
  /** 注入 spawn（测试用 mock 替换） */
  spawnFn?: typeof spawn
}

export interface WorkflowExecutor {
  id: string
  /** 探测：二进制在不在、版本；结果缓存 TTL 60s 由 registry 管理 */
  probe(): Promise<ExecutorProbe>
  /** 执行一个阶段：喂 ContextPack（Markdown），回结构化回执 */
  run(stage: StageDispatchInfo, pack: string, opts: ExecutorRunOptions): Promise<ExecutorReceipt>
}
