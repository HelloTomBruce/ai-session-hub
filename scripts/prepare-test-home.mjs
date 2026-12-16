/**
 * 测试数据目录准备：每次 `pnpm test` 前重建 `.test-hub`。
 *
 * 测试通过 HUB_HOME 指向仓库内的临时目录，绝不写用户真实数据目录（~/.session-hub）。
 * 这样既能在沙箱/CI 下跑，也避免测试污染生产库。
 *
 * 同时对真实数据目录（若存在）做快照，供测试结束后的
 * check-real-home-untouched.mjs 比对，断言测试全程零写入。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = path.resolve('.test-hub')
fs.rmSync(dir, { recursive: true, force: true })
fs.mkdirSync(dir, { recursive: true })

// 快照真实数据目录顶层条目（mtime/size），测试结束后比对
const realHome = path.join(os.homedir(), '.session-hub')
const snapshot = {}
if (fs.existsSync(realHome)) {
  for (const entry of fs.readdirSync(realHome, { withFileTypes: true })) {
    const st = fs.statSync(path.join(realHome, entry.name))
    snapshot[entry.name] = { mtimeMs: Math.floor(st.mtimeMs), size: st.size }
  }
}
fs.writeFileSync(path.join(dir, 'real-home-snapshot.json'), JSON.stringify(snapshot))

console.log(`[test] HUB_HOME -> ${dir}`)
console.log(`[test] 真实数据目录快照: ${realHome} (${Object.keys(snapshot).length} 项)`)
