import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canonicalMemoryType, CANONICAL_MEMORY_TYPES } from '../../server/utils/harvest-dedup'

// TASK-004：type 参与去重键（类型+标题）与图谱着色，大小写变体会导致
// 去重漏判（milestone/Milestone 视为两种类型）与图例分裂，写入时统一归一。

test('已知类型的大小写变体归一到规范拼写', () => {
  assert.equal(canonicalMemoryType('milestone'), 'Milestone')
  assert.equal(canonicalMemoryType('MILESTONE'), 'Milestone')
  assert.equal(canonicalMemoryType(' gotcha '), 'Gotcha')
  assert.equal(canonicalMemoryType('adr'), 'ADR')
  assert.equal(canonicalMemoryType('bestpractice'), 'BestPractice')
})

test('规范拼写原样返回（幂等）', () => {
  for (const t of CANONICAL_MEMORY_TYPES) {
    assert.equal(canonicalMemoryType(t), t)
  }
})

test('自定义类型保留原值（trim 处理）', () => {
  assert.equal(canonicalMemoryType('自定义分类'), '自定义分类')
  assert.equal(canonicalMemoryType('  research  '), 'Research')
  assert.equal(canonicalMemoryType('MyCustomType'), 'MyCustomType')
})
