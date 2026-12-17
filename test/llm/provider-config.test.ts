import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// saveLLMProviderSettings 的「留空 = 不修改」语义回归（评审发现的路由层 undefined 覆盖 bug 同源修复）。
// HUB_HOME 隔离，不碰真实数据目录。
process.env.HUB_HOME = '.test-hub/llm-provider-save'
fs.mkdirSync('.test-hub/llm-provider-save', { recursive: true })

const { saveLLMProviderSettings, getLLMProviderSettings } = await import('../../server/utils/llm-provider-config')

test('apiKey 为 undefined 的 patch 不得清掉已存 key；空串视为不修改', () => {
  const seeded = saveLLMProviderSettings({ apiKey: 'sk-keepme-1234', model: 'gpt-4o-mini' })
  assert.equal(seeded.apiKey, 'sk-keepme-1234')

  // 路由缺省场景：apiKey 键存在但值为 undefined（optionalString 缺省返回 undefined）
  const undefinedPatch = saveLLMProviderSettings({ apiKey: undefined, model: 'gpt-4o-mini' })
  assert.equal(undefinedPatch.apiKey, 'sk-keepme-1234', 'undefined 值不得覆盖已存 key')

  // 留空串 = 不修改
  const emptyPatch = saveLLMProviderSettings({ apiKey: '', model: 'gpt-4o-mini' })
  assert.equal(emptyPatch.apiKey, 'sk-keepme-1234')

  // 显式新值正常覆盖
  const rotated = saveLLMProviderSettings({ apiKey: 'sk-rotated-5678' })
  assert.equal(rotated.apiKey, 'sk-rotated-5678')

  assert.equal(getLLMProviderSettings().apiKey, 'sk-rotated-5678')
})
