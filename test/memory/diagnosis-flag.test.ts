import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isDiagnosisEnabled } from '../../server/utils/diagnosis-flag'

test('HUB_DIAGNOSIS：默认关闭，仅 on/1/true 视为开启', () => {
  assert.equal(isDiagnosisEnabled({}), false)
  assert.equal(isDiagnosisEnabled({ HUB_DIAGNOSIS: '' }), false)
  assert.equal(isDiagnosisEnabled({ HUB_DIAGNOSIS: 'off' }), false)
  assert.equal(isDiagnosisEnabled({ HUB_DIAGNOSIS: '0' }), false)
  assert.equal(isDiagnosisEnabled({ HUB_DIAGNOSIS: 'on' }), true)
  assert.equal(isDiagnosisEnabled({ HUB_DIAGNOSIS: ' ON ' }), true)
  assert.equal(isDiagnosisEnabled({ HUB_DIAGNOSIS: '1' }), true)
  assert.equal(isDiagnosisEnabled({ HUB_DIAGNOSIS: 'true' }), true)
})
