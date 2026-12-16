#!/usr/bin/env node
/**
 * 构建 npm 发布包：把预构建的 Nitro 产物装配成可 `npm publish` 的 staging 目录。
 *
 * 设计（为什么不是直接发布仓库根目录）：
 * - 根 package.json 是 pnpm workspace / 开发清单：private:true、dependencies 里混着
 *   nuxt/tailwindcss 等构建期依赖与 @session-hub/* workspace 协议包——直接发布会让
 *   用户机器白装整个框架，workspace: 协议更是 npm publish 直接拒绝的非法区间。
 * - 因此根清单保持 private 不动（防止误发布），由本脚本生成受控的发布清单：
 *   dependencies 仅含 Nitro 外部化的运行时模块（.output/server/package.json 是
 *   构建产物自带的权威清单），版本号以仓库根 package.json 的 version 为唯一事实源。
 *
 * 产物：dist-npm/
 *   ├── package.json        受控发布清单（dependencies 精确锁定构建时版本）
 *   ├── .output/            预构建服务端 + 客户端产物（外部化 node_modules 已剔除，
 *   │                       由用户端 npm 按 optionalDependencies 解析平台原生二进制）
 *   ├── bin/                session-hub 启动器 + hub CLI
 *   ├── README.md / LICENSE / .env.example
 *
 * 用法：node scripts/build-npm-package.mjs → npm pack dist-npm / npm publish dist-npm
 */
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve('.')
const dist = path.join(root, 'dist-npm')

const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'))
const version = rootPkg.version
if (!version) {
  console.error('[npm-pkg] 根 package.json 缺少 version，无法确定发布版本')
  process.exit(1)
}

// Nitro 构建产物自带的权威外部化依赖清单
const serverPkgPath = path.join(root, '.output', 'server', 'package.json')
if (!fs.existsSync(serverPkgPath)) {
  console.error('[npm-pkg] 未找到 .output/server/package.json，请先执行 pnpm build')
  process.exit(1)
}
const serverPkg = JSON.parse(fs.readFileSync(serverPkgPath, 'utf-8'))

// 平台专属二进制包不进发布 dependencies：@grafeo-db/js 自身的 optionalDependencies
// 会在用户机器安装时按平台自动解析（darwin-arm64/-x64、linux-gnu/-musl、win32）
const dependencies = {}
for (const [name, ver] of Object.entries(serverPkg.dependencies || {})) {
  if (/^@grafeo-db\/js-(darwin|linux|win32|sunos|android|freebsd)/.test(name)) continue
  dependencies[name] = ver
}

// 清空旧 staging，装配新包
fs.rmSync(dist, { recursive: true, force: true })
fs.mkdirSync(path.join(dist, 'bin'), { recursive: true })

// 受控发布清单：dependencies 精确锁定构建时版本（^ 区间会让用户装到与构建产物
// 不一致的运行时，Nitro 产物按精确版本生成，此处必须原样锁定）
const publishPkg = {
  name: 'session-hub',
  version,
  description: '本地单机中枢：多源 AI 编码会话聚合、智能检索、效能诊断与知识资产沉淀（含 MCP 服务）',
  license: 'MIT',
  type: 'module',
  bin: {
    'session-hub': './bin/serve.mjs',
    'hub': './bin/hub.mjs'
  },
  files: ['.output', 'bin', 'README.md', 'LICENSE', '.env.example'],
  engines: { node: '>=20.19.0' },
  keywords: ['ai', 'mcp', 'claude', 'codex', 'sessions', 'sqlite', 'fulltext-search', 'nuxt'],
  repository: rootPkg.repository,
  dependencies
}
fs.writeFileSync(path.join(dist, 'package.json'), JSON.stringify(publishPkg, null, 2) + '\n')

// 复制构建产物与运行时资产（剔除外部化 node_modules，改由用户端 dependencies 解析）
fs.cpSync(path.join(root, '.output'), path.join(dist, '.output'), { recursive: true })
fs.rmSync(path.join(dist, '.output', 'server', 'node_modules'), { recursive: true, force: true })
fs.cpSync(path.join(root, 'bin'), path.join(dist, 'bin'), { recursive: true })
for (const f of ['README.md', 'LICENSE', '.env.example']) {
  const src = path.join(root, f)
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dist, f))
}

const sizeMB = (fs.statSync(path.join(dist, '.output', 'server', 'index.mjs')).size / 1e6).toFixed(1)
console.log(`[npm-pkg] dist-npm 就绪: version=${version}, dependencies=${Object.keys(dependencies).length} 项, server entry ${(sizeMB)}MB`)
console.log('[npm-pkg] 下一步: npm pack dist-npm（打包含内容清单）→ npm publish dist-npm（发布需 npm 账号）')
