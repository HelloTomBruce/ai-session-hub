import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import Database from 'better-sqlite3'

// 回归：CLI 离线召回必须和在线召回一致——draft 与被 SUPERSEDES 的旧记忆都不进召回。
function runHub(args: string[], env: Record<string, string>): Promise<{ code: number | null, stdout: string, stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['bin/hub.mjs', ...args], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('close', code => resolve({ code, stdout, stderr }))
  })
}

test('hub 离线召回过滤 draft 与 SUPERSEDES 旧记忆', async () => {
  const home = fs.mkdtempSync(path.join(process.cwd(), '.test-hub', 'hub-offline-'))
  try {
    const db = new Database(path.join(home, 'session-hub.db'))
    db.exec(`
      CREATE TABLE memories (
        id TEXT PRIMARY KEY, title TEXT, type TEXT, summary TEXT, confidence INTEGER,
        updated_at INTEGER, status TEXT
      );
      CREATE TABLE memory_edges (from_id TEXT, to_id TEXT, type TEXT);
    `)
    const insert = db.prepare('INSERT INTO memories (id, title, type, summary, confidence, updated_at, status) VALUES (?, ?, ?, ?, ?, ?, ?)')
    insert.run('m-ok', '确认记忆标题甲', 'Gotcha', '确认摘要', 88, 3000, 'confirmed')
    insert.run('m-draft', '草稿记忆标题乙', 'Gotcha', '草稿摘要', 60, 2000, 'draft')
    insert.run('m-old', '被演进旧记忆标题丙', 'Gotcha', '旧摘要', 70, 1000, 'confirmed')
    insert.run('m-new', '新版记忆标题丁', 'Gotcha', '新摘要', 90, 4000, 'confirmed')
    db.prepare('INSERT INTO memory_edges (from_id, to_id, type) VALUES (\'m-new\', \'m-old\', \'SUPERSEDES\')').run()
    db.close()

    const r = await runHub(['recall', ''], {
      HUB_HOME: home,
      SESSION_HUB_URL: 'http://127.0.0.1:9'
    })
    assert.equal(r.code, 0, `hub recall 失败: ${r.stderr}`)
    assert.ok(r.stdout.includes('确认记忆标题甲'), `应返回 confirmed 记忆: ${r.stdout}`)
    assert.ok(r.stdout.includes('新版记忆标题丁'), `应返回未被覆盖的新记忆: ${r.stdout}`)
    assert.ok(!r.stdout.includes('草稿记忆标题乙'), `不得返回 draft: ${r.stdout}`)
    assert.ok(!r.stdout.includes('被演进旧记忆标题丙'), `不得返回被 SUPERSEDES 的旧记忆: ${r.stdout}`)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
