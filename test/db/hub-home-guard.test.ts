import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hubHome, hubFile } from '../../server/utils/db'

// TASK-003 防呆：node:test 进程内未设置 HUB_HOME 时，hubHome/hubFile 必须快速失败，
// 而不是静默解析到真实 ~/.session-hub（历史上曾把测试残留写进生产 Grafeo 库）。

test('防呆前提：本文件确实运行在 node:test 环境', () => {
  assert.ok(process.env.NODE_TEST_CONTEXT, 'NODE_TEST_CONTEXT 应由 node:test 注入')
})

test('node:test 下未设置 HUB_HOME 时 hubHome 快速失败', () => {
  const prev = process.env.HUB_HOME
  delete process.env.HUB_HOME
  try {
    assert.throws(() => hubHome(), /node:test 测试环境但未设置 HUB_HOME/)
    assert.throws(() => hubFile('memory.grafeo'), /HUB_HOME/)
  } finally {
    if (prev === undefined) delete process.env.HUB_HOME
    else process.env.HUB_HOME = prev
  }
})

test('设置 HUB_HOME 后正常解析到隔离目录', () => {
  const prev = process.env.HUB_HOME
  process.env.HUB_HOME = '.test-hub'
  try {
    assert.equal(hubHome(), process.cwd() + '/.test-hub')
    assert.match(hubFile('memory.grafeo'), /\.test-hub[/\\]memory\.grafeo$/)
  } finally {
    if (prev === undefined) delete process.env.HUB_HOME
    else process.env.HUB_HOME = prev
  }
})
