/**
 * Executor 注册表（RFC-003 §13.2）：内置 CLI 适配器 + 测试 mock 注入口。
 * probe 结果缓存 60s（cli-base）。
 */
import { probeCli, runCli } from './cli-base'
import type { CliAdapterConfig } from './cli-base'
import type { ExecutorProbe, ExecutorReceipt, ExecutorRunOptions, StageDispatchInfo, WorkflowExecutor } from './executor-types'

function makeCliExecutor(config: CliAdapterConfig): WorkflowExecutor {
  return {
    id: config.id,
    probe: () => probeCli(config),
    run: (stage, pack, opts) => runCli(config, stage, pack, opts)
  }
}

/** 各工具命令映射：flag 以 probe 实测为准，注释标 best-effort */
const BUILTIN: CliAdapterConfig[] = [
  {
    id: 'pi',
    probeCmd: ['pi', '--version'],
    buildCommand: (promptFile, opts) => ({
      // best-effort：pi 无头执行（正式 flag 以实测回写）
      cmd: 'pi',
      args: ['-p', promptFile, ...(opts.permission === 'full' ? ['--yolo'] : [])]
    }),
    extractSessionId: out => /session[ :]+([a-z0-9-]{8,})/i.exec(out)?.[1]
  },
  {
    id: 'dsh',
    probeCmd: ['dsh', '--version'],
    buildCommand: promptFile => ({
      // best-effort：DSH CLI 非交互调用（以实测回写）
      cmd: 'dsh',
      args: ['-p', promptFile]
    }),
    extractSessionId: out => /session[ -]([a-z0-9-]{8,})/i.exec(out)?.[1]
  },
  {
    id: 'claude',
    probeCmd: ['claude', '--version'],
    buildCommand: (promptFile, opts) => ({
      cmd: 'claude',
      args: ['-p', promptFile,
        ...(opts.permission === 'full'
          ? ['--dangerously-skip-permissions']
          : opts.permission === 'read-only' ? ['--permission-mode', 'plan'] : [])]
    }),
    extractSessionId: out => /session[ -]id:?\s*([a-z0-9-]{8,})/i.exec(out)?.[1]
  },
  {
    id: 'codex',
    probeCmd: ['codex', '--version'],
    buildCommand: (promptFile, opts) => ({
      cmd: 'codex',
      args: ['exec', promptFile,
        ...(opts.permission === 'read-only'
          ? ['--sandbox', 'read-only']
          : opts.permission === 'full' ? ['--sandbox', 'danger-full-access'] : [])]
    })
  }
]

const registered = new Map<string, WorkflowExecutor>()
for (const cfg of BUILTIN) registered.set(cfg.id, makeCliExecutor(cfg))

/** 测试注入 mock executor */
export function registerExecutor(executor: WorkflowExecutor): void {
  registered.set(executor.id, executor)
}

export function getExecutor(id: string): WorkflowExecutor | undefined {
  return registered.get(id)
}

export function availableExecutorIds(): string[] {
  return [...registered.keys()]
}

/** 全量探测（GET /api/executors） */
export async function probeAllExecutors(): Promise<Array<{ id: string } & ExecutorProbe>> {
  return Promise.all([...registered.values()].map(async ex => ({
    id: ex.id,
    ...(await ex.probe())
  })))
}

/** 便捷执行（engine 派发用） */
export async function runWithExecutor(
  executorId: string,
  stage: StageDispatchInfo,
  pack: string,
  opts: ExecutorRunOptions
): Promise<ExecutorReceipt> {
  const executor = registered.get(executorId)
  if (!executor) throw new Error(`Executor ${executorId} not registered`)
  return executor.run(stage, pack, opts)
}
