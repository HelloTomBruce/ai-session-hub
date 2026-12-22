import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PiPlugin } from '../../packages/plugin-pi/src/index'

// 回归：pi CLI 新布局 <项目>/<时间戳_会话id>/<子会话id>/run-0/session.jsonl，
// 旧布局 <项目>/<id>.jsonl；subagent-artifacts 下的 *_transcript.jsonl 不是会话，必须排除。
// 另外所有新会话文件都叫 session.jsonl，缺失 session 记录时回退 id 不能用 basename（会碰撞）。
function writeJsonl(filePath: string, lines: unknown[]): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${lines.map(l => JSON.stringify(l)).join('\n')}\n`)
}

test('PiPlugin：递归识别 session.jsonl + 旧平铺布局，排除 subagent transcript，回退 id 唯一', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-test-'))
  try {
    writeJsonl(path.join(dir, '--projA--', '2026-09-20T06-15-52-494Z_sessA', 'child1', 'run-0', 'session.jsonl'), [
      { type: 'session', id: 'sess-nested', cwd: '/tmp/projA', title: 'Nested Title' },
      { type: 'message', message: { role: 'user', content: 'hello' } }
    ])
    writeJsonl(path.join(dir, '--projA--', 'legacy-1.jsonl'), [
      { type: 'session', id: 'legacy-1', cwd: '/tmp/projA', title: 'Legacy Title' }
    ])
    // 新布局下的会话但缺失 session 头：回退 id 必须来自相对路径，而不是 'session'
    writeJsonl(path.join(dir, '--projB--', 'ts_sessB', 'child2', 'run-0', 'session.jsonl'), [
      { type: 'message', message: { role: 'user', content: 'no header' } }
    ])
    // 非会话文件（subagent 产物）：即使带 session 记录也不能出现在会话列表
    writeJsonl(path.join(dir, '--projA--', 'subagent-artifacts', 'abc_reviewer_transcript.jsonl'), [
      { type: 'session', id: 'transcript-should-be-excluded', cwd: '/tmp/projA' }
    ])

    const plugin = new PiPlugin(dir)
    assert.equal(plugin.isAvailable(), true)
    const sessions = plugin.getSessions()
    const ids = sessions.map(s => s.id)

    assert.equal(sessions.length, 3, `应只识别 3 个真实会话，实际: ${ids.join(', ')}`)
    assert.ok(ids.includes('sess-nested'))
    assert.ok(ids.includes('legacy-1'))
    assert.ok(!ids.includes('transcript-should-be-excluded'), 'subagent transcript 不得入列')
    assert.ok(!ids.includes('session'), '回退 id 不得是 basename')
    assert.equal(new Set(ids).size, ids.length, '会话 id 必须唯一')

    const nested = sessions.find(s => s.id === 'sess-nested')
    assert.equal(nested?.title, 'Nested Title')
    assert.equal(nested?.cwd, '/tmp/projA')
    assert.equal(nested?.messageCount, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('PiPlugin：getMessages 将原生 toolResult 角色归一化为统一 tool 角色', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-test-'))
  try {
    writeJsonl(path.join(dir, '--projC--', 'ts_sessC', 'run-0', 'session.jsonl'), [
      { type: 'session', id: 'sess-tool', cwd: '/tmp/projC', title: 'Tool Result' },
      { type: 'message', message: { role: 'user', content: '跑一下测试' } },
      { type: 'message', message: { role: 'assistant', content: '好的，开始执行' } },
      { type: 'message', message: { role: 'toolResult', content: '3 tests passed' } }
    ])

    const plugin = new PiPlugin(dir)
    const session = plugin.getSessions().find(s => s.id === 'sess-tool')
    assert.ok(session, '应识别出会话')

    const messages = plugin.getMessages('sess-tool', session)
    assert.deepEqual(messages.map(m => m.role), ['user', 'assistant', 'tool'])
    assert.equal(messages[2].content, '3 tests passed', '工具结果内容应保留')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('PiPlugin：未收录的 pi 原生角色透传原值（不静默映射，交 plugin-validate 兜底）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-test-'))
  try {
    writeJsonl(path.join(dir, '--projD--', 'ts_sessD', 'run-0', 'session.jsonl'), [
      { type: 'session', id: 'sess-unknown', cwd: '/tmp/projD', title: 'Unknown Role' },
      { type: 'message', message: { role: 'hypotheticalNewRole', content: 'pi 未来新增的角色' } }
    ])

    const plugin = new PiPlugin(dir)
    const session = plugin.getSessions().find(s => s.id === 'sess-unknown')
    assert.ok(session, '应识别出会话')

    const messages = plugin.getMessages('sess-unknown', session)
    assert.equal(messages.length, 1)
    // 透传原角色字符串：plugin-validate 层会降级 user 并打警告日志，保持可观测
    assert.equal(messages[0].role, 'hypotheticalNewRole')
    assert.equal(messages[0].content, 'pi 未来新增的角色')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
