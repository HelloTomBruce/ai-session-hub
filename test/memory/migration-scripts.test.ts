import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import Database from 'better-sqlite3'

// 评审修复回归：真实子进程运行迁移/回填脚本 + 本机 stub HTTP 服务。
// 覆盖：金库迁移 dry-run 零写入；APPLY 逐条 PUT（不丢同会话多条）；backfill 正确解析
// /api/search 响应并走 PUT 按 id 回写。全部隔离在 .test-hub 下，不触碰真实数据目录。

process.env.HUB_EMBEDDING = 'off'

interface StubRequest {
  method: string
  url: string
  body: string
}

interface Stub {
  url: string
  requests: StubRequest[]
  close: () => Promise<void>
}

function startStub(options: { memoryItems?: unknown[], groupedSessions?: unknown[] } = {}): Promise<Stub> {
  const requests: StubRequest[] = []
  const memoryItems = options.memoryItems || []
  const groupedSessions = options.groupedSessions || []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      requests.push({ method: req.method || 'GET', url: req.url || '', body })
      res.setHeader('Content-Type', 'application/json')
      if (req.method === 'GET' && url.pathname === '/api/memory') {
        res.end(JSON.stringify({ success: true, total: memoryItems.length, items: memoryItems }))
        return
      }
      if (req.method === 'GET' && url.pathname === '/api/search') {
        res.end(JSON.stringify({ success: true, data: { groupedSessions } }))
        return
      }
      if (req.method === 'PUT' && url.pathname.startsWith('/api/memory/')) {
        const id = decodeURIComponent(url.pathname.slice('/api/memory/'.length))
        res.end(JSON.stringify({ success: true, item: { id }, dedup: 'updated' }))
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ success: false }))
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') {
        reject(new Error('stub server no port'))
        return
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        requests,
        close: () => new Promise<void>(r => server.close(() => r()))
      })
    })
  })
}

function runScript(script: string, env: Record<string, string>): Promise<{ code: number | null, stdout: string, stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', script], {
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
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
    }, 30_000)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}

test('migrate-knowledge-vault：dry-run 零写请求；APPLY 对 5 条遗留 ADR 逐条 PUT（不折叠）', async () => {
  const root = fs.mkdtempSync(path.join(process.cwd(), '.test-hub', 'migration-scripts-kv-'))
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  const db = new Database(path.join(home, 'session-hub.db'))
  db.exec(`CREATE TABLE knowledge_vault (
    id TEXT PRIMARY KEY, session_id TEXT, platform TEXT, type TEXT, title TEXT, context TEXT,
    decision TEXT, consequence TEXT, tags TEXT, score INTEGER, grade TEXT, source_cwd TEXT,
    raw_markdown TEXT, created_at INTEGER, updated_at INTEGER
  )`)
  const insert = db.prepare(`INSERT INTO knowledge_vault
    (id, session_id, platform, type, title, context, decision, consequence, tags, score, grade, source_cwd, raw_markdown, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const rows: Array<[string, string, string, string, string]> = [
    ['kn-1', 'sess-A', 'ADR', '决策甲', '背景甲'],
    ['kn-2', 'sess-A', 'ADR', '决策乙', '背景乙'],
    ['kn-3', 'sess-A', 'ADR', '决策丙', '背景丙'],
    ['kn-4', 'sess-B', 'ADR', '决策丁', '背景丁'],
    ['kn-5', 'sess-B', 'ADR', '决策戊', '背景戊']
  ]
  for (const [id, session, type, title, context] of rows) {
    insert.run(id, session, 'pi', type, title, context, `方案 ${id}`, `后果 ${id}`, '["t"]', 80, 'A', '/tmp', '', 1_700_000_000_000 + id.length, 1_700_000_000_000 + id.length)
  }
  db.close()

  const stub = await startStub()
  try {
    // dry-run：零请求、零写入
    const dry = await runScript('scripts/migrate-knowledge-vault.ts', {
      HUB_HOME: home, SESSION_HUB_URL: stub.url, APPLY: ''
    })
    assert.equal(dry.code, 0, `dry-run 失败: ${dry.stderr}`)
    assert.equal(stub.requests.length, 0, 'dry-run 不应发出任何 HTTP 请求')
    assert.ok(dry.stdout.includes('待迁移 5 条'), dry.stdout)
    assert.ok(dry.stdout.includes('dry-run 未写库'), dry.stdout)

    // APPLY：逐条 PUT（同会话 3 条 + 2 条都必须各自写入，不能被去重折叠）
    stub.requests.length = 0
    const apply = await runScript('scripts/migrate-knowledge-vault.ts', {
      HUB_HOME: home, SESSION_HUB_URL: stub.url, APPLY: '1'
    })
    assert.equal(apply.code, 0, `APPLY 失败: ${apply.stderr}`)
    const puts = stub.requests.filter(r => r.method === 'PUT')
    assert.equal(puts.length, 5, `应发出 5 次 PUT，实际: ${stub.requests.map(r => `${r.method} ${r.url}`).join(', ')}`)
    assert.ok(stub.requests.every(r => r.method !== 'POST'), '迁移不得走 POST 去重端点')
    const vaultIds = puts.map((r) => {
      const body = JSON.parse(r.body) as { sourceMeta?: { extra?: { vaultId?: string } } }
      return body.sourceMeta?.extra?.vaultId
    })
    assert.deepEqual(new Set(vaultIds), new Set(rows.map(r => r[0])), '5 条 vaultId 必须一一对应')
    assert.equal(new Set(puts.map(r => r.url)).size, 5, '每条记忆必须写入不同 id')
  } finally {
    await stub.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('backfill-source-meta：dry-run 正确解析 groupedSessions；PAIRS 模式经 PUT 按 id 回写', async () => {
  const root = fs.mkdtempSync(path.join(process.cwd(), '.test-hub', 'migration-scripts-bf-'))
  const item = {
    id: 'mem-bf-1',
    title: '某记忆标题',
    type: 'Gotcha',
    status: 'confirmed',
    confidence: 80,
    tags: [],
    content: '正文内容',
    sourceMeta: {},
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  }
  const stub = await startStub({
    memoryItems: [item],
    groupedSessions: [
      { session_id: 'sess-candidate-1234', platform: 'pi', title: '候选会话标题', matchedCount: 2 }
    ]
  })
  try {
    const dry = await runScript('scripts/backfill-source-meta.ts', {
      HUB_HOME: root, SESSION_HUB_URL: stub.url, PAIRS: ''
    })
    assert.equal(dry.code, 0, `backfill dry-run 失败: ${dry.stderr}`)
    assert.ok(dry.stdout.includes('无溯源记忆: 1 条'), dry.stdout)
    assert.ok(dry.stdout.includes('sess-candidate'), `未解析 groupedSessions: ${dry.stdout}`)
    assert.ok(dry.stdout.includes('候选会话标题'), dry.stdout)
    assert.ok(dry.stdout.includes('命中 2 次'), dry.stdout)

    const pairsPath = path.join(root, 'pairs.json')
    fs.writeFileSync(pairsPath, JSON.stringify([
      { memoryId: 'mem-bf-1', sessionId: 'sess-candidate-1234', platform: 'pi' }
    ]))
    stub.requests.length = 0
    const applied = await runScript('scripts/backfill-source-meta.ts', {
      HUB_HOME: root, SESSION_HUB_URL: stub.url, PAIRS: pairsPath
    })
    assert.equal(applied.code, 0, `backfill PAIRS 失败: ${applied.stderr}`)
    assert.ok(applied.stdout.includes('回写完成: 1/1'), applied.stdout)
    const puts = stub.requests.filter(r => r.method === 'PUT')
    assert.equal(puts.length, 1)
    assert.equal(puts[0]?.url, '/api/memory/mem-bf-1')
    const body = JSON.parse(puts[0]!.body) as { sourceMeta?: { sessionId?: string, platform?: string } }
    assert.equal(body.sourceMeta?.sessionId, 'sess-candidate-1234')
    assert.equal(body.sourceMeta?.platform, 'pi')
  } finally {
    await stub.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
