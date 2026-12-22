import { test } from 'node:test'
import assert from 'node:assert/strict'

// 超长会话诊断回归：buildEvaluationPrompt 无截断时数千消息会把 prompt 撑到数 MB，
// 被网关以 Prompt exceeds max length 400 拒绝（AI 诊断静默回落规则引擎的根因）。
import { buildEvaluationPrompt, EVALUATION_PROMPT_BUDGET_CHARS, EVALUATION_PROMPT_HEAD_CHARS } from '../../packages/analyzer/src/diagnose/rubric'
import type { SessionMessage, UnifiedSession } from '../../packages/core/src'

function fakeSession(): UnifiedSession {
  return {
    id: 'sess-test',
    cli: 'zcode',
    category: 'app',
    title: '超长会话诊断截断测试',
    cwd: '/tmp/proj',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    rawLocation: ''
  }
}

function bigMessages(count: number, contentSize: number): SessionMessage[] {
  const msgs: SessionMessage[] = []
  for (let i = 0; i < count; i++) {
    msgs.push({ id: `u${i}`, role: 'user', content: `第 ${i} 轮用户输入：${'需求描述'.repeat(contentSize / 4)}` })
    msgs.push({
      id: `a${i}`,
      role: 'assistant',
      content: `第 ${i} 轮回复：${'分析推导'.repeat(contentSize / 4)}`,
      thought: `第 ${i} 轮思考：${'推理链'.repeat(contentSize / 4)}`,
      toolCalls: [{ id: `t${i}`, type: 'tool', name: 'bash', arguments: `{"cmd":"echo ${i}"}` }]
    })
  }
  return msgs as SessionMessage[]
}

test('短会话：prompt 不受截断影响，结构完整', () => {
  const prompt = buildEvaluationPrompt(fakeSession(), bigMessages(3, 200))
  assert.ok(prompt.length < EVALUATION_PROMPT_BUDGET_CHARS, '短会话不应触达预算')
  assert.ok(prompt.includes('[Turn 1] USER INPUT'))
  assert.ok(!prompt.includes('已截断'))
})

test('超长会话：prompt 被压缩到预算内，保留头尾并显式标注截断', () => {
  // 约 1929 消息 × 1KB ≈ 7MB 的真实场景规模
  const msgs = bigMessages(900, 2000)
  const prompt = buildEvaluationPrompt(fakeSession(), msgs)
  assert.ok(prompt.length <= EVALUATION_PROMPT_BUDGET_CHARS + 1000, `prompt 应压缩到预算内，实际 ${prompt.length}`)
  assert.ok(prompt.includes('已截断'), '必须显式标注中段截断')
  assert.ok(prompt.includes('[Turn 1] USER INPUT'), '保留任务起点（头部）')
  assert.ok(prompt.includes('第 899 轮'), '保留近期上下文（尾部最新轮次）')
  assert.ok(prompt.length > EVALUATION_PROMPT_HEAD_CHARS, '不是空截断')
})

test('截断边界：从行边界切开，不劈断行', () => {
  const msgs = bigMessages(50, 2000)
  const prompt = buildEvaluationPrompt(fakeSession(), msgs)
  if (prompt.includes('已截断')) {
    const tailSection = prompt.slice(prompt.indexOf('已截断'))
    // 截断标记后的 tail 以完整行开始（\n 开头）
    assert.ok(tailSection.includes('\n\n'), 'tail 应以行边界衔接')
  }
})
