#!/usr/bin/env node
/**
 * session-hub 服务启动器：运行随包分发的 Nitro 预构建产物。
 *
 * 与仓库 pnpm start 同一默认安全基线：只监听本机回环地址；
 * 需要局域网访问时显式设置 HOST=0.0.0.0（或 ::）并同时设置 HUB_TOKEN。
 * 数据目录 ~/.session-hub 可用 HUB_HOME 覆盖（须绝对路径）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const serverEntry = path.join(pkgDir, '.output', 'server', 'index.mjs')

if (!fs.existsSync(serverEntry)) {
  console.error('[session-hub] 未找到服务端产物 .output/server/index.mjs——安装包可能不完整，请重装：npm i -g session-hub')
  process.exit(1)
}

// 默认安全基线与仓库 start 脚本一致：HOST=127.0.0.1，端口 3877
const env = {
  ...process.env,
  HOST: process.env.HOST || '127.0.0.1',
  PORT: process.env.PORT || '3877'
}

const child = spawn(process.execPath, [serverEntry], { stdio: 'inherit', env })
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => child.kill(sig))
}
child.on('exit', (code, signal) => {
  if (signal) process.exit(0)
  process.exit(code ?? 0)
})
