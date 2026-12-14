import { describe, expect, it } from 'vitest'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { insightTools } from '../src/tools.ts'
import { commentSignalTools } from '../src/media-comments.ts'
import { intelTools } from '../src/intel/tools.ts'
import { assetTools } from '../src/asset/tools.ts'
import { assetNetworkDownloadTools } from '../src/assets-tools.ts'
import { scorecardTools } from '../src/scorecard/tools.ts'
import { bigdataTools } from '../src/bigdata/tools.ts'
import { prospectTools } from '../src/prospect/tools.ts'
import { dailyTools } from '../src/daily/tools.ts'
import { mindmapTools } from '../src/daily/mindmap/tools.ts'
import { flowchartTools } from '../src/daily/flowchart/tools.ts'
import { prototypeTools } from '../src/daily/prototype/tools.ts'
import { codeTools } from '../src/daily/code/tools.ts'
import { marketingTools as platformMarketingTools } from '../src/marketing/tools.ts'
import { marketingTools as localMarketingTools } from '../src/awb-marketing/tools.ts'
import { supplyTools } from '../src/supply/tools.ts'

const exec = { signal: new AbortController().signal } as never

/**
 * `src/index.ts` 由本插件注册到 `ctx.tools` 的模型工具面。
 * 知识库的 `knowledge_*` / `security_*` / `persona_*` / `tool_catalog_search` 由
 * knowledge 装配注册，文件不在本次收口范围，故此处不纳入断言。
 */
function registeredSurface (): ToolDefinition[] {
  return [
    ...insightTools({} as never),
    ...commentSignalTools({} as never),
    ...intelTools({} as never),
    ...assetTools(),
    ...scorecardTools(),
    ...assetNetworkDownloadTools({}),
    ...platformMarketingTools({} as never),
    ...bigdataTools({} as never),
    ...prospectTools({} as never),
    ...dailyTools({} as never),
    ...mindmapTools({} as never),
    ...flowchartTools({} as never),
    ...prototypeTools({} as never),
    ...codeTools({} as never),
    ...localMarketingTools({} as never) as unknown as ToolDefinition[],
  ]
}

/** 允许的域前缀：与工具名一一对应，不按模块名推断。 */
const DOMAIN_PREFIXES = ['intelligent_work_', 'daily_', 'knowledge_', 'security_', 'bigdata_', 'marketing_', 'persona_']

/** 说明必须同时给出中文与英文（英文段以「英文：/英文:」开头）。 */
function hasBilingualDescription (description: string): boolean {
  if (!/[\u4e00-\u9fff]/.test(description)) return false
  // 兼容两种既有写法：中文在前 +「英文：」，或英文在前 +「中文：」。
  return /英文[:：]\s*[A-Za-z]/.test(description) || /^[A-Za-z][\s\S]*中文[:：]/.test(description)
}

/**
 * 延迟加载的工具必须逐项登记：新增工具要么落在下面的集合里，要么明确不延迟，
 * 由本断言守住「数据量大的工具忘加 deferLoading」这一回归。
 */
const DEFERRED = new Set([
  // 日常办公：13 个工具全部延迟，避免常驻挤占上下文。
  'daily_tender_search', 'daily_tender_sources', 'daily_tender_save',
  'daily_bid_project_create', 'daily_bid_outline', 'daily_bid_section_generate', 'daily_bid_generate_all',
  'daily_ppt_project_create', 'daily_ppt_outline', 'daily_ppt_slide_generate', 'daily_ppt_generate_all',
  'daily_ppt_slide_add', 'daily_ppt_slide_move', 'daily_ppt_slide_remove', 'daily_ppt_slide_update',
  'daily_word_project_create', 'daily_word_project_create_from_tender', 'daily_word_outline',
  'daily_word_section_generate', 'daily_word_section_update', 'daily_word_generate_all',
  'daily_excel_list', 'daily_excel_apply', 'daily_excel_set_cell', 'daily_excel_recalculate',
  'daily_local_table_land', 'daily_cloud_table_land',
  // 迁移回来的 AI Word / Excel / 演示页编辑 / 导图 / 流程图 / 原型 / 本机工程工具。
  'daily_word_project_create', 'daily_word_project_create_from_tender', 'daily_word_outline',
  'daily_word_section_generate', 'daily_word_generate_all', 'daily_word_section_update',
  'daily_excel_list', 'daily_excel_apply', 'daily_excel_set_cell', 'daily_excel_recalculate',
  'daily_ppt_slide_update', 'daily_ppt_slide_add', 'daily_ppt_slide_remove', 'daily_ppt_slide_move',
  'daily_mindmap_list', 'daily_mindmap_get', 'daily_mindmap_create', 'daily_mindmap_update',
  'daily_mindmap_apply', 'daily_mindmap_outline_save', 'daily_mindmap_export', 'daily_mindmap_import',
  'daily_flowchart_list', 'daily_flowchart_get', 'daily_flowchart_create', 'daily_flowchart_update',
  'daily_flowchart_apply', 'daily_flowchart_export',
  'daily_prototype_list', 'daily_prototype_get', 'daily_prototype_create', 'daily_prototype_import',
  'daily_prototype_update', 'daily_prototype_apply', 'daily_prototype_text_patch', 'daily_prototype_export',
  'daily_code_project', 'daily_code_doctor', 'daily_code_scripts', 'daily_code_open', 'daily_code_git',
  'daily_code_stop', 'daily_code_log', 'daily_code_preview', 'daily_code_artifacts', 'daily_code_package',
  'daily_code_wechat', 'daily_code_android',
  // 编程卡片：13 个工具全部延迟，避免常驻挤占上下文。
  'daily_code_project', 'daily_code_doctor', 'daily_code_scripts', 'daily_code_open', 'daily_code_git',
  'daily_code_run', 'daily_code_stop', 'daily_code_log', 'daily_code_preview', 'daily_code_artifacts',
  'daily_code_package', 'daily_code_wechat', 'daily_code_android',
  // 电商情报：本机库全量聚合，结果体量大。
  'intelligent_work_intel_feed', 'intelligent_work_intel_digest', 'intelligent_work_intel_creators',
  // 平台营销数据：十几个只读数据工具，按需加载。
  'intelligent_work_acquisition_leads', 'intelligent_work_acquisition_dashboard',
  'intelligent_work_seo_keywords', 'intelligent_work_seo_clusters', 'intelligent_work_seo_rank_history',
  'intelligent_work_seo_competitors', 'intelligent_work_bi_datasets', 'intelligent_work_bi_ask',
  'intelligent_work_content_library', 'intelligent_work_distribution_contents',
  'intelligent_work_mkt_context', 'intelligent_work_geo_report',
  // 单次结果可达 2000 行的大结果集查询。
  'bigdata_query', 'intelligent_work_prospect_mine',
  // P2P 资产下载：宿主缺少该能力时也要可诊断，故延迟加载。
  'intelligent_work_asset_network_download',
])

describe('registered tool surface', () => {
  it('registers uniquely named tools', () => {
    const names = registeredSurface().map(tool => tool.name)
    expect(names).toHaveLength(116)
    expect(new Set(names).size).toBe(names.length)
  })

  it('uses a known domain prefix for every tool name', () => {
    for (const name of registeredSurface().map(tool => tool.name)) {
      const allowed = DOMAIN_PREFIXES.some(prefix => name.startsWith(prefix))
      expect({ name, allowed }).toEqual({ name, allowed: true })
    }
  })

  it('describes every tool in both Chinese and English', () => {
    const missing = registeredSurface()
      .filter(tool => !hasBilingualDescription(tool.description))
      .map(tool => tool.name)
    expect(missing).toEqual([])
  })

  it('defers exactly the tools declared as large or optional surfaces', () => {
    const deferred = registeredSurface().filter(tool => tool.deferLoading === true).map(tool => tool.name)
    expect(new Set(deferred)).toEqual(DEFERRED)
  })

  it('keeps supply declarations out of the registered surface without name collisions', () => {
    const registered = new Set(registeredSurface().map(tool => tool.name))
    const supply = supplyTools({} as never).map(tool => tool.name)
    expect(supply).toHaveLength(19)
    expect(new Set(supply).size).toBe(supply.length)
    for (const name of supply) expect(registered.has(name)).toBe(false)
  })
})

describe('bounded tool results', () => {
  function toolOf (tools: ToolDefinition[], name: string): ToolDefinition {
    const found = tools.find(tool => tool.name === name)
    if (!found) throw new Error(`tool missing: ${name}`)
    return found
  }

  it('lists datasets without dumping the local prospect pool', async () => {
    const service = {
      datasets: () => ({ datasets: [{ dataset: 'enterprise' }], bigdata: { enabled: true } }),
      state: () => { throw new Error('数据集工具不应回传整库 state()') },
    }
    const value = await toolOf(prospectTools(service as never), 'intelligent_work_prospect_datasets').execute({}, exec)
    expect(value).toEqual({ datasets: [{ dataset: 'enterprise' }], bigdata: { enabled: true } })
  })

  it('caps the prospect pool at 20 rows and reports the total', async () => {
    const pool = Array.from({ length: 30 }, (_, index) => ({ id: index + 1, name: `潜客${index + 1}` }))
    const value = await toolOf(prospectTools({ state: () => ({ prospects: pool, meta: {} }) } as never), 'intelligent_work_prospect_leads')
      .execute({ action: 'list' }, exec) as { prospects: unknown[]; prospectTotal: number }
    expect(value.prospects).toHaveLength(20)
    expect(value.prospectTotal).toBe(30)
  })

  it('caps long local marketing lists at 50 entries with a total', async () => {
    const articles = Array.from({ length: 60 }, (_, index) => ({ id: index + 1, title: `文章${index + 1}` }))
    const service = { articleState: () => ({ articles, logs: [] }) }
    const raw = await toolOf(localMarketingTools(service as never) as unknown as ToolDefinition[], 'marketing_article')
      .execute({ action: 'list' }, exec) as string
    const value = JSON.parse(raw) as { articles: { total: number; items: unknown[] } }
    expect(value.articles.total).toBe(60)
    expect(value.articles.items).toHaveLength(50)
  })
})
