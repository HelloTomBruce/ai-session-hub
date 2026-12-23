import { logger } from './logger'
/**
 * 唯一的 SQLite 连接入口（provider）。
 *
 * 约定：`server/utils` 下不要再出现 `new Database(...)` 直连 `~/.session-hub` 的代码，
 * 一律通过本模块拿连接。原因有三：
 *  1. 数据目录此前被 cache-service / tag-service / recall-stats 各自拼了一遍
 *     `path.join(os.homedir(), '.session-hub')`，测试无法隔离（会写用户真实库）；
 *  2. Schema 与迁移只应由一处拥有，否则「某张表这个进程没建」的故障排查成本极高；
 *  3. 连接级 pragma（WAL / busy_timeout / foreign_keys）集中设置，避免各模块不一致。
 *
 * 测试隔离：设置 `HUB_HOME` 环境变量即可把整个数据目录指向临时目录。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { SCHEMA_VERSION, CREATE_SCHEMA_SQL } from './cache-schema'

/** 数据目录：HUB_HOME 优先，否则 ~/.session-hub */
export function hubHome(): string {
  const override = process.env.HUB_HOME?.trim()
  if (!override && process.env.NODE_TEST_CONTEXT) {
    // 测试隔离防呆：node:test 进程内不设 HUB_HOME 就触达数据目录，会直写用户真实
    // ~/.session-hub（历史上曾把测试残留节点写进生产 Grafeo 库）。让问题在第一次
    // 路径解析时就快速失败，而不是静默污染生产数据。
    throw new Error(
      '[hubHome] 检测到 node:test 测试环境但未设置 HUB_HOME：测试将直写用户真实数据目录。'
      + '请在测试命令中显式设置 HUB_HOME（如 HUB_HOME=.test-hub，参见 package.json test 脚本）。'
    )
  }
  return override ? path.resolve(override) : path.join(os.homedir(), '.session-hub')
}

/** 数据目录下的指定文件绝对路径 */
export function hubFile(fileName: string): string {
  return path.join(hubHome(), fileName)
}

const connections = new Map<string, Database.Database>()

/**
 * 打开（并缓存）数据目录下的一个 SQLite 连接。
 * 同一个 fileName 在进程内只打开一次；初始化回调在首次创建时执行。
 * 打开失败返回 null（调用方已有既成的降级路径），不抛异常中断请求。
 */
export function openHubDb(
  fileName: string,
  onInit?: (db: Database.Database) => void
): Database.Database | null {
  const cached = connections.get(fileName)
  if (cached) return cached

  try {
    const dir = hubHome()
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })

    const fullPath = path.join(dir, fileName)
    const db = new Database(fullPath)

    // WAL：并发读 + 单写；busy_timeout 让并发写等待而不是立刻抛 SQLITE_BUSY
    db.pragma('journal_mode = WAL')
    db.pragma('busy_timeout = 10000')
    db.pragma('foreign_keys = ON')

    onInit?.(db)

    connections.set(fileName, db)
    return db
  } catch (err) {
    logger.error(`[DB] Failed to open ${fileName}:`, err)
    return null
  }
}

/**
 * 主库连接（会话缓存 / 标签 / 诊断索引 / 知识库）。
 * 首次调用时完成建表与版本迁移。
 */
export function getHubDb(): Database.Database | null {
  return openHubDb('session-hub.db', (db) => {
    const existed = hasSchema(db)
    if (!existed) {
      db.exec(CREATE_SCHEMA_SQL)
      setMeta(db, 'schema_version', String(SCHEMA_VERSION))
      logger.info(`[DB] Database initialized with schema v${SCHEMA_VERSION}`)
      return
    }
    migrate(db)
  })
}

/** 是否已经建过表（meta 表存在即视为已初始化） */
function hasSchema(db: Database.Database): boolean {
  const row = db.prepare(
    'SELECT name FROM sqlite_master WHERE type = \'table\' AND name = \'meta\''
  ).get() as { name: string } | undefined
  return Boolean(row)
}

function setMeta(db: Database.Database, key: string, value: string): void {
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, value)
}

/**
 * 版本迁移。
 * 每个版本只做「从上一版到当前版」所需的最小幂等改动，最后统一跑 CREATE_SCHEMA_SQL
 * （全部语句都是 IF NOT EXISTS），保证新增表在旧库上也会被补建。
 */
function migrate(db: Database.Database): void {
  const row = db.prepare('SELECT value FROM meta WHERE key = \'schema_version\'').get() as { value: string } | undefined
  const currentVersion = row ? parseInt(row.value, 10) : 0
  if (!Number.isFinite(currentVersion)) return
  if (currentVersion >= SCHEMA_VERSION) return

  if (currentVersion < 3) {
    try {
      db.exec('DROP TABLE IF EXISTS fts_messages;')
      db.prepare('UPDATE sessions_cache SET data_hash = NULL;').run()
    } catch {
      // 旧库可能本就没有这张表，忽略
    }
  }

  if (currentVersion < 4) migrateSessionEvaluationsV4(db)
  if (currentVersion < 8) dropPrescriptionsV8(db)
  if (currentVersion < 11) migrateV11(db)
  if (currentVersion < 12) migrateV12(db)
  if (currentVersion < 13) migrateV13(db)
  if (currentVersion < 14) migrateV14(db)
  if (currentVersion < 15) migrateV15(db)
  if (currentVersion < 16) migrateV16(db)
  if (currentVersion < 17) migrateV17(db)
  if (currentVersion < 18) migrateV18(db)
  if (currentVersion < 19) migrateV19(db)

  db.exec(CREATE_SCHEMA_SQL)
  setMeta(db, 'schema_version', String(SCHEMA_VERSION))
  logger.info(`[DB] Database migrated from v${currentVersion} to v${SCHEMA_VERSION}`)
}

/** v4：session_evaluations 增加 Rubric v2 字段（旧库 ALTER，幂等） */
function migrateSessionEvaluationsV4(db: Database.Database): void {
  const columns = db.prepare('PRAGMA table_info(session_evaluations)').all() as Array<{ name: string }>
  const existing = new Set(columns.map(c => c.name))
  // 预组合的静态 DDL（列名与定义均为编译期常量，避免运行时拼接 SQL）
  const additions: Array<[string, string]> = [
    ['strategy_json', 'ALTER TABLE session_evaluations ADD COLUMN strategy_json TEXT DEFAULT \'[]\''],
    ['flags_json', 'ALTER TABLE session_evaluations ADD COLUMN flags_json TEXT DEFAULT \'{}\''],
    ['evaluator_version', 'ALTER TABLE session_evaluations ADD COLUMN evaluator_version INTEGER DEFAULT 2'],
    ['harvest_status', 'ALTER TABLE session_evaluations ADD COLUMN harvest_status TEXT DEFAULT \'\''],
    ['memory_node_id', 'ALTER TABLE session_evaluations ADD COLUMN memory_node_id TEXT DEFAULT \'\''],
    ['evidence_hash', 'ALTER TABLE session_evaluations ADD COLUMN evidence_hash TEXT DEFAULT \'\'']
  ]
  for (const [name, ddl] of additions) {
    if (existing.has(name)) continue
    try {
      db.exec(ddl)
    } catch (err) {
      logger.error(`[DB] Failed to add column ${name}:`, err)
    }
  }
}

/** v8：移除已下线的 prescriptions 台账表（处方能力已整体移除） */
function dropPrescriptionsV8(db: Database.Database): void {
  try {
    db.exec('DROP TABLE IF EXISTS prescriptions')
  } catch (err) {
    logger.error('[DB] Failed to drop prescriptions table:', err)
  }
}

/**
 * v15：记忆类型元数据表（TASK-024）。type_defs 建表与预设种子都在
 * CREATE_SCHEMA_SQL 内（INSERT OR IGNORE 幂等，init 与 migrate 两条路径都覆盖），
 * 此处仅确保版本戳推进。
 */
function migrateV15(db: Database.Database): void {
  void db
}

/**
 * v14：退役遗留知识金库表（TASK-010 统一后的收尾）。知识金库已只是记忆图谱
 * 的金库四类型视图，本地残留的 knowledge_vault 表及索引在此幂等 DROP
 * （真实数据已由一次性迁移脚本入库后移除该脚本）。
 */
/**
 * v16：工作区任务与项目（RFC-002）。
 * 新表 projects / tasks 均为 CREATE TABLE IF NOT EXISTS，由 CREATE_SCHEMA_SQL 统一建表，
 * 此处仅确保版本戳推进（幂等）。
 */
/**
 * v17：projects 表加 source 列（auto=会话识别 / manual=显式创建）。
 * 老库 ALTER TABLE ADD COLUMN 幂等（先查 pragma table_info）。
 */
/**
 * v18：工作流表（RFC-003 W1）。CREATE_SCHEMA_SQL 统一建表，此处仅推进版本戳。
 */
/**
 * v19：工作流 Run 两表（RFC-003 W2）。CREATE_SCHEMA_SQL 统一建表。
 */
function migrateV19(db: Database.Database): void {
  // 通道 B（执行器/Run）已裁撤（RFC-003 范围收敛为任务规划）：
  // 清理曾运行过 v19 过渡版的库中的两张表，防止死表残留
  db.exec(`DROP TABLE IF EXISTS workflow_stage_runs`)
  db.exec(`DROP TABLE IF EXISTS workflow_runs`)
  logger.info('[DB] v19: executor run tables dropped (channel B removed)')
}

function migrateV18(_db: Database.Database): void {
  logger.info('[DB] v18: workflows table ensured via CREATE_SCHEMA_SQL')
}

function migrateV17(db: Database.Database): void {
  const cols = (db.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name: string }>).map(c => c.name)
  if (!cols.includes('source')) {
    db.exec(`ALTER TABLE projects ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'`)
    logger.info('[DB] v16→v17: projects.source column added')
  }
}

function migrateV16(_db: Database.Database): void {
  logger.info('[DB] v16: workspace tasks & projects tables ensured via CREATE_SCHEMA_SQL')
}

function migrateV14(db: Database.Database): void {
  try {
    db.exec(`
      DROP INDEX IF EXISTS idx_knowledge_type;
      DROP INDEX IF EXISTS idx_knowledge_session;
      DROP INDEX IF EXISTS idx_knowledge_updated;
      DROP TABLE IF EXISTS knowledge_vault;
    `)
  } catch (err) {
    logger.error('[DB] Failed to migrate v14 (drop knowledge_vault):', err)
  }
}

/**
 * v13：记忆主存储迁移到 SQLite（RFC-001 采纳）。memories/memory_edges 由
 * CREATE_SCHEMA_SQL 统一建表（IF NOT EXISTS），此处仅确保版本戳推进。
 */
function migrateV13(db: Database.Database): void {
  void db
}

/**
 * v12：记忆向量索引表（TASK-009 召回重构）。幂等（CREATE IF NOT EXISTS）。
 */
function migrateV12(db: Database.Database): void {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_embeddings (
        id TEXT PRIMARY KEY,
        model TEXT NOT NULL DEFAULT '',
        dim INTEGER NOT NULL DEFAULT 0,
        vec BLOB,
        updated_at INTEGER NOT NULL DEFAULT 0
      )
    `)
  } catch (err) {
    logger.error('[DB] Failed to migrate v12 objects:', err)
  }
}

/**
 * v11：
 * 1. sessions_cache 拆分 meta_hash / content_hash（标题等元信息变化不再触发消息与 FTS 全量重建）
 * 2. deleted_sessions 补 (platform, deleted_at) 联合索引（墓碑 TTL 清理按平台+时间扫描）
 * 3. 新建 sync_runs 同步指标表
 * 全部幂等（列存在即跳过）。
 */
function migrateV11(db: Database.Database): void {
  const columns = db.prepare('PRAGMA table_info(sessions_cache)').all() as Array<{ name: string }>
  const existing = new Set(columns.map(c => c.name))
  const additions: Array<[string, string]> = [
    ['meta_hash', 'ALTER TABLE sessions_cache ADD COLUMN meta_hash TEXT'],
    ['content_hash', 'ALTER TABLE sessions_cache ADD COLUMN content_hash TEXT']
  ]
  for (const [name, ddl] of additions) {
    if (existing.has(name)) continue
    try {
      db.exec(ddl)
    } catch (err) {
      logger.error(`[DB] Failed to add column ${name}:`, err)
    }
  }

  try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_deleted_sessions_platform_deleted_at ON deleted_sessions(platform, deleted_at)')
    db.exec(`
      CREATE TABLE IF NOT EXISTS sync_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        synced INTEGER NOT NULL DEFAULT 0,
        total INTEGER NOT NULL DEFAULT 0,
        errors INTEGER NOT NULL DEFAULT 0,
        skipped INTEGER NOT NULL DEFAULT 0,
        plugins_json TEXT DEFAULT '[]'
      )
    `)
    db.exec('CREATE INDEX IF NOT EXISTS idx_sync_runs_started ON sync_runs(started_at)')
  } catch (err) {
    logger.error('[DB] Failed to migrate v11 objects:', err)
  }
}

/** 关闭并清空所有连接（仅测试 / 进程退出时使用） */
export function closeAllHubDb(): void {
  for (const [name, db] of connections) {
    try {
      db.close()
    } catch (err) {
      logger.error(`[DB] Failed to close ${name}:`, err)
    }
  }
  connections.clear()
}

/** 当前已建立的连接数（诊断用） */
export function hubDbConnectionCount(): number {
  return connections.size
}
