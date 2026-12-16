import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// TASK-009 评测基准（golden set）：多信号召回的防回归验收。
// 用确定性哈希向量化（bag-of-words → 64 维）替代真实 embedding provider——
// 余弦相似度与词面重叠正相关，足以验证排序融合逻辑，测试不依赖外部服务。
//
// node:test 按文件并行：本文件用独立 HUB_HOME 子目录 + import 前设环境变量，并固定 embedding/权重环境。

process.env.HUB_HOME = '.test-hub/recall-ranking'
process.env.HUB_EMBEDDING = 'off'
delete process.env.HUB_RECALL_WEIGHTS
fs.mkdirSync('.test-hub/recall-ranking', { recursive: true })

const { memoryService } = await import('../../server/utils/memory-service')
const { upsertMemoryVector } = await import('../../server/utils/memory-embedding')
const { tokenizeRecallQuery, lexicalScore, parseRecallWeights } = await import('../../server/utils/recall-ranking')

/** 确定性哈希向量化：token → 64 维桶计数（bag-of-words） */
function hashVec(text: string, dim = 64): number[] {
  const vec = new Array<number>(dim).fill(0)
  for (const token of tokenizeRecallQuery(text)) {
    let h = 0
    for (const ch of token) h = (h * 31 + ch.charCodeAt(0)) >>> 0
    vec[h % dim] += 1
  }
  return vec
}

interface Seed {
  key: string
  title: string
  summary: string
  content: string
  queries: string[]
}

// 语料按 2026-12-16 审计确认的高质量记忆构造（真实内容改编），噪声为速览类目录转述
const SEEDS: Seed[] = [
  {
    key: 'grafeo-lock',
    title: 'Grafeo 独占锁排查指南：挂起进程僵持与 dev 重启恢复',
    summary: 'GRAFEO-X001 database file is locked：lsof 定位持有者，挂起态先 CONT 再 TERM，dev 不自愈需重启',
    content: '## 现象\nGRAFEO-X001 database file is locked by another process，dev server 记忆图谱接口 500。\n## 解法\nlsof 定位持有者；SIGSTOP 挂起进程收不到 SIGTERM，先 kill -CONT 唤醒再 TERM；dev 曾在锁占用期尝试打开则直接重启。\n## 边界\n锁不落盘，SIGKILL 后立即可重新打开。',
    queries: ['grafeo 数据库锁了打不开怎么办', 'GRAFEO-X001 被哪个进程锁住了']
  },
  {
    key: 'zentao-params',
    title: 'zentao CLI 各模块范围参数差异：--product 与 --productID',
    summary: 'bug/story/testcase 用 --product，execution/build 用 --project，task 用 --executionID，传错报 2003',
    content: '## 规则\nzentao CLI 列表范围参数逐模块不同，传错报 2003 缺少必要参数。\n## 对照\nbug 用 --product；execution 用 --project；task 用 --executionID。',
    queries: ['禅道 2003 缺少参数报错', 'zentao 命令行怎么传产品 id']
  },
  {
    key: 'dashboard-null',
    title: '大屏统计接口全 null 字段的前端防御与 loading 恢复',
    summary: '统计接口无数据日返回 200 全 null，toFixed 抛 TypeError，spinning 需在 finally 复位',
    content: '## 现象\n接口 200 但 data 字段全 null，模板 toFixed 白屏，v-if 数值比较静默失效。\n## 方案\n数据层空值兜底 + finally 复位 spinning。',
    queries: ['大屏接口返回 null 白屏了', 'toFixed 报 TypeError 怎么处理']
  },
  {
    key: 'npm-pack',
    title: 'npm 发布包装配：外部化依赖清单与平台二进制解析',
    summary: 'Nitro 构建产物 package.json 是权威外部化清单；平台二进制由 optionalDependencies 用户端解析',
    content: '## 流程\npnpm build → 装配 dist-npm → 剔除 node_modules → npm publish。\n## 注意\n平台原生包不随包分发，安装时按 optionalDependencies 自动适配。',
    queries: ['怎么发布 npm 包', '发包时平台二进制怎么处理']
  },
  {
    key: 'mcp-service',
    title: 'session-hub 内置 MCP streamable 服务接入与令牌',
    summary: '/api/mcp/streamable 端点，Authorization Bearer 携带 HUB_TOKEN',
    content: '## 接入\nMCP 客户端 url 指向 /api/mcp/streamable，headers 带 Bearer token；浏览器用 ?token 换票。',
    queries: ['agent 怎么连接 mcp 服务地址']
  },
  // 噪声对照组：目录转述类速览（历史上曾污染召回）
  { key: 'noise-fastech', title: 'fastech-energy-web-main 项目速览：能源大脑微前端主应用', summary: '技术栈 Vue 3 + @hl/micro-app + ant-design-vue + pinia', content: '## 技术栈\nVue3、vite、antd、pinia、echarts。目录结构 src/views 等页面组件。', queries: [] },
  { key: 'noise-hl', title: 'hl-components 项目速览：海络共享 Vue3 组件库 monorepo', summary: 'pnpm workspace，changesets 发版，VitePress 文档站', content: '## 技术栈\nVue3 组件库，vite 双产物构建。', queries: [] }
]

const idByKey = new Map<string, string>()

test('seed：写入语料并注入哈希向量', async () => {
  for (const s of SEEDS) {
    const r = await memoryService.saveMemory({
      type: 'Gotcha',
      title: s.title,
      summary: s.summary,
      content: s.content
    })
    idByKey.set(s.key, r.id)
    // 直接写向量表（确定性哈希向量，绕过 provider 配置——provider=off 时 embedText 返回 null）
    upsertMemoryVector(r.id, 'hash-test', hashVec(`${s.title}\n${s.summary}\n${s.content}`))
  }
  assert.equal(idByKey.size, SEEDS.length)
})

const GOLDEN: Array<{ query: string, expectKey: string }> = []
for (const s of SEEDS) {
  for (const q of s.queries) GOLDEN.push({ query: q, expectKey: s.key })
}

test('评测基准：每条 golden 查询的期望记忆进入 top-3（recall@3 = 1.0）', async () => {
  let hits = 0
  const misses: string[] = []
  for (const g of GOLDEN) {
    const top = await memoryService.recallMemories({
      query: g.query,
      queryVector: hashVec(g.query),
      limit: 5
    })
    const top3 = top.slice(0, 3).map(i => i.id)
    const expected = idByKey.get(g.expectKey)!
    if (top3.includes(expected)) hits++
    else misses.push(`${g.query} → top3=${top3.join(',')} 缺 ${expected}`)
  }
  assert.equal(GOLDEN.length, 9)
  assert.equal(hits, GOLDEN.length, `未命中用例:\n${misses.join('\n')}`)
})

test('噪声对照：锁查询的 top1 不应是项目速览', async () => {
  const top = await memoryService.recallMemories({
    query: 'grafeo 数据库锁了打不开怎么办',
    queryVector: hashVec('grafeo 数据库锁了打不开怎么办'),
    limit: 5
  })
  const noiseIds = SEEDS.filter(s => s.key.startsWith('noise-')).map(s => idByKey.get(s.key)!)
  assert.notEqual(top[0]?.id, noiseIds[0])
  assert.notEqual(top[0]?.id, noiseIds[1])
})

test('词面覆盖分：查询导向覆盖率 + 标题命中加成', () => {
  const q = new Set(tokenizeRecallQuery('grafeo 锁'))
  const full = lexicalScore(q, { title: 'Grafeo 独占锁排查', summary: '', content: '' })
  const none = lexicalScore(q, { title: '完全无关的文档', summary: '别的主题', content: '没有任何重叠词汇的正文内容' })
  assert.ok(full > none, `相关候选词面分应更高: ${full} vs ${none}`)
  assert.ok(full >= 0.75, `title 命中加成应生效: ${full}`)
  assert.equal(none, 0)
})

test('HUB_RECALL_WEIGHTS 解析：非法 JSON 回退默认，部分键合并', () => {
  const fallback = parseRecallWeights('not-json')
  assert.equal(fallback.cosine, 0.45)
  const merged = parseRecallWeights('{"cosine":0.6,"bogus":1}')
  assert.equal(merged.cosine, 0.6)
  assert.equal(merged.lexical, 0.25)
})
