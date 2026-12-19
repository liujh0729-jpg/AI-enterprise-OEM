import type { BigDataService } from '../bigdata/public.ts'
import type { LlmRunner } from '../llm.ts'
import type { InsightStore } from '../store.ts'
import type { InsightProspect, ProspectStatus } from '../types.ts'
import {
  PROSPECT_LEVELS,
  PROSPECT_OUTREACH_CHANNELS,
  PROSPECT_STATUSES,
  buildProspectOutreachPrompt,
  buildProspectScorePrompt,
  levelOf,
  mapProspectRow,
  normalizeProspectScore,
} from './prompts.ts'

const nowIso = (): string => new Date().toISOString()
const MAX_PROSPECTS = 5000
const DEFAULT_LIMIT = 100

function text (value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function numberValue (value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 0
}

/** 本次调用的模型覆盖：provider 与 model 都必须非空，否则返回 null 走默认。 */
function selectionOf (value: unknown): { provider: string; model: string } | null {
  const row = recordOf(value)
  const provider = text(row.provider)
  const model = text(row.model)
  return provider && model ? { provider, model } : null
}

function recordOf (value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function statusOf (value: unknown, fallback: ProspectStatus = 'NEW'): ProspectStatus {
  return PROSPECT_STATUSES.some(item => item.value === value) ? value as ProspectStatus : fallback
}

function dedupeKey (row: Pick<InsightProspect, 'dataset' | 'sourceRowId' | 'name' | 'company'>): string {
  return row.sourceRowId ? `${row.dataset}:${row.sourceRowId}` : `${row.dataset}:${row.name}:${row.company}`.toLowerCase()
}

/**
 * 潜客数据挖掘：业务数据来自共享大数据分片，查询闸门由 BigDataService 统一执行。
 * 本服务只做行映射、入库、评分与触达话术，不绕过 P2P 义务，也不伪造缺失字段。
 */
export class ProspectService {
  constructor (
    private readonly store: InsightStore,
    private readonly bigdata: () => BigDataService | null,
    private readonly llm: LlmRunner,
  ) {}

  private requireBigdata (): BigDataService {
    const service = this.bigdata()
    if (!service) throw new Error('共享大数据模块未启用：请检查本机 node:sqlite 与数据目录后重启插件。')
    return service
  }

  datasets (): Record<string, unknown> {
    const service = this.bigdata()
    if (!service) return { datasets: [], bigdata: { enabled: false } }
    const status = service.status()
    const contribution = recordOf(status.contribution)
    return {
      datasets: (service.datasets() as { datasets?: unknown[] }).datasets || [],
      bigdata: {
        enabled: status.enabled === true,
        allowed: contribution.allowed === true,
        network_allowed: contribution.network_allowed === true,
        guidance_zh: text(contribution.guidance_zh),
        guidance_en: text(contribution.guidance_en),
        facts: Array.isArray(contribution.facts) ? contribution.facts : [],
      },
    }
  }

  state (): Record<string, unknown> {
    const db = this.store.snapshot()
    const base = this.datasets()
    return {
      meta: {
        statuses: [...PROSPECT_STATUSES],
        levels: [...PROSPECT_LEVELS],
        channels: [...PROSPECT_OUTREACH_CHANNELS],
      },
      ...base,
      prospects: db.prospects.slice().sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
      stats: {
        total: db.prospects.length,
        hot: db.prospects.filter(row => row.level === 'HOT').length,
        contacted: db.prospects.filter(row => row.status === 'CONTACTED' || row.status === 'REPLIED').length,
        qualified: db.prospects.filter(row => row.status === 'QUALIFIED').length,
      },
    }
  }

  async mine (body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const service = this.requireBigdata()
    const dataset = text(body.dataset)
    if (!dataset) throw new Error('请选择数据集')
    const scene = text(body.scene)
    const limit = Math.min(2000, Math.max(1, numberValue(body.limit) || DEFAULT_LIMIT))
    const filters = recordOf(body.filters)
    const result = await service.query({ dataset, filters, limit, scene }, 'tool')
    const label = (service.datasets() as { datasets?: Array<{ dataset: string; label?: string }> }).datasets
      ?.find(row => row.dataset === dataset)?.label || dataset
    const rows = result.data.map(row => mapProspectRow(dataset, label, scene, row))
    return {
      dataset,
      datasetLabel: label,
      scene,
      filters,
      limit,
      total: result.total,
      total_capped: result.total_capped,
      served_by: result.served_by,
      data_version: result.data_version,
      rows,
    }
  }

  async save (body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const rows = Array.isArray(body.rows) ? body.rows : []
    if (!rows.length) throw new Error('没有可保存的潜客')
    return this.store.mutate((db) => {
      let created = 0
      let skipped = 0
      for (const item of rows.slice(0, 500)) {
        const row = recordOf(item)
        const mapped = mapProspectRow(
          text(row.dataset),
          text(row.datasetLabel),
          text(row.scene),
          recordOf(row.payload),
        )
        if (!mapped.dataset || !mapped.name) {
          skipped += 1
          continue
        }
        const key = dedupeKey(mapped)
        if (db.prospects.some(existing => dedupeKey(existing) === key) || db.prospects.length >= MAX_PROSPECTS) {
          skipped += 1
          continue
        }
        db.prospects.push({
          id: this.store.nextId(db, 'prospects'),
          ...mapped,
          score: 0,
          level: 'COLD',
          scoreReason: '',
          opening: '',
          risk: '',
          outreachText: '',
          status: 'NEW',
          createdAt: nowIso(),
          updatedAt: nowIso(),
        })
        created += 1
      }
      return { created, skipped, total: db.prospects.length }
    })
  }

  async score (body: Record<string, unknown>): Promise<InsightProspect> {
    const id = numberValue(body.id)
    const db = this.store.snapshot()
    const prospect = db.prospects.find(row => row.id === id)
    if (!prospect) throw new Error('潜客不存在')
    const preferred = selectionOf(body.parserSelection)
    const raw = await this.llm.json({
      system: '你是严谨的潜客分析师，只输出 JSON，不编造事实。',
      user: buildProspectScorePrompt(prospect, text(body.scene) || prospect.scene),
      maxTokens: 2000,
      signal: AbortSignal.timeout(90_000),
    }, preferred)
    const score = normalizeProspectScore(raw)
    return this.store.mutate((next) => {
      const row = next.prospects.find(item => item.id === id)
      if (!row) throw new Error('潜客不存在')
      row.score = score.score
      row.level = levelOf(score.score)
      row.scoreReason = score.reason
      row.opening = score.opening
      row.risk = score.risk
      row.updatedAt = nowIso()
      return structuredClone(row)
    })
  }

  async outreach (body: Record<string, unknown>): Promise<InsightProspect> {
    const id = numberValue(body.id)
    const db = this.store.snapshot()
    const prospect = db.prospects.find(row => row.id === id)
    if (!prospect) throw new Error('潜客不存在')
    const channel = PROSPECT_OUTREACH_CHANNELS.some(item => item.value === body.channel) ? String(body.channel) : 'EMAIL'
    const preferred = selectionOf(body.parserSelection)
    const message = await this.llm.complete({
      system: '你是销售开发代表，输出可直接发送的中文消息，不夸大、不编造案例。',
      user: buildProspectOutreachPrompt(prospect, channel, text(body.goal)),
      maxTokens: 800,
      signal: AbortSignal.timeout(60_000),
    }, preferred)
    return this.store.mutate((next) => {
      const row = next.prospects.find(item => item.id === id)
      if (!row) throw new Error('潜客不存在')
      row.outreachText = message
      row.updatedAt = nowIso()
      return structuredClone(row)
    })
  }

  async update (body: Record<string, unknown>): Promise<InsightProspect> {
    const id = numberValue(body.id)
    return this.store.mutate((db) => {
      const row = db.prospects.find(item => item.id === id)
      if (!row) throw new Error('潜客不存在')
      if (body.status !== undefined) row.status = statusOf(body.status, row.status)
      if (body.notes !== undefined) row.notes = text(body.notes).slice(0, 2000)
      row.updatedAt = nowIso()
      return structuredClone(row)
    })
  }

  async remove (body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = numberValue(body.id)
    return this.store.mutate((db) => {
      const before = db.prospects.length
      db.prospects = db.prospects.filter(row => row.id !== id)
      if (db.prospects.length === before) throw new Error('潜客不存在')
      return { id }
    })
  }
}
