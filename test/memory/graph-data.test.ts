import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import { hubHome } from '../../server/utils/db'
import { memoryService } from '../../server/utils/memory-service'

// 回归背景（TASK-001）：getGraphData 旧实现把 LIMIT 放在「Memory × OPTIONAL MATCH 实体
// 展开」后的行上，多实体记忆占多行，限额被行稀释——192 条库默认只返回 34 条。
// 本文件用真实 Grafeo（HUB_HOME=.test-hub 隔离）验证限额与过滤均作用在「记忆条数」上。
//
// ⚠️ 本文件独占 .test-hub 根目录的 Grafeo 锁：node --test 按文件并行起进程，
// 其他触达 Grafeo 的测试文件请使用独立 HUB_HOME 子目录（参考 semantic-dedup.test.ts）。

const T = `GraphFixTest${Date.now()}`
const countMemories = (d: { nodes: Array<{ label?: string }> }) =>
  d.nodes.filter(n => n.label === 'Memory').length

test('测试隔离：Grafeo 路径走 hubFile，HUB_HOME 生效、不写真实目录', () => {
  const home = hubHome()
  // 本文件会真实读写 Grafeo：必须确保指向 .test-hub，防止误写 ~/.session-hub
  assert.equal(home, path.resolve(process.env.HUB_HOME || ''))
  assert.notEqual(home, path.join(os.homedir(), '.session-hub'))
})

test('seed：5 条记忆 × 3 类实体（旧行为下展开 15 行，limit=5 只能看到零头）', async () => {
  for (let i = 0; i < 5; i++) {
    await memoryService.saveMemory({
      id: `${T}-m${i}`,
      type: T,
      title: `${T} 记忆${i}`,
      content: 'graph limit regression seed',
      summary: 'seed',
      confidence: 90,
      projects: [{ name: `${T}-proj${i % 2}`, cwd: '/tmp' }],
      techConcepts: [{ name: `${T}-t${i % 3}`, category: 'test' }],
      problems: [{ title: `${T}-prob${i % 2}`, symptom: 's', errorCode: '' }]
    })
  }
  const d = await memoryService.getGraphData({ type: T, limit: 500 })
  assert.equal(countMemories(d), 5)
})

test('核心回归：limit=5 不再被实体展开行稀释，5 条记忆与实体边全量返回', async () => {
  const d = await memoryService.getGraphData({ type: T, limit: 5 })
  assert.equal(countMemories(d), 5)
  const byLabel = (label: string) => d.nodes.filter(n => n.label === label).length
  assert.equal(byLabel('Project'), 2) // proj0 / proj1
  assert.equal(byLabel('TechConcept'), 3) // t0 / t1 / t2
  assert.equal(byLabel('Problem'), 2) // prob0 / prob1
  assert.equal(d.edges.length, 15) // 5 记忆 × (1 APPLIES_TO + 1 RELATES_TO + 1 SOLVES)
})

test('limit 收敛语义：limit=2 恰好返回 2 条记忆', async () => {
  const d = await memoryService.getGraphData({ type: T, limit: 2 })
  assert.equal(countMemories(d), 2)
})

test('project 过滤：只返回挂载该项目的记忆', async () => {
  const d = await memoryService.getGraphData({ type: T, project: `${T}-proj0`, limit: 500 })
  assert.equal(countMemories(d), 3) // m0 / m2 / m4
  assert.ok(d.edges.every(e => e.type !== 'APPLIES_TO' || e.target === `proj_${T}-proj0`))
})

test('type 过滤零命中返回空结果', async () => {
  const d = await memoryService.getGraphData({ type: `${T}-none`, limit: 500 })
  assert.deepEqual(d, { nodes: [], edges: [] })
})

test('SUPERSEDES 边正常出现在 edges', async () => {
  await memoryService.saveMemory({
    id: `${T}-m5`,
    type: T,
    title: `${T} 记忆5（演进版）`,
    content: 'graph limit regression seed v2',
    summary: 'seed v2',
    confidence: 90,
    projects: [{ name: `${T}-proj0`, cwd: '/tmp' }],
    techConcepts: [{ name: `${T}-t0`, category: 'test' }],
    problems: [{ title: `${T}-prob0`, symptom: 's', errorCode: '' }],
    supersededIds: [`${T}-m0`]
  })
  const d = await memoryService.getGraphData({ type: T, limit: 500 })
  assert.equal(countMemories(d), 6)
  const sup = d.edges.find(e => e.type === 'SUPERSEDES')
  assert.ok(sup, '应存在 SUPERSEDES 边')
  assert.equal(sup?.source, `${T}-m5`)
  assert.equal(sup?.target, `${T}-m0`)
})
