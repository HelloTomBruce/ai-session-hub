/**
 * 一次性迁移：dsh-workspace-tasks 插件的 JSON 存量数据 → session-hub SQLite。
 *
 * 用法：npx tsx scripts/migrate-dsh-tasks-to-sqlite.ts [--dry-run]
 *
 * 语义（RFC-002 §7）：
 * - 扫描 ~/.dsh/storages/workspace-tasks/*.json（文件体内 workspacePath 为准确来源）
 * - 按 workspacePath 建/挂项目（root_path = workspacePath，name = basename）
 * - 任务逐条写入，保留原 ID；已存在的 (id, workspace_path) 跳过（幂等可重跑）
 * - JSON 源文件只读不删（插件还要继续用它的数据）；两套系统自此数据分叉
 * - 支持环境变量 DSH_TASKS_STORAGE_DIR 覆盖扫描目录（与插件一致）
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { getHubDb } from '../server/utils/db'
import { createProject, getProjectByPath } from '../server/utils/task-service/projects-store'

interface PluginTaskLike {
  id: string
  title: string
  description?: string
  status: string
  priority: string
  tags?: string[]
  assignee?: string
  dependsOn?: string[]
  createdAt: string
  updatedAt: string
  conclusions?: unknown[]
  decisionLog?: unknown[]
  history?: unknown[]
  traceRefs?: unknown[]
  approvals?: unknown[]
  runTarget?: unknown
  claim?: unknown
}

interface PluginDocLike {
  version: number
  workspacePath: string
  tasks: PluginTaskLike[]
}

const dryRun = process.argv.includes('--dry-run')

function storageDir(): string {
  return (
    process.env.DSH_TASKS_STORAGE_DIR?.trim()
    || path.join(os.homedir(), '.dsh', 'storages', 'workspace-tasks')
  )
}

function main(): void {
  const dir = storageDir()
  if (!fs.existsSync(dir)) {
    console.log(`[migrate] no plugin storage dir at ${dir} — nothing to import`)
    return
  }
  const conn = getHubDb()
  if (!conn) throw new Error('[migrate] SQLite unavailable')

  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'))
  console.log(`[migrate] scanning ${dir}: ${files.length} file(s)${dryRun ? ' (dry-run)' : ''}`)

  let fileCount = 0
  let taskTotal = 0
  let imported = 0
  let skipped = 0
  const existsStmt = conn.prepare(`SELECT 1 FROM tasks WHERE id = ? AND workspace_path = ?`)
  const insertStmt = conn.prepare(`
    INSERT INTO tasks (
      id, workspace_path, project_id, title, description, status, priority, tags, assignee,
      depends_on, run_target, claim, conclusions, decision_log, history, trace_refs, approvals,
      meta, created_at, updated_at
    ) VALUES (
      @id, @workspace_path, @project_id, @title, @description, @status, @priority, @tags, @assignee,
      @depends_on, @run_target, @claim, @conclusions, @decision_log, @history, @trace_refs, @approvals,
      @meta, @created_at, @updated_at
    )`)

  for (const file of files) {
    let doc: PluginDocLike
    try {
      doc = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as PluginDocLike
    } catch (err) {
      console.warn(`[migrate] skip unreadable file ${file}: ${String(err)}`)
      continue
    }
    const workspacePath = path.resolve(doc.workspacePath || '')
    if (!workspacePath || workspacePath === '/' || !Array.isArray(doc.tasks)) {
      console.warn(`[migrate] skip file without valid workspacePath: ${file}`)
      continue
    }
    fileCount++
    const project
      = getProjectByPath(workspacePath)
        ?? (dryRun
          ? undefined
          : createProject({ name: path.basename(workspacePath), rootPath: workspacePath }))
    const projectId = project?.id ?? (dryRun ? '(dry-run)' : null)

    for (const t of doc.tasks) {
      taskTotal++
      if (!t.id || !t.title) {
        skipped++
        continue
      }
      if (existsStmt.get(t.id, workspacePath)) {
        skipped++
        continue
      }
      if (dryRun) {
        imported++
        continue
      }
      insertStmt.run({
        id: t.id,
        workspace_path: workspacePath,
        project_id: projectId,
        title: t.title,
        description: t.description ?? '',
        status: t.status ?? 'todo',
        priority: t.priority ?? 'P1',
        tags: JSON.stringify(t.tags ?? []),
        assignee: t.assignee ?? '',
        depends_on: JSON.stringify(t.dependsOn ?? []),
        run_target: t.runTarget ? JSON.stringify(t.runTarget) : null,
        claim: t.claim ? JSON.stringify(t.claim) : null,
        conclusions: JSON.stringify(t.conclusions ?? []),
        decision_log: JSON.stringify(t.decisionLog ?? []),
        history: JSON.stringify(t.history ?? []),
        trace_refs: JSON.stringify(t.traceRefs ?? []),
        approvals: JSON.stringify(t.approvals ?? []),
        meta: '{}',
        created_at: t.createdAt ?? new Date().toISOString(),
        updated_at: t.updatedAt ?? new Date().toISOString()
      })
      imported++
    }
  }

  console.log(
    `[migrate] done: ${fileCount} file(s), ${imported} task(s) imported, ${skipped} skipped (existing/invalid), out of ${taskTotal}`
  )
}

main()
