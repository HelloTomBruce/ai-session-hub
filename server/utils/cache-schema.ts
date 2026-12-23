// ============================================
// AI Session Hub 本地缓存层 Schema 定义
// 用于将各 Adapter 的原始数据增量同步到
// 统一 SQLite 缓存中，支持 FTS5 全文搜索。
// ============================================

export const SCHEMA_VERSION = 19

export const CREATE_SCHEMA_SQL = `
-- 元信息
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- 已删除会话墓碑表 (Tombstone)：记录用户主动删除的会话，防止 CLI 底层（如 AGY 对账、云端同步等）在后续同步中复活
CREATE TABLE IF NOT EXISTS deleted_sessions (
  id TEXT NOT NULL,
  platform TEXT NOT NULL,
  deleted_at INTEGER NOT NULL,
  PRIMARY KEY (id, platform)
);

CREATE INDEX IF NOT EXISTS idx_deleted_sessions_platform ON deleted_sessions(platform);

-- 会话缓存
CREATE TABLE IF NOT EXISTS sessions_cache (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  category TEXT DEFAULT 'cli',
  title TEXT NOT NULL DEFAULT '',
  cwd TEXT NOT NULL DEFAULT '',
  model TEXT,
  cost REAL,
  status TEXT,
  message_count INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  raw_location TEXT,
  summary TEXT DEFAULT '',
  tags TEXT DEFAULT '[]',
  data_hash TEXT,
  meta_hash TEXT,
  content_hash TEXT,
  ai_diagnosed INTEGER DEFAULT 0,
  distilled INTEGER DEFAULT 0,
  extra TEXT DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_sessions_platform ON sessions_cache(platform);
CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions_cache(updated_at);
CREATE INDEX IF NOT EXISTS idx_sessions_distilled ON sessions_cache(distilled);

-- 消息缓存
CREATE TABLE IF NOT EXISTS messages_cache (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  thought TEXT DEFAULT '',
  tool_calls_json TEXT DEFAULT '[]',
  timestamp INTEGER,
  model TEXT
);

CREATE INDEX IF NOT EXISTS idx_messages_session ON messages_cache(session_id);
CREATE INDEX IF NOT EXISTS idx_messages_timestamp ON messages_cache(timestamp);

-- FTS5 全文搜索虚拟表（增强字段：支持 message_id 锚点、tool_summary 工具调用、cwd 路径、tags 标签与中英文分词）
CREATE VIRTUAL TABLE IF NOT EXISTS fts_messages USING fts5(
  content,
  title,
  tool_summary,
  cwd,
  tags,
  message_id UNINDEXED,
  session_id UNINDEXED,
  platform UNINDEXED,
  role UNINDEXED,
  tokenize='unicode61'
);

-- （v14 起移除 knowledge_vault 表：TASK-010 统一后知识金库只是记忆图谱的
--    金库四类型视图（ADR/Gotcha/Pattern/Milestone），遗留表由 migrateV14 幂等 DROP）

-- 会话量化评估缓存 (Session Evaluations Cache)
CREATE TABLE IF NOT EXISTS session_evaluations (
  session_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  overall_score INTEGER NOT NULL,
  grade TEXT NOT NULL,
  category TEXT NOT NULL,
  is_worth_saving INTEGER NOT NULL,
  sub_scores_json TEXT DEFAULT '{}',
  signals_json TEXT DEFAULT '[]',
  summary_reason TEXT DEFAULT '',
  -- Rubric v2 (schema v4)
  strategy_json TEXT DEFAULT '[]',      -- 各策略原始分/confidence/信号
  flags_json TEXT DEFAULT '{}',         -- veto flags
  evaluator_version INTEGER DEFAULT 2,
  harvest_status TEXT DEFAULT '',       -- '' | 'candidate' | 'extracted' | 'skipped'
  memory_node_id TEXT DEFAULT '',       -- 抽取写入的 Grafeo 节点 id
  evidence_hash TEXT DEFAULT '',        -- 消息指纹（LLM 缓存复用）
  evaluated_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, platform)
);

-- 会话诊断索引 (Diagnosis Index)：把诊断报告（含确定性 rubric）落库，
-- 作为召回效果度量的「结果侧」数据集（可 JOIN cwd / 时间）。
CREATE TABLE IF NOT EXISTS session_diagnoses (
  session_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  cwd TEXT DEFAULT '',
  score INTEGER,
  grade TEXT DEFAULT '',
  decision_soundness INTEGER,
  directness INTEGER,
  turn_velocity INTEGER,
  action_density INTEGER,
  friction_events_json TEXT DEFAULT '[]',   -- deductions（摩擦事件明细）
  source TEXT DEFAULT '',                   -- user_configured_llm | rubric_engine | report | backfill
  diagnosed_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, platform)
);

CREATE INDEX IF NOT EXISTS idx_session_diagnoses_at ON session_diagnoses(diagnosed_at);
CREATE INDEX IF NOT EXISTS idx_session_diagnoses_cwd ON session_diagnoses(cwd);

-- 标签定义表：auto（规则自动打标）/ manual（用户手建）/ ai（AI 生成）
-- 由本 schema 统一拥有；tag-service 只负责种子数据与读写。
CREATE TABLE IF NOT EXISTS tag_defs (
  name TEXT PRIMARY KEY,
  color TEXT NOT NULL DEFAULT '#6366f1',
  category TEXT NOT NULL DEFAULT 'manual',
  created_at INTEGER NOT NULL
);

-- 同步运行指标：每次 sync() 结束后落一行，供 insights / stats 观测
CREATE TABLE IF NOT EXISTS sync_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  synced INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  plugins_json TEXT DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_started ON sync_runs(started_at);

-- 记忆主存储（RFC-001 采纳：Grafeo → SQLite，TASK-014）
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL DEFAULT 'BestPractice',
  title TEXT NOT NULL,
  summary TEXT DEFAULT '',
  content TEXT DEFAULT '',
  confidence INTEGER DEFAULT 90,
  tags_json TEXT DEFAULT '[]',
  source_meta_json TEXT DEFAULT '{}',
  status TEXT DEFAULT 'confirmed',
  projects_json TEXT DEFAULT '[]',
  tech_concepts_json TEXT DEFAULT '[]',
  problems_json TEXT DEFAULT '[]',
  snippets_json TEXT DEFAULT '[]',
  created_at INTEGER,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_memories_type ON memories(type);
CREATE INDEX IF NOT EXISTS idx_memories_updated ON memories(updated_at);

-- 记忆间边（当前仅 SUPERSEDES 演进链；实体关联由 memories 表 JSON 列派生）
CREATE TABLE IF NOT EXISTS memory_edges (
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  type TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (from_id, to_id, type)
);
CREATE INDEX IF NOT EXISTS idx_memory_edges_to ON memory_edges(to_id, type);

-- 记忆向量索引（TASK-009）：id 对应 Grafeo Memory 节点，向量按 JSON 序列化存 BLOB；
-- 单机规模（<10 万条）召回时内存暴力余弦即可，不引入向量库
CREATE TABLE IF NOT EXISTS memory_embeddings (
  id TEXT PRIMARY KEY,
  model TEXT NOT NULL DEFAULT '',
  dim INTEGER NOT NULL DEFAULT 0,
  vec BLOB,
  updated_at INTEGER NOT NULL DEFAULT 0
);

-- 记忆类型元数据（TASK-024）：预设 + 自定义统一管理。
-- memories.type 本身保持开放字符串（无外键），type_defs 只承载展示元数据
-- （中文标签/图标/颜色）与管理语义（is_preset 不可删、merge 归并）。
CREATE TABLE IF NOT EXISTS type_defs (
  name TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT 'i-lucide-tag',
  color TEXT NOT NULL DEFAULT 'zinc',
  is_preset INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- 预设类型种子：INSERT OR IGNORE 幂等，用户对预设元数据的修改不被覆盖。
-- color 用 Tailwind 调色板名（前端负责映射为具体 class）。
-- 建在 CREATE_SCHEMA_SQL 里而非 migrate()：全新库走 init 直接建表路径，不经 migrate()。
INSERT OR IGNORE INTO type_defs (name, label, icon, color, is_preset, created_at)
  VALUES ('ADR', '架构决策 (ADR)', 'i-lucide-shield-check', 'blue', 1, 0);
INSERT OR IGNORE INTO type_defs (name, label, icon, color, is_preset, created_at)
  VALUES ('Gotcha', '避坑指南 (Gotcha)', 'i-lucide-alert-triangle', 'amber', 1, 0);
INSERT OR IGNORE INTO type_defs (name, label, icon, color, is_preset, created_at)
  VALUES ('BestPractice', '最佳实践 (BestPractice)', 'i-lucide-award', 'emerald', 1, 0);
INSERT OR IGNORE INTO type_defs (name, label, icon, color, is_preset, created_at)
  VALUES ('Pattern', '设计范式 (Pattern)', 'i-lucide-box', 'purple', 1, 0);
INSERT OR IGNORE INTO type_defs (name, label, icon, color, is_preset, created_at)
  VALUES ('Workflow', '工作流 (Workflow)', 'i-lucide-git-merge', 'indigo', 1, 0);
INSERT OR IGNORE INTO type_defs (name, label, icon, color, is_preset, created_at)
  VALUES ('Milestone', '里程碑 (Milestone)', 'i-lucide-flag', 'teal', 1, 0);
INSERT OR IGNORE INTO type_defs (name, label, icon, color, is_preset, created_at)
  VALUES ('Config', '配置环境 (Config)', 'i-lucide-settings', 'cyan', 1, 0);
INSERT OR IGNORE INTO type_defs (name, label, icon, color, is_preset, created_at)
  VALUES ('Security', '安全规约 (Security)', 'i-lucide-lock', 'rose', 1, 0);
INSERT OR IGNORE INTO type_defs (name, label, icon, color, is_preset, created_at)
  VALUES ('Performance', '性能调优 (Performance)', 'i-lucide-zap', 'pink', 1, 0);
INSERT OR IGNORE INTO type_defs (name, label, icon, color, is_preset, created_at)
  VALUES ('ApiSpec', '接口契约 (ApiSpec)', 'i-lucide-code-2', 'indigo', 1, 0);

-- ============================================
-- 工作区任务与项目（RFC-002）：任务/项目存储迁入 SQLite
-- ============================================

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  description TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  color TEXT DEFAULT '',
  -- auto = 从会话 cwd 自动识别；manual = 用户/agent 显式创建
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT NOT NULL,
  workspace_path TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo',
  priority TEXT NOT NULL DEFAULT 'P1',
  tags TEXT NOT NULL DEFAULT '[]',
  assignee TEXT DEFAULT '',
  depends_on TEXT NOT NULL DEFAULT '[]',
  run_target TEXT DEFAULT NULL,
  claim TEXT DEFAULT NULL,
  conclusions TEXT NOT NULL DEFAULT '[]',
  decision_log TEXT NOT NULL DEFAULT '[]',
  history TEXT NOT NULL DEFAULT '[]',
  trace_refs TEXT NOT NULL DEFAULT '[]',
  approvals TEXT NOT NULL DEFAULT '[]',
  meta TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (id, workspace_path)
);
CREATE INDEX IF NOT EXISTS idx_tasks_workspace ON tasks(workspace_path);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_updated ON tasks(updated_at);

CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  stages TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workflows_project ON workflows(project_id);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending-confirm',
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_runs_workflow ON workflow_runs(workflow_id);

CREATE TABLE IF NOT EXISTS workflow_stage_runs (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  stage_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  executor TEXT,
  pid INTEGER,
  attempt INTEGER NOT NULL DEFAULT 0,
  permission TEXT DEFAULT 'workspace-write',
  started_at TEXT,
  finished_at TEXT,
  last_error TEXT,
  session_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(run_id, stage_id)
);
CREATE INDEX IF NOT EXISTS idx_sruns_run ON workflow_stage_runs(run_id);


`.trim()

// 插入/更新 FTS 索引
export const INSERT_FTS_SQL = `
INSERT INTO fts_messages(content, title, tool_summary, cwd, tags, message_id, session_id, platform, role)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`.trim()

// 删除 FTS 条目
export const DELETE_FTS_SQL = `
DELETE FROM fts_messages WHERE session_id = ?
`.trim()
