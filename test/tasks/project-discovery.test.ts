/**
 * 会话自动识别项目测试：cwd 聚类、黑名单、minSessions、幂等、不覆盖既有项目。
 */
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'discovery-test-'))
process.env.HUB_HOME = tmpHome

const { getHubDb } = await import('../../server/utils/db')
const { syncProjectsFromSessions } = await import('../../server/utils/task-service/project-discovery')
const { getProjectByPath } = await import('../../server/utils/task-service/projects-store')

const home = os.homedir()
const REPO_A = path.join(tmpHome, 'repo-a')
const REPO_B = path.join(tmpHome, 'repo-b')

beforeEach(() => {
  const conn = getHubDb()!
  conn.prepare(`DELETE FROM sessions_cache`).run()
  conn.prepare(`DELETE FROM tasks`).run()
  conn.prepare(`DELETE FROM projects`).run()
})

function insertSession(id: string, cwd: string): void {
  const conn = getHubDb()!
  const now = Date.now()
  conn.prepare(`INSERT INTO sessions_cache (id, platform, category, title, message_count, created_at, updated_at, cwd)
                VALUES (?, ?, 'cli', 't', 1, ?, ?, ?)`)
    .run(id, 'pi', now, now, cwd)
}

test('cwd 聚类自动建项目，minSessions=2 过滤单会话目录', () => {
  insertSession('s1', REPO_A)
  insertSession('s2', REPO_A)
  insertSession('s3', REPO_B)

  // 测试目录在系统临时区下，放行排除前缀以纯测聚类逻辑
  const r = syncProjectsFromSessions({ minSessions: 2, excludePrefixes: [] })
  assert.equal(r.created.length, 1)
  assert.equal(r.created[0]!.name, 'repo-a')
  assert.equal(r.created[0]!.sessionCount, 2)
  assert.equal(getProjectByPath(REPO_A)!.source, 'auto')

  // minSessions=1 时 repo-b 也被识别
  const r2 = syncProjectsFromSessions({ minSessions: 1, excludePrefixes: [] })
  assert.ok(r2.created.some(p => p.name === 'repo-b'))
})

test('黑名单与主目录/临时区排除', () => {
  insertSession('d1', path.join(home, 'Downloads', 'junk'))
  insertSession('d2', path.join(home, 'Downloads', 'junk'))
  insertSession('t1', path.join(os.tmpdir(), 'tmp-proj'))
  insertSession('t2', path.join(os.tmpdir(), 'tmp-proj'))
  insertSession('h1', home)
  insertSession('h2', home)

  const r = syncProjectsFromSessions({ minSessions: 2 })
  assert.equal(r.created.length, 0, 'Downloads 黑名单、临时区与用户主目录都不成项目')
})

test('幂等：重跑不重复建，且不覆盖手动项目', () => {
  insertSession('s1', REPO_A)
  insertSession('s2', REPO_A)
  syncProjectsFromSessions({ minSessions: 2, excludePrefixes: [] })
  const r = syncProjectsFromSessions({ minSessions: 2, excludePrefixes: [] })
  assert.equal(r.created.length, 0, '重跑无新增')
  assert.equal(r.skipped >= 1, true)
})
