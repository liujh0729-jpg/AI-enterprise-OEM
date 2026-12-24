import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-web'
import {
  COLLECTION_LIMITS,
  ECOM_PLATFORMS,
  FREQUENCIES,
  FREQUENCY_LABELS,
  PAGE_OBJECTS,
  PAGE_OBJECT_LABELS,
  PLATFORM_LABELS,
  PURPOSES,
  PURPOSE_LABELS,
  SOURCE_KINDS,
  SOURCE_KIND_LABELS,
  SCOPES,
  STORE_LIMITS,
  SCOPE_LABELS,
  SOCIAL_PLATFORMS,
  defaultPurposeForKind,
  isHttpUrl,
  kindsInScope,
  platformLabel,
  purposesInScope,
  resolveUrlTemplate,
  validateUrlTemplate,
} from './constants.ts'
import { buildAnalysis, clampDays } from './analysis.ts'
import {
  CONSULTING_FIELD_GROUPS,
  CONSULTING_FRAMEWORK_GROUPS,
  CONSULTING_FRAMEWORKS,
  CONSULTING_PROFILE_FIELDS,
  FDE_FIELD_GROUPS,
  FDE_PROFILE_FIELDS,
  STAGE_KEYS,
  STAGE_LABELS,
} from './contracts.generated.ts'
import { InsightCollector, type RunSummary } from './collector.ts'
import { createLlmRunner, type LlmRunner, type ModelCatalog } from './llm.ts'
import { analyzeComments } from './media-comments.ts'
import { mediaPlatformOf, type MediaApiBridge } from './media-collect.ts'
import { generateReport } from './report.ts'
import { loadSettings, normalizeSettings, pluginRoot, reportsDir, saveSettings, storeFile } from './settings.ts'
import { InsightStore } from './store.ts'
import type {
  InsightContent,
  InsightDatabase,
  InsightFrequency,
  InsightProduct,
  InsightPurpose,
  InsightReport,
  InsightRun,
  InsightScope,
  InsightSettings,
  InsightSource,
  InsightSourceKind,
  InsightSourceStatus,
  InsightSubscription,
  TextSelection,
} from './types.ts'
import { strOf } from './shared/narrow.ts'
import { TrendService } from './trend/service.ts'
import type { TrendAipddMediaGateway, TrendMediaApiBridge } from './trend/types.ts'

/** media_comments 应答里本方法读取的字段：宿主回传无类型 JSON，按读取面声明。 */
interface CommentsReply {
  dialect?: { notices?: unknown }
  cost_note?: unknown
}

const MAX_TEXT = 4000

function clean(value: unknown, max = MAX_TEXT): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function numberId(value: unknown): number {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0
}

function nullableId(value: unknown): number {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0
}

function scopeOf(value: unknown): InsightScope | null {
  return value === 'hotspot' || value === 'trend' ? value : null
}

function purposeOf(value: unknown): InsightPurpose | null {
  return PURPOSES.includes(value as InsightPurpose) ? value as InsightPurpose : null
}

function kindOf(value: unknown): InsightSourceKind | null {
  return SOURCE_KINDS.includes(value as InsightSourceKind) ? value as InsightSourceKind : null
}

function frequencyOf(value: unknown): InsightFrequency | null {
  return FREQUENCIES.includes(value as InsightFrequency) ? value as InsightFrequency : null
}

function statusOf(value: unknown, fallback: InsightSourceStatus = 'active'): InsightSourceStatus {
  return value === 'paused' || value === 'active' ? value : fallback
}

function csvEscape(value: unknown): string {
  const text = value === null || value === undefined
    ? ''
    : typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : JSON.stringify(value)
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function toCsv(rows: Array<Record<string, unknown>>, headers: string[]): string {
  return [
    headers.join(','),
    ...rows.map(row => headers.map(header => csvEscape(row[header])).join(',')),
  ].join('\n') + '\n'
}

function reportFileName(report: InsightReport): string {
  return `${String(report.id).padStart(4, '0')}-${report.scope}-${report.createdAt.slice(0, 10)}.md`
}

async function mirrorReport(report: InsightReport): Promise<void> {
  await mkdir(reportsDir(), { recursive: true })
  await writeFile(join(reportsDir(), reportFileName(report)), report.content, { mode: 0o600 })
}

export class InsightService {
  private settings: InsightSettings
  private readonly llm: LlmRunner
  private readonly collector: InsightCollector
  /** 时尚趋势分析的 AI 研判（调研 / 视觉 / 品牌 / 报告解析与对比 / 款式衍生 / 陈列策划 / 写回）。 */
  readonly trend: TrendService

  private constructor(
    private readonly ctx: Context,
    private readonly store: InsightStore,
    settings: InsightSettings,
  ) {
    this.settings = settings
    this.llm = createLlmRunner(ctx, () => this.settings)
    this.collector = new InsightCollector({
      web: ctx.web,
      llm: this.llm,
      store,
      readSettings: () => this.settings,
      media: () => (ctx.get('awbotdshMediaApi') as MediaApiBridge | undefined) ?? null,
      logger: {
        info: (message) => { ctx.logger.info(message) },
        warn: (message) => { ctx.logger.warn(message) },
      },
    })
    this.trend = new TrendService({
      store,
      llm: this.llm,
      web: ctx.web,
      aipddMedia: ctx.get('aipddMedia') as TrendAipddMediaGateway | undefined,
      mediaApi: ctx.get('awbotdshMediaApi') as TrendMediaApiBridge | undefined,
      ctx,
      modelDefaults: () => {
        try {
          const bridge = ctx.get('awbotdshPlatformModel') as { defaults?: () => Record<string, string> } | undefined
          return bridge?.defaults?.() ?? {}
        } catch {
          return {}
        }
      },
      providerModels: async () => {
        const groups: Array<{ provider: string; models: Array<{ id: string; inputModalities?: string[] }> }> = []
        for (const provider of ctx.llm.listProviders()) {
          let models: readonly { id: string; inputModalities?: readonly string[] }[] = []
          try {
            models = await ctx.llm.listModels(provider.id)
          } catch {
            models = []
          }
          groups.push({
            provider: provider.id,
            models: models.map(model => ({
              id: model.id,
              ...(model.inputModalities ? { inputModalities: [...model.inputModalities] } : {}),
            })),
          })
        }
        return groups
      },
      logger: {
        info: (message) => { ctx.logger.info(message) },
        warn: (message) => { ctx.logger.warn(message) },
      },
    })
  }

  static async create(ctx: Context): Promise<InsightService> {
    const settings = await loadSettings()
    const store = new InsightStore()
    await store.init()
    const service = new InsightService(ctx, store, settings)
    service.collector.start()
    return service
  }

  dispose(): void {
    this.collector.dispose()
  }

  getSettings(): InsightSettings {
    return structuredClone(this.settings)
  }

  /** 数据目录只用于界面展示；不返回任何密钥或内部句柄。 */
  meta(): Record<string, unknown> {
    return {
      dataDir: pluginRoot(),
      storeFile: storeFile(),
      scopes: SCOPES.map(scope => ({ key: scope, label: SCOPE_LABELS[scope], purposes: purposesInScope(scope) })),
      purposes: PURPOSES.map(purpose => ({ key: purpose, label: PURPOSE_LABELS[purpose] })),
      kinds: SOURCE_KINDS.map(kind => ({ key: kind, label: SOURCE_KIND_LABELS[kind] })),
      kindLabels: SOURCE_KIND_LABELS,
      pageObjectLabels: PAGE_OBJECT_LABELS,
      platforms: PLATFORM_LABELS,
      socialPlatforms: [...SOCIAL_PLATFORMS],
      ecomPlatforms: [...ECOM_PLATFORMS],
      pageObjects: PAGE_OBJECTS,
      frequencies: FREQUENCIES.map(frequency => ({ key: frequency, label: FREQUENCY_LABELS[frequency] })),
      stages: STAGE_KEYS.map(key => ({ key, label: STAGE_LABELS[key] ?? key })),
      limits: COLLECTION_LIMITS,
      // FDE / 企业咨询的表单字段与模型目录：面板据此渲染，字段定义只来自契约快照
      analysis: {
        fdeFields: FDE_PROFILE_FIELDS,
        fdeGroups: FDE_FIELD_GROUPS,
        consultingFields: CONSULTING_PROFILE_FIELDS,
        consultingGroups: CONSULTING_FIELD_GROUPS,
        frameworks: CONSULTING_FRAMEWORKS,
        frameworkGroups: CONSULTING_FRAMEWORK_GROUPS,
      },
    }
  }

  async models(): Promise<ModelCatalog & { selection: TextSelection | null }> {
    const catalog = await this.llm.catalog()
    return {
      ...catalog,
      selection: this.settings.parserSelection ?? catalog.defaultSelection,
    }
  }

  async updateSettings(body: Record<string, unknown>): Promise<unknown> {
    const current = this.getSettings()
    const selection = body.parserSelection === undefined
      ? current.parserSelection
      : body.parserSelection === null
        ? null
        : (() => {
          const row = body.parserSelection as Record<string, unknown>
          const provider = clean(row.provider, 200)
          const model = clean(row.model, 200)
          return provider && model ? { provider, model } : null
        })()
    const next = normalizeSettings({
      appearance: body.appearance,
      parserSelection: selection,
      collectionEnabled: body.collectionEnabled === undefined ? current.collectionEnabled : body.collectionEnabled === true,
      autoCollectEnabled: body.autoCollectEnabled === undefined ? current.autoCollectEnabled : body.autoCollectEnabled === true,
      maxItemsPerRun: body.maxItemsPerRun === undefined ? current.maxItemsPerRun : body.maxItemsPerRun,
      mediaApiEnabled: body.mediaApiEnabled === undefined ? current.mediaApiEnabled : body.mediaApiEnabled === true,
    }, current)
    this.settings = await saveSettings(next)
    return { settings: this.getSettings(), meta: this.meta(), models: await this.models() }
  }

  /**
   * 读取一条内容的公开评论并做规则式需求信号统计；不落库、不调用模型。
   * @param input - 平台、id/url、可选游标与取消信号。
   * @returns 评论统计、高赞样本、成本说明与平台方言提示。
   */
  async analyzeComments(input: {
    platform: unknown
    id?: unknown
    url?: unknown
    cursor?: unknown
    signal?: AbortSignal
  }): Promise<unknown> {
    const bridge = (this.ctx.get('awbotdshMediaApi') as MediaApiBridge | undefined) ?? null
    if (!bridge) {
      throw new Error('媒体接口不可用：请安装并启用「接口能力」插件（awbotdsh-api-link），'
        + '并在「设置 → 接口能力」确认平台已配对、开关已打开')
    }
    const code = mediaPlatformOf(strOf(input.platform))
    if (!code) throw new Error('platform 只接受 xhs / dy / wx')
    const id = strOf(input.id).trim()
    const url = strOf(input.url).trim()
    const cursor = strOf(input.cursor).trim()
    if (!id && !url) throw new Error('需要 id 或 url 才能读取评论')
    const args: Record<string, unknown> = {}
    if (id) args.id = id
    if (url) args.url = url
    if (cursor) args.cursor = cursor
    // 宿主插件回传的是无类型 JSON，这里按本方法实际读取的字段收敛一次。
    const reply = await bridge.call(
      'media_comments',
      code,
      'comments',
      args,
      undefined,
      input.signal ?? AbortSignal.timeout(90_000),
    ) as CommentsReply | null | undefined
    const signal = analyzeComments(reply)
    const dialectNotices = reply?.dialect?.notices
    const dialect = Array.isArray(dialectNotices) ? dialectNotices as string[] : []
    return {
      platform: code,
      ...signal,
      costNote: typeof reply?.cost_note === 'string' ? reply.cost_note : '',
      notices: [...signal.notices, ...dialect],
    }
  }

  private sourcesOf(db: InsightDatabase, scope: InsightScope): InsightSource[] {
    return db.sources
      .filter(source => source.scope === scope)
      .sort((left, right) => right.id - left.id)
  }

  private subscriptionsOf(db: InsightDatabase, scope: InsightScope): InsightSubscription[] {
    return db.subscriptions
      .filter(subscription => subscription.scope === scope)
      .sort((left, right) => right.id - left.id)
  }

  /** 轻量查询：只读本工具的源头，不触发分析或模型目录。 */
  listSources(scope: InsightScope): InsightSource[] {
    return this.sourcesOf(this.store.snapshot(), scope)
  }

  /** 轻量查询：只读本工具的订阅。 */
  listSubscriptions(scope: InsightScope): InsightSubscription[] {
    return this.subscriptionsOf(this.store.snapshot(), scope)
  }

  /** 共享数据层与电商情报模块读写同一份本机库。 */
  get storeHandle(): InsightStore {
    return this.store
  }

  /** 轻量查询：最近采集批次，供 Agent 排查失败与重复。 */
  listRuns(scope: InsightScope, limit = 20): InsightRun[] {
    return this.runsOf(this.store.snapshot(), scope, Math.min(200, Math.max(1, limit)))
  }

  private runsOf(db: InsightDatabase, scope: InsightScope, limit = 60): InsightRun[] {
    return db.runs
      .filter(run => run.scope === scope)
      .sort((left, right) => right.id - left.id)
      .slice(0, limit)
  }

  async state(scope: InsightScope, days = 0): Promise<unknown> {
    const db = this.store.snapshot()
    const window = days || (scope === 'hotspot' ? 7 : 30)
    let catalog: ModelCatalog | null = null
    try {
      catalog = await this.llm.catalog()
    } catch {
      catalog = null
    }
    return {
      scope,
      scopeLabel: SCOPE_LABELS[scope],
      settings: this.getSettings(),
      meta: this.meta(),
      modelCatalog: catalog,
      purposes: purposesInScope(scope),
      kinds: kindsInScope(scope),
      sources: this.sourcesOf(db, scope),
      subscriptions: this.subscriptionsOf(db, scope),
      runs: this.runsOf(db, scope),
      analysis: buildAnalysis(db, scope, window),
      reports: db.reports
        .filter(report => report.scope === scope)
        .sort((left, right) => right.id - left.id)
        .slice(0, 20)
        .map(report => ({
          id: report.id,
          title: report.title,
          periodDays: report.periodDays,
          model: report.model,
          createdAt: report.createdAt,
        })),
      counts: {
        sources: db.sources.filter(source => source.scope === scope).length,
        activeSources: db.sources.filter(source => source.scope === scope && source.status === 'active').length,
        subscriptions: db.subscriptions.filter(subscription => subscription.scope === scope).length,
        contents: db.contents.length,
        products: db.products.length,
        reports: db.reports.filter(report => report.scope === scope).length,
      },
    }
  }

  async saveSource(body: Record<string, unknown>): Promise<InsightSource> {
    const scope = scopeOf(body.scope)
    if (!scope) throw new Error('采集归属只能是 hotspot 或 trend')
    const kind = kindOf(body.kind)
    if (!kind) throw new Error('数据源类型无效')
    if (!kindsInScope(scope).includes(kind)) {
      throw new Error(kind === 'customSite' ? '自定义网站源头不属于当前工具' : `「${SOURCE_KIND_LABELS[kind]}」不能配在「${SCOPE_LABELS[scope]}」下`)
    }
    const purposeInput = body.purpose === undefined || body.purpose === '' ? null : purposeOf(body.purpose)
    if (body.purpose !== undefined && body.purpose !== '' && !purposeInput) throw new Error('采集目的无效')
    const purpose = purposeInput ?? defaultPurposeForKind(kind, scope)
    if (!purposesInScope(scope).includes(purpose)) throw new Error(`该采集目的属于「${SCOPE_LABELS[scope === 'hotspot' ? 'trend' : 'hotspot']}」，不能配在当前工具`)
    const keyword = clean(body.keyword, 200)
    const siteUrl = clean(body.siteUrl, 2000)
    const urlTemplate = clean(body.urlTemplate, 2000)
    if (siteUrl && !isHttpUrl(siteUrl)) throw new Error('站点地址必须是 http/https 网址')
    const templateError = urlTemplate ? validateUrlTemplate(urlTemplate, keyword) : null
    if (templateError) throw new Error(templateError)
    if ((kind === 'customSite' || kind === 'ecomList' || kind === 'shopPage') && !urlTemplate && !siteUrl) {
      throw new Error('这类数据源需要填写站点地址或含 {keyword} 的 URL 模板')
    }
    if ((kind === 'platformSearch' || kind === 'topic' || kind === 'creator') && !keyword && !urlTemplate) {
      throw new Error('平台页面源需要填写关键词，或改填 URL 模板')
    }
    const platform = kind === 'customSite' || kind === 'ecomList' || kind === 'shopPage'
      ? (clean(body.platform, 40) && clean(body.platform, 40) !== 'custom' ? clean(body.platform, 40) : 'custom')
      : clean(body.platform, 40) || 'unknown'
    if ((kind === 'platformSearch' || kind === 'topic' || kind === 'creator')
      && !(SOCIAL_PLATFORMS as readonly string[]).includes(platform)) {
      throw new Error('平台不在支持的社媒闭集内')
    }
    if ((kind === 'ecomList' || kind === 'shopPage') && platform !== 'custom'
      && !(ECOM_PLATFORMS as readonly string[]).includes(platform)) {
      throw new Error('电商平台不在支持闭集内')
    }
    const name = clean(body.name, 120) || keyword || platformLabel(platform) || '未命名数据源'
    const pageObject = clean(body.pageObject, 40) || (kind === 'customSite' ? 'custom' : kind === 'ecomList' ? 'list' : kind === 'shopPage' ? 'shop' : 'search')
    const note = clean(body.note, 500)
    const loginRequired = body.loginRequired === true
    const id = numberId(body.id)
    return this.store.mutate((db) => {
      const existing = id ? db.sources.find(source => source.id === id) : undefined
      if (id && !existing) throw new Error(`数据源 #${id} 不存在`)
      if (existing && existing.scope !== scope) throw new Error('不能把数据源改到另一个工具')
      // 未提交状态时沿用原状态：编辑一个已暂停的数据源不应把它悄悄启用。
      const status = body.status === undefined ? (existing?.status ?? 'active') : statusOf(body.status)
      const now = new Date().toISOString()
      if (existing) {
        Object.assign(existing, {
          name, purpose, kind, platform, keyword, urlTemplate, siteUrl, pageObject, loginRequired, status, note, updatedAt: now,
        })
        return structuredClone(existing)
      }
      const nextId = this.store.nextId(db, 'sources')
      const source: InsightSource = {
        id: nextId,
        name,
        scope,
        purpose,
        kind,
        platform,
        keyword,
        urlTemplate,
        siteUrl,
        pageObject,
        loginRequired,
        status,
        note,
        createdAt: now,
        updatedAt: now,
      }
      db.sources.push(source)
      return structuredClone(source)
    })
  }

  async removeSource(scope: InsightScope, id: number): Promise<{ removed: number; pausedSubscriptions: number }> {
    return this.store.mutate((db) => {
      const index = db.sources.findIndex(source => source.id === id && source.scope === scope)
      if (index < 0) throw new Error(`数据源 #${id} 不存在`)
      db.sources.splice(index, 1)
      let paused = 0
      for (const subscription of db.subscriptions) {
        if (subscription.scope !== scope) continue
        subscription.sourceIds = subscription.sourceIds.filter(sourceId => sourceId !== id)
        if (!subscription.sourceIds.length && subscription.status === 'active') {
          subscription.status = 'paused'
          paused += 1
        }
        subscription.updatedAt = new Date().toISOString()
      }
      return { removed: id, pausedSubscriptions: paused }
    })
  }

  async saveSubscription(body: Record<string, unknown>): Promise<InsightSubscription> {
    const scope = scopeOf(body.scope)
    if (!scope) throw new Error('订阅归属只能是 hotspot 或 trend')
    const purpose = purposeOf(body.purpose)
    if (!purpose || !purposesInScope(scope).includes(purpose)) {
      throw new Error(`订阅目的必须属于「${SCOPE_LABELS[scope]}」`)
    }
    const frequency = frequencyOf(body.frequency) ?? 'manual'
    const name = clean(body.name, 120) || `${PURPOSE_LABELS[purpose]}订阅`
    const rawIds = Array.isArray(body.sourceIds)
      ? body.sourceIds.map(value => numberId(value)).filter(value => value > 0)
      : []
    const sourceIds = [...new Set(rawIds)]
    if (!sourceIds.length) throw new Error('订阅至少要挂一个数据源')
    const id = numberId(body.id)
    return this.store.mutate((db) => {
      for (const sourceId of sourceIds) {
        const source = db.sources.find(item => item.id === sourceId)
        if (!source || source.scope !== scope) throw new Error(`数据源 #${sourceId} 不属于当前工具`)
        if (source.purpose !== purpose && source.kind !== 'customSite') {
          throw new Error(`数据源「${source.name}」的采集目的是「${PURPOSE_LABELS[source.purpose]}」，与订阅目的不一致`)
        }
      }
      const existing = id ? db.subscriptions.find(subscription => subscription.id === id) : undefined
      if (id && !existing) throw new Error(`订阅 #${id} 不存在`)
      if (existing && existing.scope !== scope) throw new Error('不能把订阅改到另一个工具')
      // 未提交状态时沿用原状态：编辑一个已暂停的订阅不应让它重新开跑。
      const status = body.status === undefined ? (existing?.status ?? 'active') : statusOf(body.status)
      const now = new Date().toISOString()
      if (existing) {
        Object.assign(existing, { name, purpose, sourceIds, frequency, status, updatedAt: now })
        return structuredClone(existing)
      }
      const nextId = this.store.nextId(db, 'subscriptions')
      const subscription: InsightSubscription = {
        id: nextId,
        name,
        scope,
        purpose,
        sourceIds,
        frequency,
        status,
        lastRunAt: null,
        createdAt: now,
        updatedAt: now,
      }
      db.subscriptions.push(subscription)
      return structuredClone(subscription)
    })
  }

  async toggleSubscription(scope: InsightScope, id: number, enabled: boolean): Promise<InsightSubscription> {
    return this.store.mutate((db) => {
      const subscription = db.subscriptions.find(item => item.id === id && item.scope === scope)
      if (!subscription) throw new Error(`订阅 #${id} 不存在`)
      // 没有数据源的订阅不能启用：否则每轮都空跑，且与 removeSource 的自动暂停互相打架。
      if (enabled && !subscription.sourceIds.length) throw new Error(`订阅 #${id} 没有数据源，请先添加数据源再启用`)
      subscription.status = enabled ? 'active' : 'paused'
      subscription.updatedAt = new Date().toISOString()
      return structuredClone(subscription)
    })
  }

  async removeSubscription(scope: InsightScope, id: number): Promise<{ removed: number }> {
    return this.store.mutate((db) => {
      const index = db.subscriptions.findIndex(item => item.id === id && item.scope === scope)
      if (index < 0) throw new Error(`订阅 #${id} 不存在`)
      db.subscriptions.splice(index, 1)
      return { removed: id }
    })
  }

  async collectNow(scope: InsightScope, sourceId?: number, subscriptionId?: number, signal?: AbortSignal): Promise<unknown> {
    return this.collector.collectNow({ scope, sourceId, subscriptionId, signal })
  }

  async importText(scope: InsightScope, body: Record<string, unknown>): Promise<RunSummary> {
    return this.collector.importText({
      scope,
      text: clean(body.content, 1_000_000),
      format: clean(body.format, 20) || 'auto',
      sourceId: nullableId(body.sourceId) || undefined,
      purpose: purposeOf(body.purpose) ?? undefined,
    })
  }

  async importUrl(scope: InsightScope, body: Record<string, unknown>, signal?: AbortSignal): Promise<RunSummary> {
    const url = clean(body.url, 2000)
    if (!isHttpUrl(url)) throw new Error('请输入 http/https 的公开页面链接')
    return this.collector.importUrl({
      scope,
      url,
      sourceId: nullableId(body.sourceId) || undefined,
      purpose: purposeOf(body.purpose) ?? undefined,
      signal,
    })
  }

  listItems(scope: InsightScope, query: Record<string, unknown>): unknown {
    const db = this.store.snapshot()
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 50))
    const offset = Math.max(0, Number(query.offset) || 0)
    const search = clean(query.search, 120).toLowerCase()
    const sourceId = nullableId(query.sourceId)
    const runId = nullableId(query.runId)
    const matchContent = (item: InsightContent): boolean =>
      (!sourceId || item.sourceId === sourceId)
      && (!runId || item.runId === runId)
      && (!search || [item.title, item.summary, item.author, item.keywords.join(' '), item.tags.join(' ')]
        .some(value => value.toLowerCase().includes(search)))
    const matchProduct = (item: InsightProduct): boolean =>
      (!sourceId || item.sourceId === sourceId)
      && (!runId || item.runId === runId)
      && (!search || [item.title, item.shop, item.elementTags.join(' '), item.colors.join(' ')]
        .some(value => value.toLowerCase().includes(search)))
    const sourceNames = new Map(db.sources.map(source => [source.id, source.name]))
    if (scope === 'hotspot') {
      const matched = db.contents.filter(matchContent).sort((left, right) => right.id - left.id)
      return {
        kind: 'content',
        total: matched.length,
        items: matched.slice(offset, offset + limit).map(item => ({
          ...item,
          sourceName: sourceNames.get(item.sourceId) ?? '手动导入',
        })),
      }
    }
    const matched = db.products.filter(matchProduct).sort((left, right) => right.id - left.id)
    return {
      kind: 'product',
      total: matched.length,
      items: matched.slice(offset, offset + limit).map(item => ({
        ...item,
        sourceName: sourceNames.get(item.sourceId) ?? '手动导入',
      })),
    }
  }

  analysis(scope: InsightScope, days = 0, now = Date.now()): unknown {
    const db = this.store.snapshot()
    const window = days || (scope === 'hotspot' ? 7 : 30)
    return buildAnalysis(db, scope, window, now)
  }

  hotspotDetail(scope: InsightScope, name: string, days = 7): unknown {
    if (scope !== 'hotspot') throw new Error('热点详情只属于全域内容热点分析')
    const db = this.store.snapshot()
    // 0/NaN 表示未指定窗口：与 state/analysis 的 `days || 默认` 一致，不能落到 clampDays 的下限 1 天。
    const analysis = buildAnalysis(db, 'hotspot', clampDays(Number(days) || 7, 7))
    const hotspot = analysis.hotspots.find(item => item.name === name)
    if (!hotspot) throw new Error(`热点「${name}」不存在或已超出统计窗口`)
    return hotspot
  }

  async generateReport(scope: InsightScope, body: Record<string, unknown>, signal?: AbortSignal): Promise<InsightReport> {
    // 0/缺省表示未指定窗口：与 state/analysis 一样回落到该工具的默认天数，而不是被钳到 1 天。
    const fallback = scope === 'hotspot' ? 7 : 30
    const days = clampDays(Number(body.days) || fallback, fallback)
    const db = this.store.snapshot()
    const analysis = buildAnalysis(db, scope, days)
    const selection = body.parserSelection
      ? (() => {
        const row = body.parserSelection as Record<string, unknown>
        const provider = clean(row.provider, 200)
        const model = clean(row.model, 200)
        return provider && model ? { provider, model } : null
      })()
      : null
    const result = await generateReport({ analysis, llm: this.llm, selection, signal })
    const report = await this.store.mutate((mut) => {
      const id = this.store.nextId(mut, 'reports')
      const record: InsightReport = {
        id,
        scope,
        title: result.title,
        periodDays: days,
        content: result.content,
        model: result.model,
        createdAt: new Date().toISOString(),
      }
      mut.reports.push(record)
      if (mut.reports.length > STORE_LIMITS.reports) {
        mut.reports.splice(0, mut.reports.length - STORE_LIMITS.reports)
      }
      return structuredClone(record)
    })
    try {
      await mirrorReport(report)
    } catch (error) {
      // 报告本体已在本地库；文件镜像失败不影响页面读取
      void error
    }
    return report
  }

  listReports(scope: InsightScope): Array<Omit<InsightReport, 'content'>> {
    const db = this.store.snapshot()
    return db.reports
      .filter(report => report.scope === scope)
      .sort((left, right) => right.id - left.id)
      .map(report => ({
        id: report.id,
        scope: report.scope,
        title: report.title,
        periodDays: report.periodDays,
        model: report.model,
        createdAt: report.createdAt,
      }))
  }

  getReport(id: number): InsightReport {
    const db = this.store.snapshot()
    const report = db.reports.find(item => item.id === id)
    if (!report) throw new Error(`报告 #${id} 不存在`)
    return report
  }

  exportData(scope: InsightScope, format: string): { filename: string; type: string; body: string } {
    const db = this.store.snapshot()
    if (format === 'csv') {
      if (scope === 'hotspot') {
        const headers = ['id', 'title', 'url', 'platform', 'author', 'summary', 'keywords', 'tags', 'sentiment', 'likes', 'comments', 'shares', 'views', 'publishedAt', 'collectedAt', 'sourceId', 'runId']
        const rows = db.contents.map(item => ({ ...item, keywords: item.keywords.join('|'), tags: item.tags.join('|') }))
        return {
          filename: 'insight-hotspot-contents.csv',
          type: 'text/csv; charset=utf-8',
          body: '\uFEFF' + toCsv(rows, headers),
        }
      }
      const headers = ['id', 'title', 'url', 'platform', 'shop', 'price', 'sales', 'reviews', 'elementTags', 'colors', 'imageUrl', 'listedAt', 'collectedAt', 'sourceId', 'runId']
      const rows = db.products.map(item => ({ ...item, elementTags: item.elementTags.join('|'), colors: item.colors.join('|') }))
      return {
        filename: 'insight-trend-products.csv',
        type: 'text/csv; charset=utf-8',
        body: '\uFEFF' + toCsv(rows, headers),
      }
    }
    return {
      filename: scope === 'hotspot' ? 'insight-hotspot-contents.json' : 'insight-trend-products.json',
      type: 'application/json; charset=utf-8',
      body: JSON.stringify(scope === 'hotspot' ? db.contents : db.products, null, 2),
    }
  }

  /** Agent 工具的一站式摘要：先给结论，再给下一步可用动作。 */
  overview(scope: InsightScope, days = 0): unknown {
    const db = this.store.snapshot()
    const window = days || (scope === 'hotspot' ? 7 : 30)
    const analysis = buildAnalysis(db, scope, window)
    return {
      scope,
      scopeLabel: SCOPE_LABELS[scope],
      days: window,
      counts: {
        sources: db.sources.filter(source => source.scope === scope).length,
        activeSources: db.sources.filter(source => source.scope === scope && source.status === 'active').length,
        subscriptions: db.subscriptions.filter(subscription => subscription.scope === scope).length,
        contents: db.contents.length,
        products: db.products.length,
      },
      sources: this.sourcesOf(db, scope).map(source => ({
        id: source.id,
        name: source.name,
        status: source.status,
        purpose: source.purpose,
        kind: source.kind,
        platform: source.platform,
        keyword: source.keyword,
        url: source.urlTemplate || source.siteUrl,
      })),
      subscriptions: this.subscriptionsOf(db, scope).map(subscription => ({
        id: subscription.id,
        name: subscription.name,
        status: subscription.status,
        frequency: subscription.frequency,
        lastRunAt: subscription.lastRunAt,
        sourceIds: subscription.sourceIds,
      })),
      recentRuns: this.runsOf(db, scope, 5).map(run => ({
        id: run.id,
        status: run.status,
        inserted: run.inserted,
        error: run.error,
        startedAt: run.startedAt,
      })),
      hotspots: analysis.hotspots.slice(0, 8),
      elements: analysis.elements.slice(0, 8),
      colors: analysis.colors.slice(0, 6),
      priceBands: analysis.priceBands.filter(band => band.count > 0),
      quadrant: analysis.quadrant.slice(0, 8),
      newContent24h: analysis.newContent24h,
      avgPrice: analysis.avgPrice,
    }
  }

  resolveExportUrl(source: InsightSource): string {
    const template = source.urlTemplate.trim() || source.siteUrl.trim()
    return template ? resolveUrlTemplate(template, source.keyword) : ''
  }
}
