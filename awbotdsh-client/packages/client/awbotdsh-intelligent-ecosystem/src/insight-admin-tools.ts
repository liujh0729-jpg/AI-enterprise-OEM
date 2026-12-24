/**
 * 智慧分析管理台的 Agent 工具面：一个 `insight_admin` 工具按 `action` 分发到
 * InsightService / IntelService / CorpusService / InsightAnalysisService 上已存在的方法。
 *
 * 与 `tools.ts` 的“查询/采集”工具互补：这里覆盖面板里没有对应工具的写操作
 * （数据源与订阅增删、采集、导入、报告、导出、情报收藏、共享层、FDE/咨询分析）。
 * 只做参数收口与结果有界化，校验与业务规则仍由各服务负责。
 * @module @awbotdsh-intelligent-ecosystem/insight-admin-tools
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { InsightScope } from './types.ts'
import type { InsightService } from './service.ts'
import type { IntelService } from './intel/service.ts'
import type { CorpusService } from './corpus/service.ts'
import type { InsightAnalysisService } from './analysis-service.ts'

/** 工具名：沿用 `intelligent_work_` 之外的管理台命名，模型在智慧分析域内一眼可辨。 */
export const INSIGHT_ADMIN_TOOL = 'insight_admin'

/** 可分发的动作：每项都对应下面 switch 里的一个真实服务方法。 */
export const INSIGHT_ADMIN_ACTIONS = [
  'source_save',
  'source_remove',
  'subscription_save',
  'subscription_toggle',
  'subscription_remove',
  'collect',
  'import_items',
  'import_url',
  'report_generate',
  'report_list',
  'report_get',
  'export',
  'intel_favorite',
  'corpus_contribute',
  'corpus_sync',
  'analysis_fde',
  'analysis_consulting',
  'analysis_list',
  'analysis_get',
  'analysis_remove',
] as const

/** 一个动作名。 */
export type InsightAdminAction = typeof INSIGHT_ADMIN_ACTIONS[number]

/**
 * 动作依赖的宿主服务。`intel` / `corpus` / `analyses` 在旧宿主上可能缺省：
 * 对应动作返回可行动错误，而不是让工具注册失败。
 */
export interface InsightAdminDeps {
  service: InsightService
  intel?: IntelService
  corpus?: CorpusService
  analyses?: InsightAnalysisService
}

function json (value: unknown): string {
  const raw = JSON.stringify(value)
  return raw.replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

/**
 * 结果有界化：短结果原样返回；超过上限时只给长度与预览，
 * 避免整库导出或长报告挤占上下文。工具输出必须是可无损 JSON 化的值。
 */
function bounded (value: unknown, limit = 12_000): JsonValue {
  // JSON.stringify(undefined) 在运行时返回 undefined，而 lib 声明只写 string。
  const raw = JSON.stringify(value) as string | undefined
  if (raw === undefined) return null
  if (raw.length <= limit) return JSON.parse(raw) as JsonValue
  return { truncated: true, totalChars: raw.length, preview: raw.slice(0, limit) }
}

const output = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: json(value) }],
}

function textOf (value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function idOf (value: unknown): number | undefined {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
}

function requiredId (value: unknown, field: string, action: string): number {
  const id = idOf(value)
  if (id === undefined) throw new Error(`action「${action}」需要正整数 ${field}`)
  return id
}

/** 可选 id：省略即不传；给了但不是正整数则报错，避免静默丢参数。 */
function optionalId (value: unknown, field: string, action: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return requiredId(value, field, action)
}

function scopeOf (value: unknown): InsightScope {
  return value === 'trend' ? 'trend' : 'hotspot'
}

function requiredScope (value: unknown, action: string): InsightScope {
  if (value !== 'hotspot' && value !== 'trend') throw new Error(`action「${action}」需要 scope=hotspot|trend`)
  return value
}

function requiredBoolean (value: unknown, field: string, action: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`action「${action}」需要布尔 ${field}`)
  return value
}

function requiredText (value: unknown, field: string, action: string): string {
  const text = textOf(value)
  if (!text) throw new Error(`action「${action}」需要非空 ${field}`)
  return text
}

/** 情报收藏对象 id：模型可能给数字或字符串，只接受这两种标量。 */
function keyOf (value: unknown, field: string, action: string): string {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  throw new Error(`action「${action}」需要 ${field}（字符串或数字）`)
}

function idsOf (value: unknown): number[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map(item => Number(item)).filter(item => Number.isInteger(item) && item > 0))]
}

function stringsOf (value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map(item => textOf(item)).filter(Boolean))]
}

function recordOf (value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** 数据源表单：只搬运声明过的字段，服务负责校验归属、平台闭集与 URL 模板。 */
function sourceBody (args: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = { scope: scopeOf(args.scope), kind: textOf(args.kind) }
  for (const key of ['id', 'name', 'purpose', 'platform', 'keyword', 'urlTemplate', 'siteUrl', 'pageObject', 'loginRequired', 'status', 'note']) {
    if (args[key] !== undefined) body[key] = args[key]
  }
  return body
}

/** 订阅表单：sourceIds 去重后仍交给服务校验“至少一个、同归属、目的一致”。 */
function subscriptionBody (args: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {
    scope: scopeOf(args.scope),
    purpose: textOf(args.purpose),
    sourceIds: idsOf(args.sourceIds),
  }
  for (const key of ['id', 'name', 'frequency', 'status']) {
    if (args[key] !== undefined) body[key] = args[key]
  }
  return body
}

function missing (what: string): Error {
  return new Error(`当前宿主未提供${what}：请升级本插件后重试`)
}

/**
 * 智慧分析管理台工具：一个动作分发器覆盖面板里的写操作。
 * 采集、导入、导出与 AI 分析会读取网页、调用模型或产出大文件，调用前应先向用户说明并取得同意。
 * @param deps - 主服务与可选的情报/共享层/分析服务。
 * @returns 单个 `insight_admin` 工具定义。
 */
export function insightAdminTools (deps: InsightAdminDeps): ToolDefinition[] {
  const { service, intel, corpus, analyses } = deps
  const run = async (args: Record<string, unknown>, signal: AbortSignal): Promise<JsonValue> => {
    const action = textOf(args.action) as InsightAdminAction
    switch (action) {
      case 'source_save':
        if (!textOf(args.kind)) throw new Error('action「source_save」需要 kind')
        return bounded(await service.saveSource(sourceBody(args)))
      case 'source_remove':
        return bounded(await service.removeSource(
          scopeOf(args.scope),
          requiredId(args.id, 'id', action),
        ))
      case 'subscription_save':
        if (!textOf(args.purpose)) throw new Error('action「subscription_save」需要 purpose')
        if (idsOf(args.sourceIds).length === 0) throw new Error('action「subscription_save」需要至少一个正整数 sourceIds')
        return bounded(await service.saveSubscription(subscriptionBody(args)))
      case 'subscription_toggle':
        return bounded(await service.toggleSubscription(
          scopeOf(args.scope),
          requiredId(args.id, 'id', action),
          requiredBoolean(args.enabled, 'enabled', action),
        ))
      case 'subscription_remove':
        return bounded(await service.removeSubscription(
          scopeOf(args.scope),
          requiredId(args.id, 'id', action),
        ))
      case 'collect':
        return bounded(await service.collectNow(
          scopeOf(args.scope),
          optionalId(args.sourceId, 'sourceId', action),
          optionalId(args.subscriptionId, 'subscriptionId', action),
          signal,
        ))
      case 'import_items':
        return bounded(await service.importText(scopeOf(args.scope), {
          content: requiredText(args.content, 'content', action),
          format: textOf(args.format) || 'auto',
          sourceId: args.sourceId,
          purpose: args.purpose,
        }))
      case 'import_url':
        return bounded(await service.importUrl(scopeOf(args.scope), {
          url: requiredText(args.url, 'url', action),
          sourceId: args.sourceId,
          purpose: args.purpose,
        }, signal))
      case 'report_generate': {
        const report = await service.generateReport(scopeOf(args.scope), { days: Number(args.days) || 0 }, signal)
        return bounded({
          id: report.id,
          title: report.title,
          scope: report.scope,
          periodDays: report.periodDays,
          model: report.model,
          createdAt: report.createdAt,
          content: report.content.slice(0, 12_000),
          truncated: report.content.length > 12_000,
        })
      }
      case 'report_list':
        return bounded(service.listReports(scopeOf(args.scope)))
      case 'report_get':
        return bounded(service.getReport(requiredId(args.id, 'id', action)))
      case 'export':
        return bounded(service.exportData(scopeOf(args.scope), textOf(args.format) === 'json' ? 'json' : 'csv'))
      case 'intel_favorite': {
        if (!intel) throw missing('电商情报服务')
        const kind = args.kind === 'creator' ? 'creator' : 'content'
        return bounded(await intel.toggleFavorite(kind, keyOf(args.id, 'id', action), requiredBoolean(args.favorite, 'favorite', action)))
      }
      case 'corpus_contribute':
      case 'corpus_sync': {
        if (!corpus) throw missing('共享数据层')
        const scope = requiredScope(args.scope, action)
        return bounded(action === 'corpus_contribute' ? await corpus.contribute(scope) : await corpus.sync(scope))
      }
      case 'analysis_fde': {
        if (!analyses) throw missing('AI-FDE 分析服务')
        return bounded(await analyses.fdeAnalyze({ ...recordOf(args.fields), prompt: textOf(args.prompt) }, signal), 20_000)
      }
      case 'analysis_consulting': {
        if (!analyses) throw missing('企业咨询服务')
        const frameworks = stringsOf(args.frameworks)
        if (frameworks.length === 0) throw new Error('action「analysis_consulting」需要至少一个 frameworks 模型 key')
        return bounded(await analyses.consultingAnalyze(
          { ...recordOf(args.fields), prompt: textOf(args.prompt), frameworks },
          signal,
        ), 20_000)
      }
      case 'analysis_list': {
        if (!analyses) throw missing('AI-FDE 分析服务')
        return bounded(analyses.list(args.kind === 'consulting' ? 'consulting' : 'fde'))
      }
      case 'analysis_get': {
        if (!analyses) throw missing('AI-FDE 分析服务')
        return bounded(analyses.detail(requiredId(args.id, 'id', action)), 20_000)
      }
      case 'analysis_remove': {
        if (!analyses) throw missing('AI-FDE 分析服务')
        return bounded(await analyses.remove(requiredId(args.id, 'id', action)))
      }
      default:
        throw new Error(`未知 action「${textOf(args.action)}」；可用动作：${INSIGHT_ADMIN_ACTIONS.join(', ')}`)
    }
  }
  return [
    defineTool({
      name: INSIGHT_ADMIN_TOOL,
      description: '智慧分析管理台：按 action 分发数据源、订阅、采集、导入、报告、导出、情报收藏、共享层与 FDE/咨询分析。'
        + '中文：先用 intelligent_work_overview 了解现状，再用本工具改动。scope 省略按 hotspot。'
        + 'source_save/source_remove 增删数据源；subscription_save/subscription_toggle/subscription_remove 管理订阅；'
        + 'collect 立即采集（可按 sourceId 或 subscriptionId）；import_items 导入 CSV/JSON 行，import_url 抓取并导入一个公开页面；'
        + 'report_generate/report_list/report_get 生成与查看报告；export 导出本机库（format=csv|json，返回文件名与正文，正文过长只给预览）；'
        + 'intel_favorite 收藏/取消收藏电商情报（kind=content|creator，需 id 与 favorite）；'
        + 'corpus_contribute/corpus_sync 贡献或同步共享数据层；'
        + 'analysis_fde/analysis_consulting 提交 AI-FDE 或企业咨询分析（fields 为表单字段对象，consulting 还需 frameworks），'
        + 'analysis_list/analysis_get/analysis_remove 查看或删除分析记录。'
        + '采集、导入、导出与 AI 分析会读取网页、调用模型或产出大文件，可能计费或耗时较长：调用前先向用户说明并取得授权。'
        + '英文：Dispatch one admin action for the insight dashboard: sources, subscriptions, collection, imports, reports, export, intel favorites, corpus sharing, and FDE/consulting analyses. Omit scope to use hotspot. Collection, imports, export, and AI analyses read the web, call the model, or produce large output, so get user consent first.'
        + '示例 examples：{"action":"source_save","scope":"hotspot","kind":"platformSearch","platform":"xiaohongshu","keyword":"露营"}；'
        + '{"action":"collect","scope":"hotspot"}；{"action":"export","scope":"trend","format":"csv"}；'
        + '{"action":"analysis_list","kind":"fde"}。',
      parameters: {
        action: {
          type: 'string' as const,
          required: true,
          // 不用 enum：未知动作要落到分发器的可行动错误（列出可用动作），而不是笼统的参数校验失败。
          description: `要执行的动作。中文：${INSIGHT_ADMIN_ACTIONS.join('、')}。英文：One of ${INSIGHT_ADMIN_ACTIONS.join(', ')}.`,
        },
        scope: {
          type: 'string' as const,
          enum: ['hotspot', 'trend'],
          description: '工具归属：hotspot=全域内容热点分析，trend=时尚趋势分析；省略按 hotspot。',
        },
        id: {
          // 对象 id 与情报收藏 id 都可能是数字或字符串：两种都收，动作内部再收口。
          oneOf: [{ type: 'string' as const }, { type: 'number' as const }],
          description: '对象 id：数据源/订阅/报告/分析记录，或情报收藏对象 id。',
        },
        enabled: { type: 'boolean' as const, description: 'subscription_toggle 必填：true=启用，false=暂停。' },
        favorite: { type: 'boolean' as const, description: 'intel_favorite 必填：true=收藏，false=取消收藏。' },
        kind: { type: 'string' as const, description: '按动作取值：source_save 用 platformSearch/topic/creator/ecomList/shopPage/customSite；analysis_list 用 fde|consulting；intel_favorite 用 content|creator。' },
        days: { type: 'number' as const, description: 'report_generate 的统计窗口天数；热点默认 7，趋势默认 30。' },
        format: { type: 'string' as const, enum: ['auto', 'csv', 'json'], description: 'export 的导出格式（auto 按 csv），默认 csv；import_items 的解析格式也走这里，默认 auto。' },
        name: { type: 'string' as const, description: '数据源或订阅名称。' },
        purpose: { type: 'string' as const, description: '采集目的：hotspot/trend-element/trend-color/trend-commercial。' },
        platform: { type: 'string' as const, description: '平台 id，如 xiaohongshu、taobao；自定义站点用 custom。' },
        keyword: { type: 'string' as const, description: '搜索关键词。' },
        urlTemplate: { type: 'string' as const, description: '含 {keyword} 的 http/https URL 模板。' },
        siteUrl: { type: 'string' as const, description: '固定公开页面地址。' },
        pageObject: { type: 'string' as const, description: '页面对象：search/topic/creator/list/shop/custom。' },
        loginRequired: { type: 'boolean' as const, description: '目标页是否需要登录态；插件不会绕过登录。' },
        status: { type: 'string' as const, enum: ['active', 'paused'], description: '启用状态。' },
        note: { type: 'string' as const, description: '备注。' },
        sourceIds: { type: 'array' as const, items: { type: 'number' }, description: 'subscription_save 必填：挂载的数据源 id 数组。' },
        frequency: { type: 'string' as const, enum: ['manual', 'daily', 'weekly'], description: '订阅频率，默认 manual。' },
        sourceId: { type: 'number' as const, description: 'collect/import 只处理这个数据源。' },
        subscriptionId: { type: 'number' as const, description: 'collect 按这个订阅采集。' },
        content: { type: 'string' as const, description: 'import_items 必填：CSV 文本或 JSON 数组文本。' },
        url: { type: 'string' as const, description: 'import_url 必填：http/https 公开页面。' },
        fields: { type: 'object' as const, additionalProperties: true, description: 'analysis_fde/analysis_consulting 的表单字段对象，键见 intelligent_work 面板字段定义。' },
        frameworks: { type: 'array' as const, items: { type: 'string' }, description: 'analysis_consulting 必填：分析模型 key 列表。' },
        prompt: { type: 'string' as const, description: '分析补充提示词；填写后可代替缺失的必填字段。' },
      },
      output,
      timeoutMs: 300_000,
      deferLoading: true,
      execute: async (args: Record<string, unknown>, exec: { signal: AbortSignal }) => run(args, exec.signal),
    }),
  ]
}
