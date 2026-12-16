import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// TASK-002 回归：saveMemoryWithDedup 的语义兜底——「换标题的重复」不再静默新建。
// 标题去重只拦同规范化标题，同一主题换个措辞的标题即可绕过（历史上 Grafeo
// 绑定主题曾存 3 份）。本文件验证 summary/content 相似度兜底路径。
//
// ⚠️ Grafeo 是独占锁库：node --test 按文件并行起进程，多个测试文件同时打开
// 同一个 memory.grafeo 会 GRAFEO-X001 冲突。触达 Grafeo 的测试文件必须用独立
// HUB_HOME 子目录，且必须在静态 import memory-service 之前设置环境变量
// （grafeo-service 构造函数在模块加载期解析路径），故此处用动态 import。

process.env.HUB_HOME = '.test-hub/sem-dedup'
fs.mkdirSync('.test-hub/sem-dedup', { recursive: true })

const { memoryService } = await import('../../server/utils/memory-service')

const T = `SemDedupTest${Date.now()}`
const A_CONTENT = [
  '## 痛点',
  'Nitro SSR 运行时加载 Rust 预编译 .node 二进制时报 MODULE_NOT_FOUND，本地能跑构建产物跑不起来。',
  '## 方案',
  '在 nuxt.config.ts 的 nitro.externals 中显式声明外部化原生依赖，避免打包器重写原生模块路径。',
  '## 边界',
  '仅影响 dev 与 production 的 SSR bundle，客户端 bundle 不受此配置影响。'
].join('\n')
const B_CONTENT = [
  '## 痛点',
  'Nitro SSR 运行时加载 Rust 预编译 .node 二进制时报 MODULE_NOT_FOUND，本地能跑构建产物跑不起来。',
  '## 方案',
  '在 nuxt.config.ts 的 nitro.externals 中显式声明外部化原生依赖，避免打包器重写原生模块路径。',
  '## 边界',
  '只影响 SSR bundle（dev/production），客户端构建与此无关。'
].join('\n')

async function countOfType(type: string): Promise<number> {
  const d = await memoryService.getGraphData({ type, limit: 500 })
  return d.nodes.filter(n => n.label === 'Memory').length
}

test('seed：写入第一条记忆（不同措辞的标题）', async () => {
  const r = await memoryService.saveMemoryWithDedup({
    type: T,
    title: `${T} 原生绑定模块加载失败排查`,
    summary: 'Nitro 加载 .node 二进制报 MODULE_NOT_FOUND 的根因与 externals 配置解法',
    content: A_CONTENT
  })
  assert.equal(r.dedup, 'created')
})

test('核心回归：换标题的高度相似内容被兜底拦截，不再静默新建', async () => {
  const r = await memoryService.saveMemoryWithDedup({
    type: T,
    title: `${T} Nitro 加载 .node 二进制踩坑记录`,
    summary: 'Nitro 加载 .node 二进制报 MODULE_NOT_FOUND 的根因与 externals 配置解法',
    content: B_CONTENT
  })
  assert.equal(r.dedup, 'semantic-duplicate')
  // 返回既有记忆作为事实源（id 是 seed 那条）
  const d = await memoryService.getGraphData({ type: T, limit: 500 })
  assert.equal(d.nodes.filter(n => n.label === 'Memory').length, 1)
})

test('不同主题不受影响：正常新建', async () => {
  const r = await memoryService.saveMemoryWithDedup({
    type: T,
    title: `${T} 完全无关的主题：Grafeo 文件锁排查`,
    summary: 'Grafeo 独占建议锁的排查路径',
    content: '## 现象\nGRAFEO-X001 数据库文件被其他进程锁定。\n## 解法\nlsof 定位持有者，挂起态进程先 CONT 再 TERM。'
  })
  assert.equal(r.dedup, 'created')
  assert.equal(await countOfType(T), 2)
})

test('显式 supersededIds 放行：确需演进时可建新记忆并建 SUPERSEDES 链', async () => {
  const first = await memoryService.saveMemoryWithDedup({
    type: T,
    title: `${T} 原生绑定模块加载失败排查`,
    summary: 'Nitro 加载 .node 二进制报 MODULE_NOT_FOUND 的根因与 externals 配置解法',
    content: A_CONTENT
  })
  const canonicalId = first.item.id
  const r = await memoryService.saveMemoryWithDedup({
    type: T,
    title: `${T} Nitro 二进制加载踩坑（实验修正版）`,
    summary: 'Nitro 加载 .node 二进制报 MODULE_NOT_FOUND 的根因与 externals 配置解法（修正版）',
    content: B_CONTENT,
    supersededIds: [canonicalId]
  })
  assert.equal(r.dedup, 'superseded')
  const d = await memoryService.getGraphData({ type: T, limit: 500 })
  assert.equal(d.nodes.filter(n => n.label === 'Memory').length, 3)
  const sup = d.edges.find(e => e.type === 'SUPERSEDES' && e.target === canonicalId)
  assert.ok(sup, '新记忆应 SUPERSEDES 旧记忆')
})
