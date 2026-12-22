/**
 * 记忆类型元数据服务（TASK-024）：type_defs 表的读写与类型合并。
 *
 * memories.type 保持开放字符串；type_defs 只承载展示元数据（label/icon/color）
 * 与管理语义（is_preset 不可删；merge 把一种类型的存量记忆归并进另一种）。
 */
import { cacheService } from './cache-service'
import { canonicalMemoryType } from './harvest-dedup'
import { logger } from './logger'

export interface TypeDef {
  name: string
  label: string
  icon: string
  color: string
  isPreset: boolean
  createdAt: number
}

interface TypeDefRow {
  name: string
  label: string
  icon: string
  color: string
  is_preset: number
  created_at: number
}

function rowToDef(row: TypeDefRow): TypeDef {
  return {
    name: row.name,
    label: row.label,
    icon: row.icon,
    color: row.color,
    isPreset: row.is_preset === 1,
    createdAt: row.created_at
  }
}

class TypeService {
  private getDb() {
    cacheService.init()
    const db = cacheService.getDb()
    if (!db) throw new Error('数据库未就绪')
    return db
  }

  listTypes(): TypeDef[] {
    const rows = this.getDb().prepare('SELECT * FROM type_defs ORDER BY is_preset DESC, name ASC').all() as TypeDefRow[]
    return rows.map(rowToDef)
  }

  getType(name: string): TypeDef | null {
    const row = this.getDb().prepare('SELECT * FROM type_defs WHERE name = ?').get(name) as TypeDefRow | undefined
    return row ? rowToDef(row) : null
  }

  /**
   * 创建或更新类型元数据。已存在（含预设）→ 只更新展示字段；不存在 → 新建自定义类型。
   * name 会先经 canonicalMemoryType 归一，避免 adr/Gotcha 大小写分家。
   */
  upsertType(input: { name: string, label?: string, icon?: string, color?: string }): TypeDef {
    const name = canonicalMemoryType(input.name.trim())
    if (!name) throw new Error('类型名不能为空')
    const db = this.getDb()
    const existing = this.getType(name)
    if (existing) {
      db.prepare('UPDATE type_defs SET label = ?, icon = ?, color = ? WHERE name = ?').run(
        input.label?.trim() || existing.label,
        input.icon?.trim() || existing.icon,
        input.color?.trim() || existing.color,
        name
      )
    } else {
      db.prepare(`
        INSERT INTO type_defs (name, label, icon, color, is_preset, created_at)
        VALUES (?, ?, ?, ?, 0, ?)
      `).run(
        name,
        input.label?.trim() || name,
        input.icon?.trim() || 'i-lucide-tag',
        input.color?.trim() || 'zinc',
        Date.now()
      )
    }
    return this.getType(name)!
  }

  /** 类型引用计数（memories 表实际使用量，供删除守卫与 UI 展示） */
  countMemoriesOfType(name: string): number {
    const row = this.getDb().prepare('SELECT COUNT(*) AS n FROM memories WHERE type = ?').get(name) as { n: number }
    return row.n
  }

  /**
   * 删除自定义类型：预设不可删；仍有记忆引用时拒绝（走 merge 归并后再删）。
   */
  deleteType(name: string): { ok: boolean, reason?: string } {
    const existing = this.getType(name)
    if (!existing) return { ok: false, reason: '类型不存在' }
    if (existing.isPreset) return { ok: false, reason: '预设类型不可删除' }
    if (this.countMemoriesOfType(name) > 0) return { ok: false, reason: '仍有记忆使用该类型，请先合并到其他类型' }
    this.getDb().prepare('DELETE FROM type_defs WHERE name = ?').run(name)
    return { ok: true }
  }

  /**
   * 类型合并：source 的全部存量记忆归并进 target，然后删除 source 的类型定义。
   * 事务内完成；source === target 或 target 不存在时拒绝。预设类型可作为归并目标。
   */
  mergeTypes(source: string, target: string): { moved: number } {
    const src = canonicalMemoryType(source.trim())
    const dst = canonicalMemoryType(target.trim())
    if (!src || !dst || src === dst) throw new Error('合并双方必须为不同的已有类型')
    const db = this.getDb()
    if (!this.getType(dst)) throw new Error(`目标类型不存在：${dst}`)
    const tx = db.transaction(() => {
      const res = db.prepare('UPDATE memories SET type = ?, updated_at = ? WHERE type = ?').run(dst, Date.now(), src)
      db.prepare('DELETE FROM type_defs WHERE name = ?').run(src)
      return res.changes
    })
    let moved: number
    try {
      moved = tx()
    } catch (err) {
      logger.error('[TypeService] merge failed:', err)
      throw new Error('类型合并失败，已回滚', { cause: err })
    }
    return { moved }
  }
}

export const typeService = new TypeService()
