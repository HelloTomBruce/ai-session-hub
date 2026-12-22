import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'

// 评审修复回归：真实子进程运行回填脚本 + 本机 stub HTTP 服务。
// 覆盖：backfill 正确解析 /api/search 响应并走 PUT 按 id 回写。（金库迁移脚本已随
// knowledge_vault 表在 schema v14 退役而删除，真实数据已完成迁移）全部隔离在
// .test-hub 下，不触碰真实数据目录。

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
