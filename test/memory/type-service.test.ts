import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// TASK-024：记忆类型元数据。type_defs 种子 / 归一 / upsert / 删除守卫 / merge 事务。
// 独立 HUB_HOME 子目录（import 前设环境变量，动态 import——见 semantic-dedup.test.ts 说明）。

process.env.HUB_HOME = '.test-hub/type-service'
process.env.HUB_EMBEDDING = 'off'
fs.mkdirSync('.test-hub/type-service', { recursive: true })

const { typeService } = await import('../../server/utils/type-service')
const { memoryService } = await import('../../server/utils/memory-service')

/** 预设清单已随种子固化进 CREATE_SCHEMA_SQL（cache-schema.ts），此处只校验代表性子集 */
const EXPECTED_PRESET_NAMES = ['ADR', 'Gotcha', 'BestPractice', 'Pattern', 'Workflow', 'Milestone', 'Config', 'Security', 'Performance', 'ApiSpec']

const fmt = () => Date.now() + Math.random()

test('种子：预设类型在初始化后可读且 isPreset', () => {
  const types = typeService.listTypes()
  const names = types.map(t => t.name)
  for (const p of EXPECTED_PRESET_NAMES) {
    assert.ok(names.includes(p), `预设类型 ${p} 应已补种`)
  }
  const adr = typeService.getType('ADR')!
  assert.equal(adr.isPreset, true)
  assert.equal(adr.label, '架构决策 (ADR)')
})

test('upsert：名称归一（adr → ADR 命中预设并更新元数据，isPreset 不变）', () => {
  const def = typeService.upsertType({ name: 'adr', label: '决策记录', color: 'sky' })
  assert.equal(def.name, 'ADR')
  assert.equal(def.label, '决策记录')
  assert.equal(def.color, 'sky')
  assert.equal(def.isPreset, true, '预设类型 upsert 只改展示字段，不转为自定义')
})

test('upsert：未知小写名归一为已知预设拼写（research → Research）', () => {
  const def = typeService.upsertType({ name: 'research' })
  assert.equal(def.name, 'Research')
})

test('upsert：全新名称创建自定义类型（isPreset=false）', () => {
  const name = `Custom${fmt()}`
  const def = typeService.upsertType({ name, label: '自定义类型' })
  assert.equal(def.isPreset, false)
  assert.equal(def.label, '自定义类型')
  assert.equal(typeService.countMemoriesOfType(def.name), 0)
  assert.deepEqual(typeService.deleteType(def.name), { ok: true }, '无引用的自定义类型可直接删除')
  assert.equal(typeService.getType(def.name), null)
})

test('删除守卫：预设不可删；有引用的自定义类型拒绝', async () => {
  assert.match(typeService.deleteType('ADR')!.reason!, /预设/)
  const name = `Used${fmt()}`
  typeService.upsertType({ name })
  await memoryService.saveMemory({
    type: name,
    title: `${fmt()} 类型守卫记忆`,
    content: '用于验证有引用的自定义类型不可删除。' + '补充。'.repeat(10)
  })
  const res = typeService.deleteType(name)
  assert.equal(res.ok, false)
  assert.match(res.reason!, /合并/)
})

test('merge：source 存量记忆归并进 target 且 source 类型定义被删', async () => {
  const srcName = `Src${fmt()}`
  const dstName = `Dst${fmt()}`
  typeService.upsertType({ name: srcName })
  typeService.upsertType({ name: dstName })
  for (const i of [1, 2]) {
    await memoryService.saveMemory({
      type: srcName,
      title: `${fmt()} 合并源记忆 ${i}`,
      content: `合并源记忆 ${i} 的正文内容。` + '补充。'.repeat(10)
    })
  }
  const { moved } = typeService.mergeTypes(srcName, dstName)
  assert.equal(moved, 2)
  assert.equal(typeService.getType(srcName), null, 'source 类型定义应被删除')
  assert.equal(typeService.countMemoriesOfType(srcName), 0)
  assert.equal(typeService.countMemoriesOfType(dstName), 2)
})

test('merge 守卫：同名/目标不存在时拒绝且不动数据', () => {
  assert.throws(() => typeService.mergeTypes('ADR', 'ADR'), /不同/)
  assert.throws(() => typeService.mergeTypes('ADR', `Ghost${fmt()}`), /不存在/)
  // 拒绝路径不产生副作用：ADR 类型定义仍在
  assert.ok(typeService.getType('ADR'))
})

test('merge：预设类型可作为归并目标（自定义并入 ADR）', async () => {
  const srcName = `IntoAdr${fmt()}`
  typeService.upsertType({ name: srcName })
  await memoryService.saveMemory({
    type: srcName,
    title: `${fmt()} 并入 ADR 的记忆`,
    content: '验证预设类型可作为归并目标的正文。' + '补充。'.repeat(10)
  })
  const { moved } = typeService.mergeTypes(srcName, 'ADR')
  assert.equal(moved, 1)
  assert.equal(typeService.getType(srcName), null)
})
