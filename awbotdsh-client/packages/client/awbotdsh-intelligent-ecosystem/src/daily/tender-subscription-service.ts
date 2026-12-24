/**
 * 标讯订阅与商机日报：保存订阅条件（关键词 / 地区 / 时间窗 / 数据源），
 * 每次按条件检索并去重，生成可读的商机清单；可选挂到平台的定时任务自动推送。
 * 订阅存 <DSH_HOME>/awbotdsh-ecosystem/tender-subscriptions.json，检索复用 TenderService。
 */
import { join } from 'node:path'
import { pluginRoot } from '../settings.ts'
import { JsonDatabase } from '../shared/json-database.ts'
import type { TenderRow, TenderSource } from './types.ts'

export interface TenderSubscription {
  id: number
  name: string
  keyword: string
  region: string
  /** 只看最近 N 天发布的公告；0 表示不限。 */
  days: number
  /** 数据源 key；空表示调用方传入默认源。 */
  sources: string[]
  /** 金额下限（万元）；0 表示不限。 */
  minBudget: number
  /** 挂到平台定时任务的 cron（5 段）；空表示不自动跑。 */
  cron: string
  enabled: boolean
  /** 已挂在平台定时任务上的任务 id；空表示未挂。 */
  jobId: string
  lastRunAt: string
  lastCount: number
  createdAt: string
  updatedAt: string
}

interface SubscriptionDb {
  version: 1
  nextId: number
  items: TenderSubscription[]
}

const MAX_ITEMS = 100

function subscriptionFile(): string {
  return join(pluginRoot(), 'tender-subscriptions.json')
}

function text(value: unknown, max = 200): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function num(value: unknown): number {
  const parsed = Math.floor(Number(value) || 0)
  return parsed > 0 ? parsed : 0
}

function normalize(item: unknown): TenderSubscription | null {
  if (!item || typeof item !== 'object') return null
  const row = item as Record<string, unknown>
  const id = num(row.id)
  if (!id) return null
  return {
    id,
    name: text(row.name) || `订阅 ${id}`,
    keyword: text(row.keyword, 120),
    region: text(row.region, 80),
    days: num(row.days),
    sources: Array.isArray(row.sources) ? row.sources.filter((key): key is string => typeof key === 'string').slice(0, 20) : [],
    minBudget: num(row.minBudget),
    cron: text(row.cron, 120),
    enabled: row.enabled !== false,
    jobId: text(row.jobId, 120),
    lastRunAt: text(row.lastRunAt, 40),
    lastCount: num(row.lastCount),
    createdAt: text(row.createdAt, 40),
    updatedAt: text(row.updatedAt, 40),
  }
}

function normalizeDb(raw: unknown): SubscriptionDb {
  const input = raw && typeof raw === 'object' ? raw as Partial<SubscriptionDb> : {}
  const items = Array.isArray(input.items) ? input.items.map(normalize).filter((item): item is TenderSubscription => Boolean(item)) : []
  return { version: 1, nextId: Math.max(num(input.nextId) || 1, ...items.map(item => item.id + 1)), items }
}

export interface SubscriptionDeps {
  /** 按条件检索：复用 TenderService.search，由调用方决定数据源。 */
  search(query: { keyword: string; region: string; days: number; sources: TenderSource[] }, signal?: AbortSignal): Promise<{ rows: TenderRow[]; warnings: string[] }>
  /** 解析数据源 key；未知 key 抛错。 */
  resolveSources(keys: string[]): Promise<TenderSource[]>
  /** 平台定时任务（可选）：创建/更新/删除定时任务。 */
  schedule?: {
    upsert(input: { id?: string; name: string; cron: string; payload: Record<string, unknown> }): Promise<{ id: string }>
    remove(id: string): Promise<unknown>
  }
}

export interface BriefingResult {
  subscription: TenderSubscription
  rows: TenderRow[]
  warnings: string[]
  /** 一页式清单（Markdown）。 */
  briefing: string
  generatedAt: string
}

export class TenderSubscriptionService {
  private readonly db: JsonDatabase<SubscriptionDb>

  constructor(private readonly deps: SubscriptionDeps, file: string = subscriptionFile()) {
    this.db = new JsonDatabase<SubscriptionDb>({
      file,
      label: '标讯订阅库',
      empty: () => ({ version: 1, nextId: 1, items: [] }),
      normalize: normalizeDb,
      cap: db => {
        if (db.items.length > MAX_ITEMS) db.items.splice(0, db.items.length - MAX_ITEMS)
      },
    })
  }

  init(): Promise<void> {
    return this.db.init()
  }

  list(): TenderSubscription[] {
    return this.db.get().items.map(item => ({ ...item })).sort((a, b) => b.id - a.id)
  }

  get(id: number): TenderSubscription {
    const found = this.db.get().items.find(item => item.id === id)
    if (!found) throw new Error(`标讯订阅 #${id} 不存在`)
    return { ...found }
  }

  async save(input: Record<string, unknown>): Promise<TenderSubscription> {
    const keyword = text(input.keyword, 120)
    if (!keyword) throw new Error('订阅需要关键词')
    const sources = Array.isArray(input.sources)
      ? input.sources.map(item => text(item, 60)).filter(Boolean)
      : this.get(num(input.id)).sources
    // 先校验数据源，避免保存一个永远查不到的订阅。
    if (sources.length) await this.deps.resolveSources(sources)
    const cron = text(input.cron, 120)
    return this.db.mutate((db) => {
      const id = num(input.id)
      const now = new Date().toISOString()
      const existing = id ? db.items.find(item => item.id === id) : undefined
      const next: TenderSubscription = {
        id: existing ? existing.id : db.nextId++,
        name: text(input.name) || keyword,
        keyword,
        region: text(input.region, 80),
        days: num(input.days),
        sources,
        minBudget: num(input.minBudget),
        cron,
        enabled: input.enabled !== undefined ? input.enabled !== false : (existing?.enabled ?? true),
        jobId: existing?.jobId ?? '',
        lastRunAt: existing?.lastRunAt ?? '',
        lastCount: existing?.lastCount ?? 0,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      }
      if (existing) Object.assign(existing, next)
      else db.items.push(next)
      return { ...next }
    })
  }

  /** 删除订阅；已挂的定时任务一并清理，避免留下孤儿任务。 */
  async remove(id: number): Promise<{ id: number; removed: true; jobRemoved: boolean }> {
    const jobId = this.get(id).jobId
    const result = await this.db.mutate((db) => {
      const index = db.items.findIndex(item => item.id === id)
      if (index < 0) throw new Error(`标讯订阅 #${id} 不存在`)
      db.items.splice(index, 1)
      return { id, removed: true as const }
    })
    let jobRemoved = false
    if (jobId && this.deps.schedule) {
      await this.deps.schedule.remove(jobId).then(() => { jobRemoved = true }, () => undefined)
    }
    return { ...result, jobRemoved }
  }

  /** 按订阅条件检索并生成一页式商机清单；同时记录最近运行时间与条数。 */
  async run(id: number, signal?: AbortSignal): Promise<BriefingResult> {
    const subscription = this.get(id)
    if (!subscription.enabled) throw new Error('该订阅已停用')
    const sources = subscription.sources.length ? await this.deps.resolveSources(subscription.sources) : []
    const result = await this.deps.search({
      keyword: subscription.keyword,
      region: subscription.region,
      days: subscription.days,
      sources,
    }, signal)
    const rows = subscription.minBudget
      ? result.rows.filter(row => row.budget === null || row.budget >= subscription.minBudget)
      : result.rows
    const generatedAt = new Date().toISOString()
    const briefing = renderBriefing(subscription, rows, generatedAt)
    await this.db.mutate((db) => {
      const target = db.items.find(item => item.id === id)
      if (target) {
        target.lastRunAt = generatedAt
        target.lastCount = rows.length
      }
    })
    return { subscription, rows, warnings: result.warnings, briefing, generatedAt }
  }

  /** 把订阅挂到平台定时任务（需配置 cron）；重复挂会更新同一个任务，任务 id 存回订阅。 */
  async schedule(id: number): Promise<{ id: number; jobId: string }> {
    const subscription = this.get(id)
    if (!subscription.cron) throw new Error('请先填写 cron 表达式（如 0 9 * * *）')
    if (!this.deps.schedule) throw new Error('当前环境没有可用的定时任务服务')
    const job = await this.deps.schedule.upsert({
      ...(subscription.jobId ? { id: subscription.jobId } : {}),
      name: `标讯日报：${subscription.name}`,
      cron: subscription.cron,
      payload: { kind: 'tender-subscription', subscriptionId: id },
    })
    await this.db.mutate((db) => {
      const target = db.items.find(item => item.id === id)
      if (target) target.jobId = job.id
    })
    return { id, jobId: job.id }
  }
}

/** 一页式商机清单：先摘要，再按预算降序列出，并标注来源。 */
export function renderBriefing(subscription: TenderSubscription, rows: TenderRow[], generatedAt: string): string {
  const day = generatedAt.slice(0, 10)
  if (!rows.length) {
    return [`# 商机日报 · ${subscription.name}`, '', `- 日期：${day}`, `- 关键词：${subscription.keyword}${subscription.region ? `｜地区：${subscription.region}` : ''}`, '', '本期没有新商机。'].join('\n')
  }
  const withBudget = rows.filter(row => row.budget !== null)
  const total = withBudget.reduce((sum, row) => sum + (row.budget ?? 0), 0)
  const lines = [...rows]
    .sort((a, b) => (b.budget ?? -1) - (a.budget ?? -1))
    .slice(0, 50)
    .map((row, index) => [
      `${index + 1}. ${row.projectName}`,
      `   - ${row.purchaser || '采购人未知'}${row.region ? `｜${row.region}` : ''}${row.budget === null ? '' : `｜预算 ${row.budget} 万元`}${row.deadline ? `｜截止 ${row.deadline}` : ''}`,
      row.sourceUrl ? `   - 来源：${row.sourceName} ${row.sourceUrl}` : `   - 来源：${row.sourceName}`,
    ].join('\n'))
  return [
    `# 商机日报 · ${subscription.name}`,
    '',
    `- 日期：${day}`,
    `- 关键词：${subscription.keyword}${subscription.region ? `｜地区：${subscription.region}` : ''}${subscription.days ? `｜近 ${subscription.days} 天` : ''}`,
    `- 条目：${rows.length} 条｜有预算 ${withBudget.length} 条｜合计约 ${Math.round(total * 100) / 100} 万元`,
    '',
    ...lines,
  ].join('\n')
}
