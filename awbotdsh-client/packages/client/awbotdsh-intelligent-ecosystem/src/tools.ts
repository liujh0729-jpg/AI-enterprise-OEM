import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { InsightScope } from './types.ts'
import type { InsightService } from './service.ts'

function json(value: unknown): string {
  const raw = JSON.stringify(value)
  return raw.replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

/** 工具输出必须是可无损 JSON 化的值；内部服务返回 unknown，这里统一收口。 */
function jsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

const output = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: json(value) }],
}

function scopeOf(value: unknown): InsightScope {
  return value === 'trend' ? 'trend' : 'hotspot'
}

function idOf(value: unknown): number | undefined {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
}

function idsOf(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map(item => Number(item)).filter(item => Number.isInteger(item) && item > 0))]
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 智慧分析的 Agent 工具面：先查现状，再配数据源/订阅、采集或导入，最后出热点/趋势与快报。
 * 所有读写都在本机数据目录，不访问企业平台；网页采集只使用宿主已配置的搜索/抓取能力。
 */
export function insightTools(service: InsightService): ToolDefinition[] {
  return [
    defineTool({
      name: 'intelligent_work_overview',
      description: '查看智慧分析当前状态：数据源、订阅、最近采集批次与热点/趋势摘要。中文：先调用它了解本机已有哪些采集配置和数据；没有数据时再决定配数据源或手动导入。英文：Show local insight sources, subscriptions, recent runs, and hotspot/trend summaries before collecting or reporting.',
      parameters: {
        scope: { type: 'string' as const, enum: ['hotspot', 'trend'], description: 'hotspot=全域内容热点分析；trend=流行趋势分析。默认 hotspot。' },
        days: { type: 'number' as const, description: '统计窗口天数；热点默认 7，趋势默认 30。' },
      },
      output,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.overview(scopeOf(args.scope), Number(args.days) || 0)),
    }),
    defineTool({
      name: 'intelligent_work_list_sources',
      description: '列出当前工具的数据源（采集对象）。中文：查看已有源头、目的、平台、关键词与 URL 模板。英文：List configured collection sources for the hotspot or trend tool.',
      parameters: {
        scope: { type: 'string' as const, enum: ['hotspot', 'trend'], description: '工具归属，默认 hotspot。' },
      },
      output,
      execute: (args: Record<string, unknown>) => Promise.resolve(jsonValue(service.listSources(scopeOf(args.scope)))),
    }),
    defineTool({
      name: 'intelligent_work_save_source',
      description: '新增或修改数据源。中文：必须声明归属 scope、类型 kind 与采集目的 purpose；社媒页面需关键词，电商/自定义站点需 URL 模板或站点地址。英文：Create or update a collection source with its scope, kind, purpose, keyword, or URL template.',
      parameters: {
        id: { type: 'number' as const, description: '已有数据源 id；省略即新增。' },
        scope: { type: 'string' as const, enum: ['hotspot', 'trend'], required: true, description: '工具归属。' },
        name: { type: 'string' as const, description: '数据源名称。' },
        kind: { type: 'string' as const, enum: ['platformSearch', 'topic', 'creator', 'ecomList', 'shopPage', 'customSite'], required: true, description: '页面对象类型。' },
        purpose: { type: 'string' as const, enum: ['hotspot', 'trend-element', 'trend-color', 'trend-commercial'], description: '采集目的；省略按类型取默认。' },
        platform: { type: 'string' as const, description: '平台 id，如 xiaohongshu、taobao；自定义站点用 custom。' },
        keyword: { type: 'string' as const, description: '搜索关键词。' },
        urlTemplate: { type: 'string' as const, description: '含 {keyword} 占位符的 http/https URL 模板。' },
        siteUrl: { type: 'string' as const, description: '固定公开页面地址。' },
        pageObject: { type: 'string' as const, description: '页面对象：search/topic/creator/list/shop/custom。' },
        loginRequired: { type: 'boolean' as const, description: '目标页是否需要用户登录态；插件不会绕过登录。' },
        status: { type: 'string' as const, enum: ['active', 'paused'], description: '启用状态。' },
        note: { type: 'string' as const, description: '备注。' },
      },
      output,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.saveSource(args)),
    }),
    defineTool({
      name: 'intelligent_work_remove_source',
      description: '删除数据源，并从相关订阅中摘除引用；订阅因此为空时会自动暂停。英文：Remove a data source and detach it from subscriptions.',
      parameters: {
        scope: { type: 'string' as const, enum: ['hotspot', 'trend'], required: true, description: '工具归属。' },
        id: { type: 'number' as const, required: true, description: '数据源 id。' },
      },
      output,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.removeSource(scopeOf(args.scope), idOf(args.id) ?? 0)),
    }),
    defineTool({
      name: 'intelligent_work_save_subscription',
      description: '新增或修改采集订阅：把本工具下的数据源按目的组合，并设置手动/每天/每周。中文：至少挂一个数据源。英文：Create or update a subscription that groups sources for manual, daily, or weekly collection.',
      parameters: {
        id: { type: 'number' as const, description: '已有订阅 id；省略即新增。' },
        scope: { type: 'string' as const, enum: ['hotspot', 'trend'], required: true, description: '工具归属。' },
        name: { type: 'string' as const, description: '订阅名称。' },
        purpose: { type: 'string' as const, enum: ['hotspot', 'trend-element', 'trend-color', 'trend-commercial'], required: true, description: '订阅的采集目的。' },
        sourceIds: { type: 'array' as const, items: { type: 'number' }, required: true, description: '挂载的数据源 id 数组。' },
        frequency: { type: 'string' as const, enum: ['manual', 'daily', 'weekly'], description: '频率，默认 manual。' },
        status: { type: 'string' as const, enum: ['active', 'paused'], description: '启用状态。' },
      },
      output,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.saveSubscription({
        ...args,
        sourceIds: idsOf(args.sourceIds),
      })),
    }),
    defineTool({
      name: 'intelligent_work_list_subscriptions',
      description: '列出当前工具的订阅、频率与最近运行时间。英文：List subscriptions and their schedules for the hotspot or trend tool.',
      parameters: {
        scope: { type: 'string' as const, enum: ['hotspot', 'trend'], description: '工具归属，默认 hotspot。' },
      },
      output,
      execute: (args: Record<string, unknown>) => Promise.resolve(jsonValue(service.listSubscriptions(scopeOf(args.scope)))),
    }),
    defineTool({
      name: 'intelligent_work_remove_subscription',
      description: '删除采集订阅。中文：只删除排班与订阅本身，已采集的数据行保留；需要连数据源一起清理时改用 intelligent_work_remove_source。英文：Delete a subscription only; collected rows are kept.',
      parameters: {
        scope: { type: 'string' as const, enum: ['hotspot', 'trend'], required: true, description: '工具归属。' },
        id: { type: 'number' as const, required: true, description: '订阅 id。' },
      },
      output,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.removeSubscription(
        scopeOf(args.scope),
        idOf(args.id) ?? 0,
      )),
    }),
    defineTool({
      name: 'intelligent_work_list_runs',
      description: '列出最近的采集批次：状态、抽取/新增/去重条数与失败原因。'
        + '中文：排查采集为什么没数据时先看这里。'
        + '英文：List recent collection runs with status, row counts, dedup counts, and failure reasons.',
      parameters: {
        scope: { type: 'string' as const, enum: ['hotspot', 'trend'], description: '工具归属，默认 hotspot。' },
        limit: { type: 'number' as const, description: '返回条数，默认 20，最多 200。' },
      },
      output,
      execute: (args: Record<string, unknown>) => Promise.resolve(jsonValue(
        service.listRuns(scopeOf(args.scope), Number(args.limit) || 20),
      )),
    }),
    defineTool({
      name: 'intelligent_work_collect',
      description: '立即执行采集。中文：可指定数据源或订阅；未指定时采集本工具全部启用源头。默认用宿主网页搜索/抓取与模型抽取，只处理公开页面；在设置开启「媒体接口采集」后，小红书/抖音/微信公众号的热点搜索源改走媒体接口（按次计费，空结果与续页同样计费，定时任务会持续扣积分或 AWcoin）。失败会返回可执行原因。英文：Run collection now; hotspot searches on the three covered platforms may use the billed media API when the user enabled it. Returns per-source results and actionable errors.',
      parameters: {
        scope: { type: 'string' as const, enum: ['hotspot', 'trend'], required: true, description: '工具归属。' },
        sourceId: { type: 'number' as const, description: '只采集这个数据源。' },
        subscriptionId: { type: 'number' as const, description: '按这个订阅采集其挂载的数据源。' },
      },
      output,
      timeoutMs: 300_000,
      execute: async (args: Record<string, unknown>, exec: { signal: AbortSignal }) => jsonValue(await service.collectNow(
        scopeOf(args.scope),
        idOf(args.sourceId),
        idOf(args.subscriptionId),
        exec.signal,
      )),
    }),
    defineTool({
      name: 'intelligent_work_import_items',
      description: '导入 CSV/JSON 内容行或商品行。中文：热点导入字段 title/url/platform/likes/comments/shares/views/keywords；趋势导入 title/url/price/sales/reviews/elementTags/colors；按 URL 幂等去重。英文：Import CSV or JSON rows for hotspot content or trend products with URL-based deduplication.',
      parameters: {
        scope: { type: 'string' as const, enum: ['hotspot', 'trend'], required: true, description: '工具归属。' },
        content: { type: 'string' as const, required: true, description: 'CSV 文本或 JSON 数组文本。' },
        format: { type: 'string' as const, enum: ['auto', 'csv', 'json'], description: '解析格式，默认 auto。' },
        sourceId: { type: 'number' as const, description: '归属的数据源 id；省略按手动导入。' },
        purpose: { type: 'string' as const, enum: ['hotspot', 'trend-element', 'trend-color', 'trend-commercial'], description: '无数据源时的采集目的。' },
      },
      output,
      execute: async (args: Record<string, unknown>) => {
        const scope = scopeOf(args.scope)
        return jsonValue(await service.importText(scope, {
          content: args.content,
          format: args.format,
          sourceId: args.sourceId,
          purpose: args.purpose,
        }))
      },
    }),
    defineTool({
      name: 'intelligent_work_import_url',
      description: '抓取一个公开页面并用模型抽取后导入。中文：适合没有配置数据源时的一次性补数；需要登录的页面不会被绕过。英文：Fetch one public page, extract rows with the host model, and import them.',
      parameters: {
        scope: { type: 'string' as const, enum: ['hotspot', 'trend'], required: true, description: '工具归属。' },
        url: { type: 'string' as const, required: true, description: 'http/https 公开页面。' },
        sourceId: { type: 'number' as const, description: '归属的数据源 id。' },
        purpose: { type: 'string' as const, enum: ['hotspot', 'trend-element', 'trend-color', 'trend-commercial'], description: '无数据源时的采集目的。' },
      },
      output,
      timeoutMs: 180_000,
      execute: async (args: Record<string, unknown>, exec: { signal: AbortSignal }) => jsonValue(await service.importUrl(
        scopeOf(args.scope),
        {
          url: args.url,
          sourceId: args.sourceId,
          purpose: args.purpose,
        },
        exec.signal,
      )),
    }),
    defineTool({
      name: 'intelligent_work_list_hotspots',
      description: '列出内容热点及其热度分、增速、阶段与平台覆盖。中文：热点是聚合产物，可随采集结果重算。英文：List ranked hotspots with score, growth, stage, and platform coverage.',
      parameters: {
        days: { type: 'number' as const, description: '统计窗口天数，默认 7。' },
        limit: { type: 'number' as const, description: '返回条数，默认 10，最多 50。' },
      },
      output,
      execute: async (args: Record<string, unknown>) => {
        const analysis = await service.analysis('hotspot', Number(args.days) || 7) as { hotspots: unknown[] }
        const limit = Math.min(50, Math.max(1, Number(args.limit) || 10))
        return jsonValue({ total: analysis.hotspots.length, hotspots: analysis.hotspots.slice(0, limit) })
      },
    }),
    defineTool({
      name: 'intelligent_work_get_hotspot',
      description: '查看单个热点的成员内容、关联词、平台分布与情感结构。英文：Show one hotspot with its member contents and keyword/platform breakdown.',
      parameters: {
        name: { type: 'string' as const, required: true, description: '热点名称，来自 intelligent_work_list_hotspots。' },
        days: { type: 'number' as const, description: '统计窗口天数，默认 7。' },
      },
      output,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.hotspotDetail('hotspot', textOf(args.name), Number(args.days) || 7)),
    }),
    defineTool({
      name: 'intelligent_work_search_contents',
      description: '按关键词搜索已采集/导入的内容或商品。中文：用于核对原始行与来源批次。英文：Search collected or imported rows by keyword.',
      parameters: {
        query: { type: 'string' as const, required: true, description: '搜索词，匹配标题/摘要/作者/标签/店铺。' },
        scope: { type: 'string' as const, enum: ['hotspot', 'trend'], description: '工具归属，默认 hotspot。' },
        limit: { type: 'number' as const, description: '返回条数，默认 20，最多 200。' },
      },
      output,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.listItems(scopeOf(args.scope), {
        search: textOf(args.query),
        limit: Number(args.limit) || 20,
      })),
    }),
    defineTool({
      name: 'intelligent_work_trend_metrics',
      description: '查看趋势指标：元素热度、色彩占比、价格带与红蓝海四象限。中文：用于选品与开发研判，数字来自公开展示值。英文: Show element, color, price-band, and quadrant metrics for trend analysis.',
      parameters: {
        days: { type: 'number' as const, description: '统计窗口天数，默认 30。' },
      },
      output,
      execute: async (args: Record<string, unknown>) => {
        const analysis = await service.analysis('trend', Number(args.days) || 30) as Record<string, unknown>
        return jsonValue({
          days: analysis.days,
          products: analysis.products,
          avgPrice: analysis.avgPrice,
          elements: analysis.elements,
          colors: analysis.colors,
          priceBands: analysis.priceBands,
          quadrant: analysis.quadrant,
          topProducts: analysis.topProducts,
        })
      },
    }),
    defineTool({
      name: 'intelligent_work_generate_report',
      description: '生成热点快报或趋势报告并保存到本机。中文：优先走宿主模型；未配置模型时降级为规则式报告，不会失败。英文：Generate and store a hotspot brief or trend report; falls back to a rule-based report when no model is available.',
      parameters: {
        scope: { type: 'string' as const, enum: ['hotspot', 'trend'], required: true, description: '报告类型。' },
        days: { type: 'number' as const, description: '统计窗口天数；热点默认 7，趋势默认 30。' },
      },
      output,
      timeoutMs: 180_000,
      execute: async (args: Record<string, unknown>, exec: { signal: AbortSignal }) => {
        const report = await service.generateReport(scopeOf(args.scope), { days: Number(args.days) || 0 }, exec.signal)
        return jsonValue({
          id: report.id,
          title: report.title,
          model: report.model,
          createdAt: report.createdAt,
          content: report.content.slice(0, 12_000),
          truncated: report.content.length > 12_000,
        })
      },
    }),
  ]
}
