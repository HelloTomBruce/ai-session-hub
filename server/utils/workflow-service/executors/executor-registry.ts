/**
 * Executor 注册表（RFC-003 §13.2 + 声明式对齐）：
 *
 * 执行器来源于两处：
 * 1. 插件声明式——SessionPluginManifest.headless（唯一的正式来源）；
 *    且插件必须启用（isEnabled）才可作为执行器，未启用返回不可用。
 * 2. 手工/测试注入——registerExecutor()（mock 与 generic 逃生门）。
 *
 * 探测缓存 60s（cli-base）。
 */
import { pluginManager } from '../../plugin-manager'
import { probeCli, runCli } from './cli-base'
import type { CliAdapterConfig } from './cli-base'
import type { ExecutorProbe, ExecutorReceipt, ExecutorRunOptions, StageDispatchInfo, WorkflowExecutor } from './executor-types'

/** 手工/测试注册（优先级高于插件声明：同 id 覆盖） */
const manual = new Map<string, WorkflowExecutor>()

export function registerExecutor(executor: WorkflowExecutor): void {
  manual.set(executor.id, executor)
}

/** 从插件 manifest.headless 声明生成适配器（无声明返回 undefined） */
function pluginDerived(id: string): WorkflowExecutor | undefined {
  const status = pluginManager.getPluginDeclarations().find(p => p.manifest.id === id)
  if (!status) return undefined
  const spec = status.manifest.headless
  if (!spec) return undefined

  const config: CliAdapterConfig = {
    id,
    probeCmd: [spec.command, '--version'],
    buildCommand: (promptFile, opts) => ({
      cmd: spec.command,
      args: [
        ...spec.args.map((a: string) => a.replaceAll('{promptFile}', promptFile)),
        ...(spec.permissionArgs?.[opts.permission as 'read-only' | 'workspace-write' | 'full'] ?? [])
      ]
    }),
    ...(spec.sessionHintRegex
      ? {
          extractSessionId: (out: string) => new RegExp(spec.sessionHintRegex!).exec(out)?.[1]
        }
      : {})
  }

  const executor = makeCliExecutor(config)

  // 插件未启用 → 执行器不可用（声明了但被关闭 ≠ 支持）
  if (!status.isEnabled) {
    return {
      id,
      probe: async () => ({ available: false, reason: '插件未启用（设置弹窗可开启）' }),
      run: async () => ({ ok: false, durationMs: 0, lastError: '插件未启用' })
    }
  }
  return executor
}

export function getExecutor(id: string): WorkflowExecutor | undefined {
  return manual.get(id) ?? pluginDerived(id)
}

export function availableExecutorIds(): string[] {
  const ids = new Set<string>([...manual.keys()])
  for (const p of pluginManager.getPluginDeclarations()) {
    if (p.manifest.headless) ids.add(p.manifest.id)
  }
  return [...ids]
}

export async function probeAllExecutors(): Promise<Array<{ id: string } & ExecutorProbe>> {
  const ids = availableExecutorIds()
  return Promise.all(ids.map(async (id) => {
    const executor = getExecutor(id)
    if (!executor) return { id, available: false, reason: 'unknown' }
    return { id, ...(await executor.probe()) }
  }))
}

export async function runWithExecutor(
  executorId: string,
  stage: StageDispatchInfo,
  pack: string,
  opts: ExecutorRunOptions
): Promise<ExecutorReceipt> {
  const executor = getExecutor(executorId)
  if (!executor) throw new Error(`Executor ${executorId} not registered`)
  return executor.run(stage, pack, opts)
}

// ---------------------------------------------------------------------------
// CLI 基座复用（从 manifest 声明生成）
// ---------------------------------------------------------------------------

function makeCliExecutor(config: CliAdapterConfig): WorkflowExecutor {
  return {
    id: config.id,
    probe: () => probeCli(config),
    run: (stage, pack, opts) => runCli(config, stage, pack, opts)
  }
}
