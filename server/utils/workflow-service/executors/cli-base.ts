/**
 * CLI 工具适配器基座（RFC-003 §13.2）：spawn 进程、超时进程树 kill、
 * stdout/stderr 流式回调、回执组装。各具体 executor 只需提供命令与 flag 映射。
 * flag 以 probe 实测为准（RFC-003 设计声明），此处为 best-effort 映射。
 */
import crypto from 'node:crypto'
import os from 'node:os'
import pathMod from 'node:path'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import type { ExecutorReceipt, ExecutorRunOptions, StageDispatchInfo } from './executor-types'

export interface CommandSpec {
  cmd: string
  /** prompt 以临时文件传入的占位（部分 CLI 不接受超长 argv） */
  args: string[]
}

export interface CliAdapterConfig {
  id: string
  /** 探测命令（--version / --help） */
  probeCmd: string[]
  /** 由 prompt 文件路径 + 权限档位生成命令 */
  buildCommand: (promptFile: string, opts: { permission: string, cwd: string }) => CommandSpec
  /** 从输出尾迹提取 sessionId（尽力，提取不到返回 undefined） */
  extractSessionId?: (output: string) => string | undefined
}

const PROBE_TTL_MS = 60_000
const probeCache = new Map<string, { at: number, version?: string, ok: boolean, reason?: string }>()

function probeOnce(config: CliAdapterConfig): Promise<{ available: boolean, version?: string, reason?: string }> {
  return new Promise((resolve) => {
    let out = ''
    let settled = false
    const done = (r: { available: boolean, version?: string, reason?: string }) => {
      if (settled) return
      settled = true
      resolve(r)
    }
    try {
      const child: ChildProcess = spawn(config.probeCmd[0]!, config.probeCmd.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] })
      child.stdout?.on('data', (d) => {
        out += String(d)
      })
      child.on('error', (err) => {
        done({ available: false, reason: err.message })
      })
      child.on('close', (code) => {
        if (code === 0 || out.trim()) {
          done({ available: true, version: out.trim().split('\n')[0]?.slice(0, 40) })
        } else {
          done({ available: false, reason: `exit ${code}` })
        }
      })
      setTimeout(() => {
        try {
          child.kill()
        } catch {
          // 进程已退出
        }
        done({ available: false, reason: 'probe timeout' })
      }, 8000)
    } catch (err) {
      done({ available: false, reason: err instanceof Error ? err.message : String(err) })
    }
  })
}

export async function probeCli(config: CliAdapterConfig): Promise<{ available: boolean, version?: string, reason?: string }> {
  const cached = probeCache.get(config.id)
  if (cached && Date.now() - cached.at < PROBE_TTL_MS) {
    return { available: cached.ok, version: cached.version, reason: cached.reason }
  }
  const result = await probeOnce(config)
  probeCache.set(config.id, {
    at: Date.now(),
    ok: result.available,
    version: result.version,
    reason: result.reason
  })
  return result
}

function promptFilePath(stageRunId: string): string {
  return pathMod.join(os.tmpdir(), `wf-pack-${stageRunId}.md`)
}

/**
 * 执行一个阶段：prompt 写临时文件 → spawn CLI → 收 stdout/stderr → 回执。
 * 超时 SIGTERM，3s 未退 SIGKILL。
 */
export async function runCli(
  config: CliAdapterConfig,
  stage: StageDispatchInfo,
  pack: string,
  opts: ExecutorRunOptions
): Promise<ExecutorReceipt> {
  const startedAt = Date.now()
  const fs = await import('node:fs/promises')
  const promptFile = promptFilePath(stage.stageRunId)
  await fs.writeFile(promptFile, pack, 'utf-8')
  const spec = config.buildCommand(promptFile, { permission: opts.permission, cwd: stage.cwd })
  opts.onLog(`[dispatch] ${config.id} ${spec.cmd} ${spec.args.join(' ').slice(0, 120)}…`)

  return await new Promise<ExecutorReceipt>((resolve) => {
    let output = ''
    let settled = false
    let timedOut = false
    let childRef: ChildProcess | null = null

    const finish = (receipt: Omit<ExecutorReceipt, 'durationMs'>) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const tail = output.trim().split('\n').filter(Boolean).slice(-2)
      const sessionId = config.extractSessionId?.(output)
      resolve({
        durationMs: Date.now() - startedAt,
        summaryLine: tail.join(' / ').slice(0, 200),
        sessionHint: sessionId ? { platform: config.id, sessionId } : undefined,
        ...receipt
      })
    }

    const timer = setTimeout(() => {
      timedOut = true
      opts.onLog('[timeout] 超时，SIGTERM 进程树')
      childRef?.kill('SIGTERM')
      setTimeout(() => {
        try {
          childRef?.kill('SIGKILL')
        } catch {
          // 已退出
        }
      }, 3000)
      finish({ ok: false, lastError: 'timeout' })
    }, opts.timeoutMs)

    const spawnFn = opts.spawnFn ?? spawn
    childRef = spawnFn(spec.cmd, spec.args, { cwd: stage.cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    opts.onLog(`[pid] ${childRef.pid ?? '?'}`)

    childRef.stdout?.on('data', (d) => {
      const text = String(d)
      output += text
      for (const line of text.split('\n').filter(Boolean)) opts.onLog(line)
    })
    childRef.stderr?.on('data', (d) => {
      const text = String(d)
      output += text
      for (const line of text.split('\n').filter(Boolean)) opts.onLog(`[stderr] ${line}`)
    })
    childRef.on('error', (err) => {
      finish({ ok: false, lastError: err.message })
    })
    childRef.on('close', (code) => {
      finish({
        ok: code === 0 && !timedOut,
        exitCode: code ?? undefined,
        ...(timedOut ? { lastError: 'timeout' } : {})
      })
    })
  })
}

/** 清理临时 prompt 文件（回执后调用） */
export async function cleanupPromptFile(stageRunId: string): Promise<void> {
  const fs = await import('node:fs/promises')
  try {
    await fs.unlink(promptFilePath(stageRunId))
  } catch {
    // 文件不存在
  }
}

/** 供日志目录推导（engine 落盘用） */
export function logFileHint(runId: string, stageRunId: string): string {
  const hash = crypto.createHash('sha256').update(`${runId}:${stageRunId}`).digest('hex').slice(0, 8)
  return `${runId}/${stageRunId}-${hash}.log`
}
