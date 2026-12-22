/**
 * 存量迁移脚本测试：JSON 插件数据 → SQLite，幂等可重跑。
 * 通过子进程执行 scripts/migrate-dsh-tasks-to-sqlite.ts，环境变量隔离。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

const root = path.resolve(import.meta.dirname, '../..')

function runMigration(tmpHome: string, storageDir: string): void {
  execSync(
    `npx tsx scripts/migrate-dsh-tasks-to-sqlite.ts`,
    {
      cwd: root,
      env: { ...process.env, HUB_HOME: tmpHome, DSH_TASKS_STORAGE_DIR: storageDir },
      stdio: 'pipe'
    }
  )
}

function makeFixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tasks-fixture-'))
  const doc = {
    version: 1,
    workspacePath: path.join(dir, 'my-repo'),
    tasks: [
      {
        id: 'TASK-001',
        title: 'imported one',
        status: 'done',
        priority: 'P0',
        tags: ['legacy'],
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-02T00:00:00.000Z',
        conclusions: [
          { id: 'CONC-1', summary: 'legacy work', completedAt: '2026-12-02T00:00:00.000Z' }
        ],
        decisionLog: [{ id: 'DEC-1', title: 'old decision', rationale: 'r', decidedAt: '2026-12-01T00:00:00.000Z' }]
      },
      {
        id: 'TASK-002',
        title: 'imported two',
        status: 'todo',
        priority: 'P1',
        dependsOn: ['TASK-001'],
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z'
      }
    ]
  }
  fs.writeFileSync(path.join(dir, 'my-repo-a1b2c3d4.json'), JSON.stringify(doc))
  return dir
}

test('迁移：任务入库、ID 保留、项目自动创建', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-migrate-'))
  const fixture = makeFixture()
  runMigration(tmpHome, fixture)

  process.env.HUB_HOME = tmpHome
  const Database = require('better-sqlite3')
  const conn = new Database(path.join(tmpHome, 'session-hub.db'))
  const rows = conn.prepare(`SELECT * FROM tasks ORDER BY id`).all() as Array<Record<string, unknown>>
  assert.equal(rows.length, 2)
  assert.equal(rows[0]!.id, 'TASK-001')
  assert.equal(rows[0]!.status, 'done')
  assert.equal(rows[1]!.depends_on, '["TASK-001"]')
  const projects = conn.prepare(`SELECT * FROM projects`).all() as Array<Record<string, unknown>>
  assert.equal(projects.length, 1)
  assert.equal(projects[0]!.name, 'my-repo')
  assert.equal(projects[0]!.root_path, path.join(fixture, 'my-repo'))
  conn.close()
  delete process.env.HUB_HOME
})

test('迁移幂等：重跑不重复导入', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-migrate-'))
  const fixture = makeFixture()
  runMigration(tmpHome, fixture)
  runMigration(tmpHome, fixture)

  process.env.HUB_HOME = tmpHome
  const Database = require('better-sqlite3')
  const conn = new Database(path.join(tmpHome, 'session-hub.db'))
  const count = conn.prepare(`SELECT COUNT(*) AS n FROM tasks`).get() as { n: number }
  assert.equal(count.n, 2, '重跑不产生重复任务')
  conn.close()
  delete process.env.HUB_HOME
})

test('迁移后新任务编号续接存量 ID', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-migrate-'))
  const fixture = makeFixture()
  runMigration(tmpHome, fixture)

  process.env.HUB_HOME = tmpHome
  const { createTask } = (
    await import('../../server/utils/task-service/store')
  ) as typeof import('../../server/utils/task-service/store')
  const ws = path.join(fixture, 'my-repo')
  const t = createTask(ws, { title: 'new after import' })
  assert.equal(t.id, 'TASK-003', '编号从存量最大值续接')
  delete process.env.HUB_HOME
})
