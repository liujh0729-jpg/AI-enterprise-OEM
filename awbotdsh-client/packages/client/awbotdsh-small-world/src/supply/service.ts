import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { SupplyError, SupplyKeyRequiredError } from './errors.ts'
import { describeSupplyKey, platformBaseUrl, resolveSupplyKey } from './key.ts'
import { SupplyMcp } from './mcp.ts'
import { marketCategories, marketDetail, marketListings } from './rest.ts'
import { socialProfile, type MediaApiBridge } from './social.ts'
import { pluginRoot, SupplyStore } from './store.ts'
import {
  candidatesOf,
  itemsOf,
  listingIdOf,
  listingOf,
  matchRunIdOf,
  normalizeDemandDraft,
  normalizeSupplyDraft,
  pageOf,
  statusOf,
  text,
} from './normalize.ts'
import type {
  DemandRecord,
  DemandDraftInput,
  Direction,
  MarketPage,
  PluginStatus,
  SupplierCandidate,
  SupplyDraftInput,
} from './types.ts'

function newIdempotencyKey (prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '')}`
}

/** 平台工具结果常是 `{ code, data }` 信封；展示层只取内层业务数据。 */
function inner (value: Record<string, unknown>): Record<string, unknown> {
  const data = value.data
  return data && typeof data === 'object' && !Array.isArray(data)
    ? data as Record<string, unknown>
    : value
}

function directionOf (value: unknown): Direction {
  return value === 'SUPPLY' ? 'SUPPLY' : 'DEMAND'
}

function positiveInt (value: unknown, fallback: number, max: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(max, Math.floor(parsed)) : fallback
}

/** 供需服务：所有平台调用都先过 AIPDD Key 门槛；公开读取走 REST，写操作走 MCP。 */
export class SupplyService {
  private constructor (
    private readonly ctx: Context,
    private readonly store: SupplyStore,
  ) {}

  static async create (ctx: Context): Promise<SupplyService> {
    const store = new SupplyStore()
    await store.init()
    return new SupplyService(ctx, store)
  }

  dispose (): void {
    /* 无后台定时器；保留生命周期钩子供宿主卸载使用 */
  }

  /** 插件外观偏好：follow 跟随客户端，或强制 light / dark。 */
  async appearance (): Promise<'follow' | 'light' | 'dark'> {
    try {
      const raw = JSON.parse(await readFile(join(pluginRoot(), 'preferences.json'), 'utf8')) as { appearance?: unknown }
      return raw.appearance === 'light' || raw.appearance === 'dark' ? raw.appearance : 'follow'
    } catch {
      return 'follow'
    }
  }

  async setAppearance (value: unknown): Promise<'follow' | 'light' | 'dark'> {
    const appearance = value === 'light' || value === 'dark' ? value : 'follow'
    await mkdir(pluginRoot(), { recursive: true })
    await writeFile(join(pluginRoot(), 'preferences.json'), `${JSON.stringify({ appearance }, null, 2)}\n`, 'utf8')
    return appearance
  }

  async status (): Promise<PluginStatus> {
    const key = await describeSupplyKey(this.ctx)
    let baseUrl = ''
    try {
      baseUrl = platformBaseUrl()
    } catch {
      baseUrl = ''
    }
    return {
      configured: key.configured,
      maskedKey: key.masked,
      source: key.source,
      baseUrl,
      keySharedWith: 'AIPDD API Key',
      appearance: await this.appearance(),
    }
  }

  /**
   * 社交核验：只核验用户显式给出的平台账号 ID，读取公开作品汇总活跃度。
   * @param input - 平台与账号 ID。
   * @returns 账号主页、近期作品数、互动合计与样本；不按名称猜身份。
   */
  async socialProfile (input: { platform: unknown; accountId: unknown; signal?: AbortSignal }): Promise<unknown> {
    return socialProfile(this.ctx.get('awbotdshMediaApi') as MediaApiBridge | undefined, input)
  }

  /**
   * 类目树：优先走 MCP 工具；MCP 权限服务不可用时退回平台 REST 类目接口，
   * 保证市场筛选在写通道故障时仍然可用。
   */
  async categories (direction: unknown): Promise<unknown> {
    const dir = directionOf(direction)
    try {
      const result = await this.call('list_categories', { direction: dir })
      return inner(result.data)
    } catch (error) {
      if (error instanceof SupplyKeyRequiredError) throw error
      const key = await resolveSupplyKey(this.ctx)
      return { categories: await marketCategories(key, dir) }
    }
  }

  async market (query: Record<string, unknown>): Promise<MarketPage> {
    const key = await resolveSupplyKey(this.ctx)
    const payload = await marketListings(key, {
      direction: directionOf(query.direction),
      keyword: text(query.keyword, 200),
      province: text(query.province, 80),
      city: text(query.city, 80),
      category: text(query.category, 80),
      page: positiveInt(query.page, 1, 1000),
      pageSize: positiveInt(query.pageSize, 12, 50),
    })
    return pageOf(payload)
  }

  async marketDetail (listingId: unknown): Promise<unknown> {
    const id = text(listingId, 160)
    if (!id) throw new SupplyError('缺少挂单标识', 'VALIDATION', 400)
    const key = await resolveSupplyKey(this.ctx)
    const payload = await marketDetail(key, id)
    return { listing: listingOf(payload), raw: payload }
  }

  records (): DemandRecord[] {
    return this.store.demands()
  }

  async createDemand (input: DemandDraftInput): Promise<{ listingId: string; record: DemandRecord }> {
    const normalized = normalizeDemandDraft(input)
    const result = await this.call('create_demand_draft', {
      idempotencyKey: newIdempotencyKey('dm'),
      draft: normalized.draft,
    }, true)
    const listingId = listingIdOf(result.data)
    const now = new Date().toISOString()
    const record: DemandRecord = {
      listingId,
      matchRunId: '',
      title: normalized.title,
      subcategoryId: normalized.subcategoryId,
      status: 'DRAFT',
      createdAt: now,
      updatedAt: now,
    }
    await this.store.upsertDemand(record)
    return { listingId, record }
  }

  async discover (listingId: unknown): Promise<{ listingId: string; candidates: SupplierCandidate[] }> {
    const id = text(listingId, 160)
    if (!id) throw new SupplyError('缺少需求标识', 'VALIDATION', 400)
    const result = await this.call('discover_suppliers_for_demand', { listingId: id })
    return { listingId: id, candidates: candidatesOf(result.data) }
  }

  /** 发布需求并创建匹配批次；同一需求复用同一把幂等键。 */
  async startMatch (listingId: unknown, selected: unknown): Promise<{ listingId: string; matchRunId: string; status: string }> {
    const id = text(listingId, 160)
    const ids = Array.isArray(selected)
      ? [...new Set(selected.map(item => text(item, 160)).filter(Boolean))].slice(0, 10)
      : []
    if (!id) throw new SupplyError('缺少需求标识', 'VALIDATION', 400)
    if (!ids.length) throw new SupplyError('请至少选择一个候选服务商', 'VALIDATION', 400)
    const key = await this.store.idempotencyKey(`start:${id}`, () => newIdempotencyKey('sm'))
    const result = await this.call('start_match', {
      listingId: id,
      selectedServiceListingIds: ids,
      idempotencyKey: key,
    }, true)
    const matchRunId = matchRunIdOf(result.data)
    const status = statusOf(result.data, 'ONLINE')
    const existing = this.store.findDemand(id)
    if (existing) {
      await this.store.patchDemand(id, { matchRunId, status, updatedAt: new Date().toISOString() })
    } else {
      const now = new Date().toISOString()
      await this.store.upsertDemand({
        listingId: id,
        matchRunId,
        title: '',
        subcategoryId: '',
        status,
        createdAt: now,
        updatedAt: now,
      })
    }
    return { listingId: id, matchRunId, status }
  }

  async matchStatus (matchRunId: unknown): Promise<unknown> {
    const id = text(matchRunId, 160)
    if (!id) throw new SupplyError('缺少匹配批次号', 'VALIDATION', 400)
    const result = await this.call('get_match_status', { matchRunId: id })
    return { ...inner(result.data), candidates: candidatesOf(result.data) }
  }

  async createSupply (input: SupplyDraftInput): Promise<{ listingId: string; title: string }> {
    const normalized = normalizeSupplyDraft(input)
    const result = await this.call('create_supply_draft', {
      idempotencyKey: newIdempotencyKey('sp'),
      draft: normalized.draft,
    }, true)
    return { listingId: listingIdOf(result.data), title: normalized.title }
  }

  async publishSupply (listingId: unknown): Promise<{ listingId: string; status: string }> {
    const id = text(listingId, 160)
    if (!id) throw new SupplyError('缺少服务标识', 'VALIDATION', 400)
    const key = await this.store.idempotencyKey(`publish:${id}`, () => newIdempotencyKey('ps'))
    const result = await this.call('publish_supply', { listingId: id, idempotencyKey: key }, true)
    return { listingId: id, status: statusOf(result.data, 'ONLINE') }
  }

  async mySupplies (query: Record<string, unknown>): Promise<unknown> {
    const status = query.status === 'draft' || query.status === 'published' ? query.status : undefined
    const result = await this.call('list_my_supplies', {
      ...status === undefined ? {} : { status },
      cursor: text(query.cursor, 512) || undefined,
      pageSize: positiveInt(query.pageSize, 12, 50),
    })
    return itemsOf(result.data)
  }

  async conversations (query: Record<string, unknown>): Promise<unknown> {
    const matchRunId = text(query.matchRunId, 160)
    const result = await this.call('list_conversations', {
      ...matchRunId ? { matchRunId } : {},
      cursor: text(query.cursor, 512) || undefined,
      pageSize: positiveInt(query.pageSize, 12, 50),
    })
    return itemsOf(result.data)
  }

  async conversation (conversationId: unknown): Promise<unknown> {
    const id = text(conversationId, 160)
    if (!id) throw new SupplyError('缺少会话标识', 'VALIDATION', 400)
    const result = await this.call('get_conversation', { conversationId: id })
    return inner(result.data)
  }

  /** 外部写：只发送用户/模型明确给出的原文，不自动生成并群发。 */
  async reply (conversationId: unknown, content: unknown): Promise<unknown> {
    const id = text(conversationId, 160)
    const body = text(content, 20_000)
    if (!id) throw new SupplyError('缺少会话标识', 'VALIDATION', 400)
    if (!body) throw new SupplyError('请填写回复内容', 'VALIDATION', 400)
    const result = await this.call('reply_conversation', {
      conversationId: id,
      content: body,
      idempotencyKey: newIdempotencyKey('rp'),
    }, true)
    return inner(result.data)
  }

  async preview (matchRunId: unknown, previewVersion?: unknown): Promise<unknown> {
    const id = text(matchRunId, 160)
    if (!id) throw new SupplyError('缺少匹配批次号', 'VALIDATION', 400)
    const version = Number(previewVersion)
    const result = await this.call('get_communication_preview', {
      matchRunId: id,
      ...(Number.isFinite(version) && version > 0 ? { previewVersion: version } : {}),
      locale: 'zh-CN',
    })
    return inner(result.data)
  }

  async createPreview (matchRunId: unknown): Promise<unknown> {
    const id = text(matchRunId, 160)
    if (!id) throw new SupplyError('缺少匹配批次号', 'VALIDATION', 400)
    const result = await this.call('create_communication_preview', {
      matchRunId: id,
      idempotencyKey: newIdempotencyKey('pv'),
      locale: 'zh-CN',
    }, true)
    return inner(result.data)
  }

  async confirmPreview (matchRunId: unknown, previewVersion: unknown): Promise<unknown> {
    const id = text(matchRunId, 160)
    const version = Number(previewVersion)
    if (!id) throw new SupplyError('缺少匹配批次号', 'VALIDATION', 400)
    if (!Number.isFinite(version) || version < 1) throw new SupplyError('缺少预览版本号', 'VALIDATION', 400)
    const key = await this.store.idempotencyKey(`preview:${id}:${version}`, () => newIdempotencyKey('pc'))
    const result = await this.call('confirm_communication_preview', {
      matchRunId: id,
      previewVersion: version,
      idempotencyKey: key,
    }, true)
    return inner(result.data)
  }

  async talents (query: Record<string, unknown>): Promise<unknown> {
    const result = await this.call('search_talent', {
      keyword: text(query.keyword, 200) || undefined,
      province: text(query.province, 80) || undefined,
      city: text(query.city, 80) || undefined,
      cursor: text(query.cursor, 512) || undefined,
      pageSize: positiveInt(query.pageSize, 12, 50),
      locale: 'zh-CN',
    })
    return itemsOf(result.data)
  }

  private async call (
    tool: string,
    args: Record<string, unknown>,
    write = false,
  ): Promise<{ data: Record<string, unknown>; text: string }> {
    const key = await resolveSupplyKey(this.ctx)
    const client = new SupplyMcp(key)
    return client.callTool(tool, args, write)
  }
}

export { SupplyKeyRequiredError }
