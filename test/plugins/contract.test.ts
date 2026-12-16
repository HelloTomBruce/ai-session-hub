import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sanitizeSession, sanitizeMessage, sanitizeSessions, sanitizeMessages } from '../../server/utils/plugin-validate'
import type { UnifiedSession } from '../../server/utils/types'

/**
 * 插件契约测试（Task 6）。
 *
 * 契约唯一定义在 packages/core/src/index.ts：插件输出必须归一为 UnifiedSession /
 * SessionMessage，禁止把各工具原始格式泄漏到上层。CLI 升级导致格式漂移时，
 * server/utils/plugin-validate.ts 是缓存层前的最后一道防线。
 *
 * 这里对清洗器本身做行为锁定：硬错误剔除、软问题兜底、合法数据透传。
 */

const VALID_SESSION: UnifiedSession = {
  id: 's-1',
  cli: 'pi',
  category: 'cli',
  title: '重构组件',
  cwd: '/tmp/proj',
  createdAt: 1700000000000,
  updatedAt: 1700000001000,
  messageCount: 3,
  model: 'k3',
  rawLocation: '/tmp/sessions/s-1.jsonl',
  extra: { tags: ['refactor'] }
}

test('合法会话字段透传', () => {
  const out = sanitizeSession(VALID_SESSION, 'pi')!
  assert.equal(out.id, VALID_SESSION.id)
  assert.equal(out.cli, VALID_SESSION.cli)
  assert.equal(out.title, VALID_SESSION.title)
  assert.equal(out.cwd, VALID_SESSION.cwd)
  assert.equal(out.createdAt, VALID_SESSION.createdAt)
  assert.equal(out.messageCount, VALID_SESSION.messageCount)
  assert.deepEqual(out.extra, VALID_SESSION.extra)
})

test('硬错误：id 缺失/非字符串/超长 → 剔除', () => {
  assert.equal(sanitizeSession({ ...VALID_SESSION, id: undefined }, 'pi'), null)
  assert.equal(sanitizeSession({ ...VALID_SESSION, id: 123 }, 'pi'), null)
  assert.equal(sanitizeSession({ ...VALID_SESSION, id: 'x'.repeat(600) }, 'pi'), null)
})

test('硬错误：时间戳非数字 → 剔除', () => {
  assert.equal(sanitizeSession({ ...VALID_SESSION, createdAt: 'yesterday' }, 'pi'), null)
  assert.equal(sanitizeSession({ ...VALID_SESSION, updatedAt: null }, 'pi'), null)
})

test('硬错误：非对象输入 → 剔除', () => {
  assert.equal(sanitizeSession(null, 'pi'), null)
  assert.equal(sanitizeSession('a string', 'pi'), null)
  assert.equal(sanitizeSession(42, 'pi'), null)
})

test('软问题：title/cwd 缺失兜底为空串，messageCount 兜底为 0', () => {
  const out = sanitizeSession({ ...VALID_SESSION, title: undefined, cwd: null, messageCount: NaN }, 'pi')!
  assert.equal(out.title, '')
  assert.equal(out.cwd, '')
  assert.equal(out.messageCount, 0)
})

test('软问题：category 非法值兜底为 cli', () => {
  const out = sanitizeSession({ ...VALID_SESSION, category: 'weird' }, 'pi')!
  assert.equal(out.category, 'cli')
})

test('批量清洗：剔除非法条目，保留合法条目', () => {
  const list = sanitizeSessions([VALID_SESSION, { id: 123 }, null, { ...VALID_SESSION, id: 's-2' }], 'pi')
  assert.equal(list.length, 2)
  assert.deepEqual(list.map(s => s.id), ['s-1', 's-2'])
})

test('非数组输入返回空数组', () => {
  assert.deepEqual(sanitizeSessions(undefined, 'pi'), [])
  assert.deepEqual(sanitizeSessions({}, 'pi'), [])
})

test('消息：合法透传 + content 非字符串时 JSON 序列化', () => {
  const msg = sanitizeMessage({ role: 'assistant', content: 'hello' }, 'pi', 's-1')!
  assert.equal(msg.role, 'assistant')
  assert.equal(msg.content, 'hello')

  const structured = sanitizeMessage({ role: 'assistant', content: [{ type: 'text', text: 'hi' }] }, 'pi', 's-1')!
  assert.ok(structured.content.includes('hi'))
})

test('消息：未知 role 兜底为 user，超长 content 截断', () => {
  const unknown = sanitizeMessage({ role: 'narrator', content: 'x' }, 'pi', 's-1')!
  assert.equal(unknown.role, 'user')

  const big = sanitizeMessage({ role: 'user', content: 'a'.repeat(3_000_000) }, 'pi', 's-1')!
  assert.ok(big.content.length <= 2_000_000)
})

test('消息批量清洗：非数组返回空，非对象条目剔除', () => {
  assert.deepEqual(sanitizeMessages(null, 'pi', 's-1'), [])
  const out = sanitizeMessages([{ role: 'user', content: 'a' }, 'junk'], 'pi', 's-1')
  assert.equal(out.length, 1)
  assert.equal(out[0].content, 'a')
})
