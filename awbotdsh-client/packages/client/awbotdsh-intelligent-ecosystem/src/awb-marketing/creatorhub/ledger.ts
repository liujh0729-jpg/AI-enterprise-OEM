/**
 * 发布台账：一条记录 = 标题、内容摘要、平台、状态、计划时间、发布链接、结果备注，
 * 以及关联素材 id 与拆解结果（内容资产）id。
 *
 * 平台清单与营销分发模块同口径，但这里只保存 code / label 两个字段：
 * 台账不持有平台账号、发布地址或任何接口配置。素材与拆解结果也只存 id，
 * 不复制其正文，删掉素材后台账仍能说明「发布的是哪一条」。
 */
import type { CreatorStore } from './store.ts'
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from './materials.ts'
import { DISTRIBUTION_PLATFORMS } from '../distribution.ts'
import type { CreatorAsset, CreatorMaterial, PageResult, PublishPlatform, PublishQuery, PublishRecord, PublishStatus } from './types.ts'

const nowIso = (): string => new Date().toISOString()

/** 发布状态与显示名。 */
export const PUBLISH_STATUSES: ReadonlyArray<{ value: PublishStatus; label: string }> = [
  { value: 'draft', label: '草稿' },
  { value: 'ready', label: '待发布' },
  { value: 'published', label: '已发布' },
  { value: 'archived', label: '已归档' },
]

/** 状态是否合法。 */
export function isPublishStatus (value: unknown): value is PublishStatus {
  return PUBLISH_STATUSES.some(item => item.value === value)
}

/** 状态的中文显示名；未知状态原样返回。 */
export function statusLabel (status: string): string {
  return PUBLISH_STATUSES.find(item => item.value === status)?.label ?? status
}

/** 标题与摘要上限；摘要按素材文本同一口径截断。 */
export const PUBLISH_TITLE_MAX = 120
export const PUBLISH_SUMMARY_MAX = 4000

/** 平台字段归一：只留 code / label，去掉多余字段。 */
export function normalizePlatform (raw: unknown): PublishPlatform {
  if (typeof raw === 'string') return { code: raw.trim().slice(0, 60), label: platformLabel(raw) }
  if (!raw || typeof raw !== 'object') return { code: '', label: '' }
  const input = raw as Partial<PublishPlatform>
  const code = typeof input.code === 'string' ? input.code.trim().slice(0, 60) : ''
  const label = typeof input.label === 'string' ? input.label.trim().slice(0, 60) : ''
  return { code, label: label || platformLabel(code) }
}

/**
 * 平台显示名：台账只保存 code / label，未给 label 时按分发注册表的同名 code 补上可读名。
 * 只读这一份清单，不保存平台的发布地址或账号配置；未知 code 返回空串。
 */
export function platformLabel (code: string): string {
  return DISTRIBUTION_PLATFORMS.find(item => item.code === code)?.name ?? ''
}

/** 可供选择的平台：code 与显示名，供界面下拉使用。 */
export function platformChoices (): PublishPlatform[] {
  return DISTRIBUTION_PLATFORMS.map(item => ({ code: item.code, label: item.name }))
}

/** 发布链接只接受 http(s)，避免把本机路径或脚本塞进台账。 */
function normalizeUrl (value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return ''
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('unsupported')
    return raw.slice(0, 2000)
  } catch {
    throw new Error('发布链接需要以 http:// 或 https:// 开头')
  }
}

/** 计划时间：接受可解析的时间串，统一存 ISO；空串表示未排期。 */
function normalizeTime (value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return ''
  const at = Date.parse(raw)
  if (Number.isNaN(at)) throw new Error('计划时间格式不正确：请用日期选择器重新选择')
  return new Date(at).toISOString()
}

/** 台账行的写入字段（id 与时间戳由台账维护）。 */
export interface PublishInput {
  title?: unknown
  summary?: unknown
  platform?: unknown
  status?: unknown
  plannedAt?: unknown
  url?: unknown
  note?: unknown
  materialId?: unknown
  assetId?: unknown
}

/** 发布台账的读写入口。 */
export class PublishLedger {
  constructor (private readonly store: CreatorStore) {}

  /** 取一条记录；不存在时报可操作错误。 */
  get (id: number): PublishRecord {
    const row = this.store.snapshot().records.find(item => item.id === id)
    if (!row) throw new Error('发布记录不存在：可能已被删除，请刷新列表')
    return row
  }

  /**
   * 台账筛选（状态 / 平台 / 关键词）与分页，按更新时间倒序。
   * @param query - 筛选条件与分页参数。
   * @returns 当前页记录与总数。
   */
  list (query: PublishQuery = {}): PageResult<PublishRecord> {
    const keyword = (query.keyword || '').trim().toLowerCase()
    const rows = this.store.snapshot().records
      .filter((row) => {
        if (query.status && row.status !== query.status) return false
        if (query.platform && row.platform.code !== query.platform) return false
        if (keyword && !`${row.title} ${row.summary} ${row.note} ${row.platform.label} ${row.platform.code}`.toLowerCase().includes(keyword)) return false
        return true
      })
      .sort((left, right) => right.id - left.id)
    const pageSize = Math.max(1, Math.min(MAX_PAGE_SIZE, Math.round(Number(query.pageSize) || DEFAULT_PAGE_SIZE)))
    const pages = Math.max(1, Math.ceil(rows.length / pageSize))
    const page = Math.max(1, Math.min(pages, Math.round(Number(query.page) || 1)))
    return { items: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pageSize, pages }
  }

  /**
   * 新建一条发布记录。
   * @param input - 面板提交的字段；标题为空时用内容摘要首行兜底。
   * @returns 新建的记录。
   */
  async create (input: PublishInput): Promise<PublishRecord> {
    const summary = typeof input.summary === 'string' ? input.summary.trim().slice(0, PUBLISH_SUMMARY_MAX) : ''
    const title = (typeof input.title === 'string' ? input.title.trim() : '').slice(0, PUBLISH_TITLE_MAX)
      || summary.split('\n')[0]?.trim().slice(0, PUBLISH_TITLE_MAX)
      || `发布草稿 · ${nowIso().slice(0, 10)}`
    const status = isPublishStatus(input.status) ? input.status : 'draft'
    const now = nowIso()
    return this.store.mutate((db) => {
      const id = (db.counters.records || 0) + 1
      db.counters.records = id
      const row: PublishRecord = {
        id,
        title,
        summary,
        platform: normalizePlatform(input.platform),
        status,
        plannedAt: normalizeTime(input.plannedAt),
        url: normalizeUrl(input.url),
        note: typeof input.note === 'string' ? input.note.trim().slice(0, 2000) : '',
        materialId: Math.max(0, Math.round(Number(input.materialId) || 0)),
        assetId: Math.max(0, Math.round(Number(input.assetId) || 0)),
        createdAt: now,
        updatedAt: now,
      }
      db.records.push(row)
      return structuredClone(row)
    })
  }

  /** 修改一条记录：只覆盖传了的字段，状态与链接仍按同一规则校验。 */
  async update (id: number, input: PublishInput): Promise<PublishRecord> {
    return this.store.mutate((db) => {
      const row = db.records.find(item => item.id === id)
      if (!row) throw new Error('发布记录不存在：可能已被删除，请刷新列表')
      if (typeof input.title === 'string') {
        const title = input.title.trim().slice(0, PUBLISH_TITLE_MAX)
        if (!title) throw new Error('标题为空：请填写标题后再保存')
        row.title = title
      }
      if (typeof input.summary === 'string') row.summary = input.summary.trim().slice(0, PUBLISH_SUMMARY_MAX)
      if (input.platform !== undefined) row.platform = normalizePlatform(input.platform)
      if (input.status !== undefined) {
        if (!isPublishStatus(input.status)) throw new Error('未知的发布状态：请从下拉列表中选择')
        row.status = input.status
      }
      if (input.plannedAt !== undefined) row.plannedAt = normalizeTime(input.plannedAt)
      if (input.url !== undefined) row.url = normalizeUrl(input.url)
      if (typeof input.note === 'string') row.note = input.note.trim().slice(0, 2000)
      if (input.materialId !== undefined) row.materialId = Math.max(0, Math.round(Number(input.materialId) || 0))
      if (input.assetId !== undefined) row.assetId = Math.max(0, Math.round(Number(input.assetId) || 0))
      row.updatedAt = nowIso()
      return structuredClone(row)
    })
  }

  /** 删除一条记录，返回删除的 id。 */
  async remove (id: number): Promise<{ removed: number }> {
    await this.store.mutate((db) => {
      if (!db.records.some(item => item.id === id)) throw new Error('发布记录不存在：可能已被删除，请刷新列表')
      db.records = db.records.filter(item => item.id !== id)
    })
    return { removed: id }
  }

  /**
   * 由一条拆解结果（内容资产）保存为发布草稿：摘要取拆解正文，素材与资产只存 id。
   * @param asset - 已保存的内容资产。
   * @param platform - 可选的发布平台。
   * @param title - 可选标题，缺省用资产标题。
   * @returns 新建的草稿记录。
   */
  async draftFromAsset (asset: CreatorAsset, platform: PublishPlatform = { code: '', label: '' }, title = ''): Promise<PublishRecord> {
    return this.create({
      title: title || asset.title,
      summary: asset.result,
      platform,
      status: 'draft',
      materialId: asset.materialId,
      assetId: asset.id,
      note: asset.presetLabel ? `来自拆解模板：${asset.presetLabel}` : '',
    })
  }

  /** 关联的素材（可能已被删除）：只用于导出时补标题，不复制内容。 */
  materialOf (id: number): CreatorMaterial | null {
    if (!id) return null
    return this.store.snapshot().materials.find(item => item.id === id) ?? null
  }

  /** 关联的拆解结果（可能已被删除）。 */
  assetOf (id: number): CreatorAsset | null {
    if (!id) return null
    return this.store.snapshot().assets.find(item => item.id === id) ?? null
  }
}
