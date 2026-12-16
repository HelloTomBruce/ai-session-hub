import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deriveConfidence } from '../../server/utils/harvest-dedup'

// TASK-005：置信度推导规则。审计基线：177/196 条 ≥90 与质量脱节。
// 规则：空壳封顶 60；90+ 必须硬证据（snippet 或会话溯源）；显式分同样吃顶棚。

const RICH = Array.from({ length: 24 }, (_, i) => `第 ${i} 行的有效内容，描述实现细节与排障步骤，超过八个字符。`).join('\n')

test('空壳条目（<100 字符、零实体）无论显式分多高都封顶 60', () => {
  const r = deriveConfidence({
    content: '一句话记忆',
    entityCount: 0,
    snippetCount: 0,
    hasSessionProvenance: false,
    explicitConfidence: 95
  })
  assert.equal(r, 60)
})

test('空壳条目无显式分 → 推导分 ≤60', () => {
  const r = deriveConfidence({ content: 'x'.repeat(50), entityCount: 0, snippetCount: 0, hasSessionProvenance: false })
  assert.ok(r <= 60)
})

test('高分段必须有硬证据：无 snippet/溯源时顶棚 88', () => {
  const r = deriveConfidence({
    content: RICH,
    entityCount: 3,
    snippetCount: 0,
    hasSessionProvenance: false,
    explicitConfidence: 95
  })
  assert.equal(r, 88)
})

test('硬证据（snippet 或会话溯源）可达 90+', () => {
  const withSnippet = deriveConfidence({ content: RICH, entityCount: 2, snippetCount: 1, hasSessionProvenance: false })
  const withProvenance = deriveConfidence({ content: RICH, entityCount: 2, snippetCount: 0, hasSessionProvenance: true })
  assert.ok(withSnippet >= 90, `snippet 硬证据应 ≥90，实际 ${withSnippet}`)
  assert.ok(withProvenance >= 90, `溯源硬证据应 ≥90，实际 ${withProvenance}`)
})

test('手工无溯源薄内容降分：不再默认 90', () => {
  const r = deriveConfidence({
    content: '简短的手工记录，两三行内容。',
    entityCount: 1,
    snippetCount: 0,
    hasSessionProvenance: false
  })
  assert.ok(r < 80, `无溯源薄内容应 <80，实际 ${r}`)
})

test('证据降分不被顶棚抬高：显式 45 保持 45', () => {
  const r = deriveConfidence({
    content: '证据校验失败的记忆内容，比较长的一段描述文字超过一百字符阈值即可。',
    entityCount: 2,
    snippetCount: 1,
    hasSessionProvenance: true,
    explicitConfidence: 45
  })
  assert.equal(r, 45)
})

test('幂等性：相同输入推导结果稳定（重评脚本可重复执行）', () => {
  const a = deriveConfidence({ content: RICH, entityCount: 2, snippetCount: 1, hasSessionProvenance: true })
  const b = deriveConfidence({ content: RICH, entityCount: 2, snippetCount: 1, hasSessionProvenance: true })
  assert.equal(a, b)
})

test('结果钳位在 40..95 区间', () => {
  const low = deriveConfidence({ content: '', entityCount: 0, snippetCount: 0, hasSessionProvenance: false, explicitConfidence: 10 })
  const high = deriveConfidence({ content: RICH, entityCount: 99, snippetCount: 99, hasSessionProvenance: true })
  assert.ok(low >= 40 && low <= 60)
  assert.ok(high <= 95)
})
