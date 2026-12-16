/**
 * 测试结束后的隔离断言：比对 prepare-test-home.mjs 采样的真实数据目录快照，
 * 确认整个测试窗口内 ~/.session-hub 零写入。
 *
 * - CI 环境：真实目录不存在 → 直接通过
 * - 本地环境：发现任何新增/修改/删除即失败（若并发运行着 session-hub 服务，
 *   其自身的数据同步也可能触发本断言——脚本会探测 3877 端口，服务在线时
 *   自动降级为警告，因为此时无法区分「服务写入」与「测试泄漏」）
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

/** 探测本机 3877（session-hub 默认端口）是否有服务在线 */
function isHubServerLikelyRunning() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port: 3877, timeout: 400 })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('timeout', () => {
      socket.destroy()
      resolve(false)
    })
    socket.once('error', () => resolve(false))
  })
}

const snapshotPath = path.resolve('.test-hub/real-home-snapshot.json')
if (!fs.existsSync(snapshotPath)) {
  console.error('[check] 未找到快照文件 .test-hub/real-home-snapshot.json（prepare-test-home.mjs 未运行？）')
  process.exit(1)
}
const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf-8'))
const realHome = path.join(os.homedir(), '.session-hub')

if (!fs.existsSync(realHome)) {
  console.log('[check] 真实数据目录不存在 → 测试零写入 ✓')
  process.exit(0)
}

const problems = []
const current = new Set(fs.readdirSync(realHome))
for (const [name, meta] of Object.entries(snapshot)) {
  const p = path.join(realHome, name)
  if (!current.has(name)) {
    problems.push(`${name} 被删除`)
    continue
  }
  const st = fs.statSync(p)
  if (Math.floor(st.mtimeMs) !== meta.mtimeMs || st.size !== meta.size) {
    problems.push(`${name} 被修改 (mtime/size 变化)`)
  }
  current.delete(name)
}
for (const name of current) problems.push(`${name} 新增`)

if (problems.length === 0) {
  console.log('[check] 真实数据目录零写入 ✓')
  process.exit(0)
}

const serverOnline = await isHubServerLikelyRunning()
if (serverOnline) {
  console.warn('[check] ⚠ 检测到真实数据目录在测试窗口内变化，但 3877 端口有 session-hub 服务在线：')
  for (const p of problems) console.warn('   -', p)
  console.warn('   服务自身的数据同步无法与测试写入区分，本次降级为警告（不阻塞）。')
  console.warn('   严格验证请停服后重跑 pnpm test。')
  process.exit(0)
}

console.error('[check] ✗ 检测到真实数据目录在测试窗口内发生变化：')
for (const p of problems) console.error('   -', p)
console.error('   排查提示：确认是否有并发运行的 session-hub 服务在同步数据；')
console.error('   若为测试写入，请检查是否绕过了 hubHome()/hubFile() 数据目录唯一入口。')
process.exit(1)
