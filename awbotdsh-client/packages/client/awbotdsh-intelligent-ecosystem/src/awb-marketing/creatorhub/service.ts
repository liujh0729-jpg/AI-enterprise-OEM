/**
 * 自媒体运营服务：素材库 + 文案提取 + AI 拆解 + 内容资产 + 导出。
 *
 * 文本模型一律经宿主模型网关（ctx.llm，由用户在「设置 → 模型」选择）；
 * 音视频 / 图片的文本提取走 AIPDD 媒体网关（见 media-text.ts）。
 * 本文件不持有任何模型地址或密钥。
 */
import type { Context } from '@deepseek-ai/cordis'
import { createLlmRunner, type LlmRunner } from '../llm.ts'
import type { MarketingSettings, TextSelection } from '../types.ts'
import { MaterialLibrary } from './materials.ts'
import { CreatorStore } from './store.ts'
import { readMediaText } from './media-text.ts'
import { presetCatalog, presetOf, renderPreset } from './presets.ts'
import { normalizeFormat, publicAsset, publicMaterial, renderExport, renderLedgerExport, normalizeLedgerFormat } from './export.ts'
import { PUBLISH_STATUSES, PublishLedger, platformChoices, statusLabel } from './ledger.ts'
import type { CreatorAsset, CreatorMaterial, ExportFormat, LedgerExportFormat, MaterialQuery, PublishQuery, PublishRecord } from './types.ts'

const nowIso = (): string => new Date().toISOString()

/** 选择模型的值：`provider::model`。 */
function selectionOf (value: unknown): TextSelection | null {
  const raw = typeof value === 'string' ? value.trim() : ''
  const index = raw.indexOf('::')
  if (index <= 0 || index >= raw.length - 2) return null
  return { provider: raw.slice(0, index), model: raw.slice(index + 2) }
}

/** 可注入的依赖，测试用它替换模型与存储路径。 */
export interface CreatorServiceOptions {
  storeFile?: string
  llm?: LlmRunner
}

/** 一次拆解的结果。 */
export interface AnalyzeResult {
  preset: string
  presetLabel: string
  result: string
  model: string
  materialId: number
}

/**
 * 自媒体运营的读写入口。
 */
export class CreatorService {
  readonly library: MaterialLibrary
  readonly ledger: PublishLedger
  private readonly llm: LlmRunner
  private ready: Promise<void> | null = null

  constructor (
    private readonly ctx: Context,
    private readonly store: CreatorStore,
    readSettings: () => MarketingSettings,
    options: CreatorServiceOptions = {},
  ) {
    this.library = new MaterialLibrary(store)
    this.ledger = new PublishLedger(store)
    this.llm = options.llm ?? createLlmRunner(ctx, readSettings)
  }

  static create (ctx: Context, readSettings: () => MarketingSettings, options: CreatorServiceOptions = {}): CreatorService {
    return new CreatorService(ctx, new CreatorStore(options.storeFile), readSettings, options)
  }
  /** 首次使用时才读盘，避免拖慢营销面板启动。 */
  private ensure (): Promise<void> {
    this.ready ??= this.store.init()
    return this.ready
  }

  /** 面板初始化数据：预设、模型目录与素材/资产概况。 */
  async state (): Promise<unknown> {
    await this.ensure()
    const db = this.store.snapshot()
    let catalog: unknown = { providers: [], defaultSelection: null }
    try {
      catalog = await this.llm.catalog()
    } catch {
      // 模型目录不可用时仍可管理素材。
    }
    return {
      presets: presetCatalog().map(item => ({ key: item.key, label: item.label, hint: item.hint })),
      modelCatalog: catalog,
      counts: { materials: db.materials.length, assets: db.assets.length, records: db.records.length },
      publishStatuses: PUBLISH_STATUSES.map(item => ({ ...item })),
      platforms: platformChoices(),
    }
  }

  /** 素材列表（筛选 + 分页），返回时去掉正文，只给长度。 */
  async materials (query: MaterialQuery = {}): Promise<unknown> {
    await this.ensure()
    const page = this.library.list(query)
    return { ...page, items: page.items.map(publicMaterial) }
  }

  /** 预览一条素材：文本全文 + 原文件描述。 */
  async material (id: number): Promise<unknown> {
    await this.ensure()
    const preview = this.library.preview(id)
    return { ...publicMaterial(preview.material), text: preview.text, file: preview.file }
  }

  /** 素材原文件字节，供面板播放 / 看图。 */
  async materialFile (id: number): Promise<{ bytes: Buffer; mime: string; name: string }> {
    await this.ensure()
    const bytes = await this.library.fileOf(id)
    if (!bytes) throw new Error('该素材没有保存原文件：只能查看文本内容')
    const material = this.library.get(id)
    return { bytes, mime: material.mime || 'application/octet-stream', name: material.fileName }
  }

  /** 登记一条上传或粘贴的素材。 */
  async register (body: Record<string, unknown>): Promise<CreatorMaterial> {
    await this.ensure()
    return this.library.register({
      name: typeof body.name === 'string' ? body.name : '',
      mime: typeof body.mime === 'string' ? body.mime : '',
      data: typeof body.data === 'string' ? body.data : '',
      text: typeof body.text === 'string' ? body.text : '',
      source: body.source === 'PROJECT' || body.source === 'CONTENT' ? body.source : 'UPLOAD',
      title: typeof body.title === 'string' ? body.title : '',
      note: typeof body.note === 'string' ? body.note : '',
      createdAt: typeof body.createdAt === 'string' ? body.createdAt : '',
    })
  }

  /** 手工编辑并保存素材文本。 */
  async saveText (id: number, text: string): Promise<unknown> {
    await this.ensure()
    const value = text.trim()
    if (!value) throw new Error('文案为空：请填写内容后再保存')
    return publicMaterial(await this.library.saveText(id, value, 'READY'))
  }

  /** 删除一条素材。 */
  async remove (id: number): Promise<{ removed: number }> {
    await this.ensure()
    await this.library.remove(id)
    return { removed: id }
  }

  /**
   * 从素材里读取文本：已有文本直接返回；音视频 / 图片走媒体网关识别。
   * @param id - 素材 id。
   * @returns 识别或已有的文本与状态。
   */
  async extract (id: number): Promise<unknown> {
    await this.ensure()
    const material = this.library.get(id)
    if (material.text.trim()) return { materialId: id, text: material.text, cached: true }
    const bytes = await this.library.fileOf(id)
    if (!bytes) throw new Error('该素材没有原文件：请直接粘贴文案后保存')
    const kind = material.kind === 'image' ? 'image' : material.kind === 'video' ? 'video' : material.kind === 'audio' ? 'audio' : null
    if (!kind) {
      throw new Error(`不支持自动提取「${material.fileName}」的文本：请粘贴文案，或上传音视频 / 图片`)
    }
    try {
      const text = await readMediaText(this.ctx, { name: material.fileName, bytes, kind })
      await this.library.saveText(id, text, 'READY')
      return { materialId: id, text, cached: false }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await this.library.saveText(id, '', 'FAILED', message)
      throw error
    }
  }

  /**
   * 按预设模板拆解文案。
   * @param body - `materialId` 或 `text`、`preset`、`extra` 与可选 `model`（provider::model）。
   * @returns 拆解结果与使用的模型。
   */
  async analyze (body: Record<string, unknown>): Promise<AnalyzeResult> {
    await this.ensure()
    const presetKey = typeof body.preset === 'string' ? body.preset : ''
    const preset = presetOf(presetKey)
    if (!preset) throw new Error(`未知的拆解模板「${presetKey || '空'}」：请从模板列表中选择`)
    const materialId = Math.round(Number(body.materialId) || 0)
    let text = typeof body.text === 'string' ? body.text.trim() : ''
    if (!text && materialId) {
      const material = this.library.get(materialId)
      text = material.text.trim()
      if (!text) throw new Error('该素材还没有文本：请先提取或粘贴文案')
    }
    if (!text) throw new Error('文案为空：请粘贴文案或选择一条已有文本的素材')
    const extra = typeof body.extra === 'string' ? body.extra : ''
    const prompt = renderPreset(preset, text, extra)
    const preferred = selectionOf(body.model)
    const picked = this.llm.selection(preferred)
    const result = await this.llm.complete({ system: prompt.system, user: prompt.user, maxTokens: 6000 }, preferred)
    return {
      preset: preset.key,
      presetLabel: preset.label,
      result,
      model: `${picked.provider}/${picked.model}`,
      materialId,
    }
  }

  /** 内容资产列表；`materialId` 有值时只看该素材的资产。 */
  async assets (materialId = 0): Promise<CreatorAsset[]> {
    await this.ensure()
    return this.store.snapshot().assets
      .filter(row => !materialId || row.materialId === materialId)
      .sort((left, right) => right.id - left.id)
      .map(publicAsset)
  }

  /** 把拆解结果保存为内容资产。 */
  async saveAsset (body: Record<string, unknown>): Promise<CreatorAsset> {
    await this.ensure()
    const result = typeof body.result === 'string' ? body.result.trim() : ''
    if (!result) throw new Error('拆解结果为空：请先完成拆解或编辑内容')
    const materialId = Math.round(Number(body.materialId) || 0)
    const presetKey = typeof body.preset === 'string' ? body.preset : ''
    const preset = presetOf(presetKey)
    const sourceText = typeof body.sourceText === 'string' ? body.sourceText.slice(0, 200_000) : ''
    const model = typeof body.model === 'string' ? body.model.slice(0, 200) : ''
    const title = (typeof body.title === 'string' ? body.title.trim() : '').slice(0, 120)
      || `${preset?.label ?? '拆解'} · ${nowIso().slice(0, 10)}`
    const now = nowIso()
    return this.store.mutate((db) => {
      const id = (db.counters.assets || 0) + 1
      db.counters.assets = id
      const row: CreatorAsset = {
        id,
        materialId,
        title,
        preset: preset?.key ?? presetKey,
        presetLabel: preset?.label ?? '',
        sourceText,
        result,
        model,
        createdAt: now,
        updatedAt: now,
      }
      db.assets.push(row)
      return structuredClone(row)
    })
  }

  /** 编辑已保存的内容资产（标题、正文）。 */
  async updateAsset (id: number, body: Record<string, unknown>): Promise<CreatorAsset> {
    await this.ensure()
    return this.store.mutate((db) => {
      const row = db.assets.find(item => item.id === id)
      if (!row) throw new Error('内容资产不存在：可能已被删除，请刷新列表')
      if (typeof body.title === 'string' && body.title.trim()) row.title = body.title.trim().slice(0, 120)
      if (typeof body.result === 'string') {
        const result = body.result.trim()
        if (!result) throw new Error('内容为空：请填写后再保存')
        row.result = result
      }
      row.updatedAt = nowIso()
      return structuredClone(row)
    })
  }

  /** 删除内容资产。 */
  async removeAsset (id: number): Promise<{ removed: number }> {
    await this.ensure()
    await this.store.mutate((db) => {
      db.assets = db.assets.filter(item => item.id !== id)
    })
    return { removed: id }
  }

  /**
   * 导出：返回文件内容与建议文件名，由面板触发下载。
   * @param body - `format`，以及 `assetId` 或 `text` + `title`。
   */
  async export (body: Record<string, unknown>): Promise<{ format: ExportFormat; fileName: string; content: string }> {
    await this.ensure()
    const format = normalizeFormat(body.format)
    const assetId = Math.round(Number(body.assetId) || 0)
    if (assetId) {
      const asset = this.store.snapshot().assets.find(item => item.id === assetId)
      if (!asset) throw new Error('内容资产不存在：可能已被删除，请刷新列表')
      const rendered = renderExport(format, {
        title: asset.title,
        text: asset.result,
        presetLabel: asset.presetLabel,
        createdAt: asset.createdAt,
      })
      return { format, ...rendered }
    }
    const text = typeof body.text === 'string' ? body.text : ''
    const title = typeof body.title === 'string' ? body.title : '文案'
    return { format, ...renderExport(format, { title, text }) }
  }

  /** 发布台账列表（状态 / 平台 / 关键词筛选 + 分页）。 */
  async records (query: PublishQuery = {}): Promise<unknown> {
    await this.ensure()
    return this.ledger.list(query)
  }

  /** 一条发布记录：附带关联素材与拆解结果的标题（取不到时为空，不返回正文）。 */
  async record (id: number): Promise<unknown> {
    await this.ensure()
    const row = this.ledger.get(id)
    const material = this.ledger.materialOf(row.materialId)
    const asset = this.ledger.assetOf(row.assetId)
    return {
      ...row,
      materialTitle: material?.title ?? '',
      assetTitle: asset?.title ?? '',
      assetPresetLabel: asset?.presetLabel ?? '',
    }
  }

  /** 新建发布记录。 */
  async createRecord (body: Record<string, unknown>): Promise<PublishRecord> {
    await this.ensure()
    return this.ledger.create(body)
  }

  /** 修改发布记录。 */
  async updateRecord (id: number, body: Record<string, unknown>): Promise<PublishRecord> {
    await this.ensure()
    return this.ledger.update(id, body)
  }

  /** 删除发布记录。 */
  async removeRecord (id: number): Promise<{ removed: number }> {
    await this.ensure()
    return this.ledger.remove(id)
  }

  /**
   * 由一条拆解结果保存为发布草稿。
   * @param body - `assetId`，可选 `platform`（{code,label}）与 `title`。
   * @returns 新建的草稿记录。
   */
  async draftFromAsset (body: Record<string, unknown>): Promise<PublishRecord> {
    await this.ensure()
    const assetId = Math.round(Number(body.assetId) || 0)
    if (!assetId) throw new Error('请先选择一条拆解结果')
    const asset = this.store.snapshot().assets.find(item => item.id === assetId)
    if (!asset) throw new Error('拆解结果不存在：可能已被删除，请刷新列表')
    const platform = body.platform && typeof body.platform === 'object'
      ? body.platform as { code?: unknown; label?: unknown }
      : { code: body.platform, label: '' }
    return this.ledger.draftFromAsset(
      asset,
      { code: typeof platform.code === 'string' ? platform.code : '', label: typeof platform.label === 'string' ? platform.label : '' },
      typeof body.title === 'string' ? body.title.trim() : '',
    )
  }

  /**
   * 导出台账：单条（`id`）或按筛选条件导出一批。
   * @param body - `format`（md / txt / json / csv），以及 `id` 或筛选字段 `status` / `platform` / `keyword`。
   * @returns 文件内容与建议文件名，由面板触发下载。
   */
  async exportRecords (body: Record<string, unknown>): Promise<{ format: LedgerExportFormat; fileName: string; content: string }> {
    await this.ensure()
    const format = normalizeLedgerFormat(body.format)
    const id = Math.round(Number(body.id) || 0)
    let rows: PublishRecord[]
    let scope: string
    if (id) {
      rows = [this.ledger.get(id)]
      scope = `单条记录 #${id}`
    } else {
      const query: PublishQuery = {}
      if (typeof body.status === 'string' && body.status) query.status = body.status
      if (typeof body.platform === 'string' && body.platform) query.platform = body.platform
      if (typeof body.keyword === 'string' && body.keyword.trim()) query.keyword = body.keyword.trim()
      const page = this.ledger.list({ ...query, pageSize: 50, page: 1 })
      rows = []
      // 导出全部筛选结果：按页取完，单页上限 50。
      for (let current = 1; current <= page.pages; current += 1) {
        rows.push(...this.ledger.list({ ...query, pageSize: 50, page: current }).items)
      }
      const parts = [query.status ? `状态=${statusLabel(query.status)}` : '', query.platform ? `平台=${query.platform}` : '', query.keyword ? `关键词=${query.keyword}` : ''].filter(Boolean)
      scope = parts.length ? `筛选：${parts.join('，')}` : '全部记录'
    }
    const rendered = renderLedgerExport(format, rows.map((row) => {
      const material = this.ledger.materialOf(row.materialId)
      const asset = this.ledger.assetOf(row.assetId)
      return {
        id: row.id,
        title: row.title,
        summary: row.summary,
        platform: row.platform.label,
        platformCode: row.platform.code,
        status: row.status,
        statusLabel: statusLabel(row.status),
        plannedAt: row.plannedAt,
        url: row.url,
        note: row.note,
        materialId: row.materialId,
        materialTitle: material?.title ?? '',
        assetId: row.assetId,
        assetTitle: asset?.title ?? '',
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }
    }), { scope })
    return { format, ...rendered }
  }
}
