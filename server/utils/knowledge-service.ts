import { logger } from './logger'
import { cacheService } from './cache-service'
import type { PlatformType } from './types'
import type { QuantitativeEvaluationReport, ValueCategory, GradeLevel } from '@session-hub/analyzer'

export interface KnowledgeItem {
  id: string
  sessionId?: string
  platform: PlatformType | string
  type: ValueCategory
  title: string
  context: string
  decision: string
  consequences: string
  consequence?: string
  tags: string[]
  score: number
  grade: GradeLevel
  sourceCwd?: string
  rawMarkdown?: string
  createdAt: number
  updatedAt: number
}

interface EvaluationRow {
  session_id: string
  overall_score: number
  grade: string
  category: string
  is_worth_saving: number
  sub_scores_json?: string
  signals_json?: string
  summary_reason?: string
  strategy_json?: string
  flags_json?: string
  evaluator_version?: number
  harvest_status?: string
  memory_node_id?: string
  evidence_hash?: string
  evaluated_at: number
}

export type HarvestStatus = 'candidate' | 'extracted' | 'skipped'

class KnowledgeService {
  /**
   * Save session evaluation report
   */
  saveEvaluation(report: QuantitativeEvaluationReport, platform: string, evidenceHash = ''): void {
    cacheService.init()
    const db = cacheService.getDb()
    if (!db) return

    try {
      // INSERT OR REPLACE 会清空未列出的列，先取旧的 harvest 状态保持幂等
      const prev = db.prepare(
        'SELECT harvest_status, memory_node_id FROM session_evaluations WHERE session_id = ? AND platform = ?'
      ).get(report.sessionId, platform) as { harvest_status?: string, memory_node_id?: string } | undefined

      db.prepare(`
        INSERT OR REPLACE INTO session_evaluations
          (session_id, platform, overall_score, grade, category, is_worth_saving,
           sub_scores_json, signals_json, summary_reason,
           strategy_json, flags_json, evaluator_version, harvest_status, memory_node_id, evidence_hash, evaluated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        report.sessionId,
        platform,
        report.overallScore,
        report.grade,
        report.category,
        report.isWorthSaving ? 1 : 0,
        JSON.stringify(report.subScores || {}),
        JSON.stringify(report.signals || []),
        report.summaryReason || '',
        JSON.stringify((report as { signalDetails?: unknown }).signalDetails || report.signals || []),
        JSON.stringify(report.flags || {}),
        report.evaluatorVersion || 2,
        prev?.harvest_status || '',
        prev?.memory_node_id || '',
        evidenceHash,
        report.evaluatedAt || Date.now()
      )
    } catch (err) {
      logger.error('[Knowledge] Error saving evaluation:', err)
    }
  }

  /**
   * 沉淀完成后回写 harvest 状态与记忆节点 id
   */
  updateHarvestResult(sessionId: string, platform: string, status: HarvestStatus, memoryNodeId = ''): void {
    cacheService.init()
    const db = cacheService.getDb()
    if (!db) return
    try {
      db.prepare(
        'UPDATE session_evaluations SET harvest_status = ?, memory_node_id = ? WHERE session_id = ? AND platform = ?'
      ).run(status, memoryNodeId, sessionId, platform)
    } catch (err) {
      logger.error('[Knowledge] Error updating harvest result:', err)
    }
  }

  /**
   * Get session evaluation report
   */
  getEvaluation(sessionId: string, platform: string): QuantitativeEvaluationReport | null {
    cacheService.init()
    const db = cacheService.getDb()
    if (!db) return null

    try {
      const row = db.prepare(
        'SELECT * FROM session_evaluations WHERE session_id = ? AND platform = ?'
      ).get(sessionId, platform) as EvaluationRow | undefined

      if (!row) return null

      return {
        sessionId: row.session_id,
        overallScore: row.overall_score,
        grade: row.grade as GradeLevel,
        category: row.category as ValueCategory,
        isWorthSaving: row.is_worth_saving === 1,
        suggestedAction: row.is_worth_saving === 1 ? 'auto_archive_adr' : 'search_index_only',
        subScores: JSON.parse(row.sub_scores_json || '{}') as QuantitativeEvaluationReport['subScores'],
        signals: JSON.parse(row.signals_json || '[]') as string[],
        signalDetails: [],
        flags: this.parseJsonObject(row.flags_json || '{}', {}),
        vetoed: false,
        lowConfidence: false,
        evaluatorVersion: row.evaluator_version || 1,
        harvestStatus: row.harvest_status || '',
        memoryNodeId: row.memory_node_id || '',
        summaryReason: row.summary_reason || '',
        evaluatedAt: row.evaluated_at
      }
    } catch (err) {
      logger.error('[Knowledge] Error getting evaluation:', err)
      return null
    }
  }

  private parseJsonObject<T>(raw: string, fallback: T): T {
    try {
      return JSON.parse(raw) as T
    } catch {
      return fallback
    }
  }
}

export const knowledgeService = new KnowledgeService()
