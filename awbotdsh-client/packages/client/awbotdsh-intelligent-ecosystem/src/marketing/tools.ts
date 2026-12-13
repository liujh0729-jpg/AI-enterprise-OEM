import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { Context } from '@deepseek-ai/cordis'
import { PlatformDataError, PlatformDataClient, createPlatformClient } from './client.ts'

function json(value: unknown): string {
  const raw = JSON.stringify(value)
  return raw.replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

function jsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

/** 结果体积收口：只压缩数组条目，保留字段语义，避免整页数据挤占上下文。 */
export function shrink(value: unknown, maxItems = 20, depth = 0): unknown {
  if (depth > 3) return value
  if (Array.isArray(value)) {
    const sliced = value.slice(0, maxItems).map(item => shrink(item, maxItems, depth + 1))
    return value.length > maxItems ? { total: value.length, items: sliced } : sliced
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = shrink(item, maxItems, depth + 1)
    return out
  }
  return value
}

function failure(error: unknown): JsonValue {
  if (error instanceof PlatformDataError) {
    return jsonValue({ ok: false, error_code: error.code, error_message: error.message, guidance: error.guidance })
  }
  return jsonValue({ ok: false, error_code: 'PLATFORM_ERROR', error_message: error instanceof Error ? error.message : String(error), guidance: '请检查平台地址与网络后重试。' })
}

const output = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: json(value) }],
}

function text(value: unknown): string | number | undefined {
  return typeof value === 'string' || typeof value === 'number' ? value : undefined
}

/**
 * 营销数据工具：把 web 平台营销工具里的只读数据能力拆成细粒度工具，走官方通道。
 * 全部延迟加载（deferLoading），避免十几个数据工具常驻挤占模型上下文。
 */
export function marketingTools(client: PlatformDataClient): ToolDefinition[] {
  const tools: ToolDefinition[] = [
    defineTool({
      name: 'intelligent_work_acquisition_leads',
      description: '查询获客线索列表。中文：按平台/状态/意向等级/最低分/关键词筛选，返回分页线索。英文：List acquisition leads with platform, status, intent, score and keyword filters.',
      parameters: {
        page: { type: 'number' as const, description: '页码，默认 1。' },
        pageSize: { type: 'number' as const, description: '每页条数 1~200，默认 20。' },
        q: { type: 'string' as const, description: '关键词搜索。' },
        platform: { type: 'string' as const, description: '来源平台。' },
        status: { type: 'string' as const, description: '线索状态。' },
        intentLevel: { type: 'string' as const, description: '意向等级。' },
        minScore: { type: 'number' as const, description: '最低评分 0~100。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        try {
          return jsonValue(shrink(await client.get('/enterprise/acquisition/leads', {
            page: text(args.page), pageSize: text(args.pageSize), q: text(args.q),
            platform: text(args.platform), status: text(args.status), intentLevel: text(args.intentLevel), minScore: text(args.minScore),
          })))
        } catch (error) {
          return failure(error)
        }
      },
    }),
    defineTool({
      name: 'intelligent_work_acquisition_dashboard',
      description: '查看获客看板聚合数据（按时间/平台/来源）。中文：用于判断近期线索规模与来源结构。英文：Read the acquisition dashboard aggregates by date range, platform or source.',
      parameters: {
        from: { type: 'string' as const, description: '起始日期 YYYY-MM-DD。' },
        to: { type: 'string' as const, description: '结束日期 YYYY-MM-DD。' },
        platform: { type: 'string' as const, description: '来源平台。' },
        sourceId: { type: 'number' as const, description: '来源 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        try {
          return jsonValue(shrink(await client.get('/enterprise/acquisition/dashboard', {
            from: text(args.from), to: text(args.to), platform: text(args.platform), sourceId: text(args.sourceId),
          })))
        } catch (error) {
          return failure(error)
        }
      },
    }),
    defineTool({
      name: 'intelligent_work_seo_keywords',
      description: '查看 SEO 项目关键词清单（含排名与搜索量）。中文：先有 projectId，再按关键词或标签筛选。英文: List SEO keywords for a project with ranking and volume; filter by keyword or tag.',
      parameters: {
        projectId: { type: 'number' as const, required: true, description: 'SEO 项目 id。' },
        page: { type: 'number' as const, description: '页码。' },
        pageSize: { type: 'number' as const, description: '每页条数。' },
        q: { type: 'string' as const, description: '关键词搜索。' },
        tag: { type: 'string' as const, description: '标签筛选。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        try {
          return jsonValue(shrink(await client.get('/enterprise/seo/keywords', {
            projectId: text(args.projectId), page: text(args.page), pageSize: text(args.pageSize), q: text(args.q), tag: text(args.tag),
          })))
        } catch (error) {
          return failure(error)
        }
      },
    }),
    defineTool({
      name: 'intelligent_work_seo_clusters',
      description: '查看 SEO 关键词聚类结果。中文：按主题簇归组关键词，适合趋势与内容选题。英文：Read keyword clusters for an SEO project, useful for trend and topic planning.',
      parameters: {
        projectId: { type: 'number' as const, required: true, description: 'SEO 项目 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        try {
          return jsonValue(shrink(await client.get('/enterprise/seo/keywords/clusters', { projectId: text(args.projectId) })))
        } catch (error) {
          return failure(error)
        }
      },
    }),
    defineTool({
      name: 'intelligent_work_seo_rank_history',
      description: '查看单个关键词的排名历史。中文：需要 trackerId（关键词追踪项），返回时间序列。英文: Read one keyword rank history time series by tracker id.',
      parameters: {
        trackerId: { type: 'number' as const, required: true, description: '关键词追踪项 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        try {
          return jsonValue(shrink(await client.get('/enterprise/seo/rank/history', { trackerId: text(args.trackerId) })))
        } catch (error) {
          return failure(error)
        }
      },
    }),
    defineTool({
      name: 'intelligent_work_seo_competitors',
      description: '查看竞品域名在 SEO 项目下的表现概览。中文：需要 projectId 与竞品 domain。英文：Read competitor overview for a domain inside an SEO project.',
      parameters: {
        projectId: { type: 'number' as const, required: true, description: 'SEO 项目 id。' },
        domain: { type: 'string' as const, required: true, description: '竞品域名，如 example.com。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        try {
          return jsonValue(shrink(await client.get('/enterprise/seo/competitors/overview', { projectId: text(args.projectId), domain: text(args.domain) })))
        } catch (error) {
          return failure(error)
        }
      },
    }),
    defineTool({
      name: 'intelligent_work_bi_datasets',
      description: '列出可问数的数据集。中文：先拿 datasetId，再调用 intelligent_work_bi_ask。英文：List BI datasets; use datasetId with intelligent_work_bi_ask.',
      parameters: {
        page: { type: 'number' as const, description: '页码。' },
        pageSize: { type: 'number' as const, description: '每页条数。' },
        keyword: { type: 'string' as const, description: '名称关键词。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        try {
          return jsonValue(shrink(await client.get('/enterprise/bi/datasets', { page: text(args.page), pageSize: text(args.pageSize), keyword: text(args.keyword) })))
        } catch (error) {
          return failure(error)
        }
      },
    }),
    defineTool({
      name: 'intelligent_work_bi_ask',
      description: '自然语言问数：返回 SQL、结果行、列定义、图表建议与分析。中文：问题要具体，datasetId 可选（不给则由平台选择）。英文：Ask a BI dataset in natural language; returns SQL, rows, columns, chart and analysis.',
      parameters: {
        question: { type: 'string' as const, required: true, description: '自然语言问题，例如「本月各渠道线索数」' },
        datasetId: { type: 'number' as const, description: '目标数据集 id；省略则由平台选择。' },
        sessionId: { type: 'number' as const, description: '会话 id，用于多轮追问；默认 0 新会话。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        try {
          return jsonValue(shrink(await client.post('/enterprise/bi/ask', {
            question: text(args.question) ?? '',
            datasetId: text(args.datasetId) ?? 0,
            sessionId: text(args.sessionId) ?? 0,
          })))
        } catch (error) {
          return failure(error)
        }
      },
    }),
    defineTool({
      name: 'intelligent_work_content_library',
      description: '查看内容/素材库条目。中文：返回营销内容、素材与数字资产清单，供选品/选题参考。英文：List content and asset library entries for planning and selection.',
      parameters: {},
      output,
      deferLoading: true,
      execute: async () => {
        try {
          return jsonValue(shrink(await client.get('/enterprise/content/agent/library')))
        } catch (error) {
          return failure(error)
        }
      },
    }),
    defineTool({
      name: 'intelligent_work_distribution_contents',
      description: '查看多平台分发内容列表与状态。中文：按媒体类型/状态/关键词筛选。英文：List distribution contents by media type, status or keyword.',
      parameters: {
        page: { type: 'number' as const, description: '页码。' },
        pageSize: { type: 'number' as const, description: '每页条数。' },
        keyword: { type: 'string' as const, description: '关键词。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        try {
          return jsonValue(shrink(await client.get('/enterprise/distribution/contents', { page: text(args.page), pageSize: text(args.pageSize), keyword: text(args.keyword) })))
        } catch (error) {
          return failure(error)
        }
      },
    }),
    defineTool({
      name: 'intelligent_work_mkt_context',
      description: '读取营销上下文：品牌、关键词、竞品与受众画像。中文：做选题/文案/趋势判断前先读它。英文：Read the marketing context: brand, keywords, competitors and audiences.',
      parameters: {},
      output,
      deferLoading: true,
      execute: async () => {
        try {
          return jsonValue(shrink(await client.get('/enterprise/mkt/context')))
        } catch (error) {
          return failure(error)
        }
      },
    }),
    defineTool({
      name: 'intelligent_work_geo_report',
      description: '查看 GEO 可见度项目报告。中文：需要 projectId，可选 batchId；返回各平台提及、引用与指标。英文：Read a GEO visibility report by project id with optional batch id.',
      parameters: {
        projectId: { type: 'number' as const, required: true, description: 'GEO 项目 id。' },
        batchId: { type: 'string' as const, description: '报告批次 id（可选）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        try {
          const id = encodeURIComponent(String(text(args.projectId) ?? ''))
          return jsonValue(shrink(await client.get(`/enterprise/geo/projects/${id}/report`, { batchId: text(args.batchId) })))
        } catch (error) {
          return failure(error)
        }
      },
    }),
  ]
  return tools
}

/** 装配入口：用宿主凭据创建官方通道客户端，并返回全部营销数据工具。 */
export async function createMarketingTools(ctx: Context): Promise<ToolDefinition[]> {
  const client = await createPlatformClient(ctx)
  return marketingTools(client)
}
