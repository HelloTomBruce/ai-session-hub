import crypto from 'node:crypto'
/**
 * 任务服务内部共享的小工具（store.ts 与 projects-store.ts 共用）。
 * 不对外导出业务函数。
 */
import { getHubDb } from '../db'
import path from 'node:path'

export function db() {
  const conn = getHubDb()
  if (!conn) throw new Error('[task-service] SQLite 连接不可用（getHubDb 返回 null）')
  return conn
}

export function normalizePath(p: string): string {
  return path.resolve(p)
}

export function nowIso(): string {
  return new Date().toISOString()
}

export function shortHash(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 8)
}

export { getHubDb }
