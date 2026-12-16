/**
 * 日常工作域总装：本地 / 云端多维表格、平台账号、招标查询与标书生成。
 * 路由（src/routes.ts）与 Agent 工具（src/daily/tools.ts）都只经由这里访问。
 */
import type {} from '@deepseek-ai/dsh-skill'
import type { LlmRunner } from '../llm.ts'
import { strOf } from '../shared/narrow.ts'
import { BidService } from './bid-service.ts'
import { CloudTables } from './cloud-tables.ts'
import { CodeService, type CodeEnvProvider, type CodeExecutor } from './code/service.ts'
import { ExcelService } from './excel-service.ts'
import { FlowchartService } from './flowchart/service.ts'
import { LocalTableStore } from './local-tables.ts'
import { MindMapService } from './mindmap/service.ts'
import type { OfficeDocumentAdapter } from './office-adapter.ts'
import { PptService } from './ppt-service.ts'
import { PrototypeService } from './prototype/service.ts'
import { PrototypeDesigner } from './prototype/designer.ts'
import { WordService } from './word-service.ts'
import { publishWordDoc, type BrowserPublishBridge, type WordPublishResponse } from './word-publish.ts'
import { PlatformAccountError, refreshPlatformSession } from './platform-account.ts'
import { readDeviceBinding } from '../shared/device-binding.ts'
import { TENDER_FIELDS, TenderService, tenderRowData, type TenderWeb } from './tender-service.ts'
import { getTenderEnabled, listTenderSources, pickTenderSources, removeTenderSource, saveTenderSource, setTenderEnabled } from './tender-sources.ts'
import type { TenderRow } from './types.ts'

export interface DailyDeps {
  llm: LlmRunner
  web: TenderWeb
  /** 本机知识检索：按项目 / 查询返回可注入的条目文本。 */
  knowledge(query: string, limit: number): string
  /** 知识库项目清单（标书章节可绑定的库）。 */
  knowledgeProjects(): Array<{ name: string; count: number }>
  skills: { list(): Promise<Array<{ name: string; description: string }>>; get(name: string): Promise<{ content: string } | undefined> }
  /** 编程卡片的宿主编译执行器与环境探测；缺省时卡片只读。 */
  code?: { executor?: CodeExecutor; env?: CodeEnvProvider }
  /** 桌面端 Office 引擎；缺省时 Excel 只做模型内编辑与 xlsx 导出。 */
  office?: OfficeDocumentAdapter
  /** 受管浏览器发布桥：Chrome 插件优先，CDP 兜底。 */
  browser?: BrowserPublishBridge
}

export interface SaveRowsInput {
  rows: TenderRow[]
  target: 'local' | 'cloud'
  tableId?: number
  tableName?: string
}

export class DailyService {
  readonly local: LocalTableStore
  readonly cloud = new CloudTables()
  readonly tender: TenderService
  readonly bid: BidService
  readonly word: WordService
  readonly ppt: PptService
  readonly excel: ExcelService
  readonly mindmap: MindMapService
  readonly flowchart: FlowchartService
  readonly prototype: PrototypeService
  readonly prototypeDesigner: PrototypeDesigner
  readonly code: CodeService
  private readonly deps: DailyDeps

  constructor(deps: DailyDeps) {
    this.deps = deps
    this.local = new LocalTableStore()
    this.code = new CodeService(deps.code ?? {})
    this.tender = new TenderService({ web: deps.web, llm: deps.llm })
    const knowledge = (project: string, query: string, limit: number): string => deps.knowledge(`${project} ${query}`, limit)
    const skill = async (name: string): Promise<string> => (await deps.skills.get(name).catch(() => undefined))?.content ?? ''
    this.bid = new BidService({ llm: deps.llm, knowledge, skill })
    this.word = new WordService({ llm: deps.llm, knowledge, skill })
    this.ppt = new PptService({ llm: deps.llm, knowledge, skill })
    this.excel = new ExcelService({ llm: deps.llm, ...(deps.office ? { office: deps.office } : {}) })
    this.mindmap = new MindMapService()
    this.flowchart = new FlowchartService()
    this.prototype = new PrototypeService()
    this.prototypeDesigner = new PrototypeDesigner(deps.llm)
  }

  static async create(deps: DailyDeps): Promise<DailyService> {
    const service = new DailyService(deps)
    await service.local.init()
    await service.bid.init()
    await service.word.init()
    await service.ppt.init()
    await service.excel.init()
    await service.mindmap.init()
    await service.flowchart.init()
    await service.prototype.init()
    await service.code.init()
    return service
  }

  dispose(): void {
    this.code.dispose()
  }

  /** 多平台发送 Word 文档：Chrome 插件自动发布优先，失败或不可用时走 CDP 兜底。 */
  sendWord(id: number, title: string, platforms: string[]): Promise<WordPublishResponse> {
    return publishWordDoc(this.word.get(id), title, platforms, this.deps.browser)
  }

  /** 工作台总状态：账号、数据源、表格计数、标书项目数。 */
  async state(): Promise<unknown> {
    const binding = await readDeviceBinding()
    const sources = await listTenderSources()
    const enabledSources = await getTenderEnabled(sources)
    const projects = this.bid.list()
    return {
      account: {
        connected: Boolean(binding.baseUrl && binding.userToken),
        baseUrl: binding.baseUrl,
        username: binding.username,
      },
      sources,
      enabledSources,
      counts: {
        localTables: this.local.list().length,
        bidProjects: projects.length,
        bidSectionsDone: projects.reduce((sum, item) => sum + item.doneCount, 0),
        pptProjects: this.ppt.list().length,
        wordProjects: this.word.list().length,
        excelProjects: this.excel.list().length,
        mindmapDocs: this.mindmap.list().length,
        flowchartDocs: this.flowchart.list().length,
        prototypeDocs: this.prototype.list().length,
        codeProjects: this.code.listProjects().length,
      },
    }
  }

  /** 账号连接检查：进入云端页时调用，401 会以可行动错误抛出。 */
  async account(): Promise<unknown> {
    return refreshPlatformSession()
  }

  async listSkills(): Promise<Array<{ name: string; description: string }>> {
    return this.deps.skills.list()
  }

  listKnowledgeProjects(): Array<{ name: string; count: number }> {
    return this.deps.knowledgeProjects()
  }

  /* ------------------------------ 招标 ------------------------------ */

  async tenderSearch(body: Record<string, unknown>, signal?: AbortSignal) {
    const keys = Array.isArray(body.sources) ? body.sources.map(item => strOf(item)).filter(Boolean) : []
    const all = await listTenderSources()
    const sources = pickTenderSources(all, keys)
    return this.tender.search({
      keyword: strOf(body.keyword),
      sources,
      region: strOf(body.region),
      days: Math.max(0, Math.floor(Number(body.days) || 0)),
      limit: Math.floor(Number(body.limit) || 60),
    }, signal)
  }

  async addTenderSource(body: Record<string, unknown>) {
    return saveTenderSource(body)
  }

  async removeTenderSource(key: string) {
    return removeTenderSource(key)
  }

  /** 保存默认启用的招标数据源（设置页勾选）；未知 key 会被忽略。 */
  async setTenderSources(body: Record<string, unknown>) {
    const keys = Array.isArray(body.keys) ? body.keys.map(item => strOf(item)).filter(Boolean) : []
    return setTenderEnabled(keys)
  }

  /**
   * 查询结果落表：target=local 写本机表，target=cloud 写平台多维表格。
   * 两者都按「项目名称 + 采购人」幂等，表头使用 TENDER_FIELDS。
   */
  async saveRows(body: SaveRowsInput): Promise<unknown> {
    const rows = body.rows
    if (!Array.isArray(rows) || !rows.length) throw new Error('没有可保存的行')
    const data = rows.map(tenderRowData)
    const identity = ['project_name', 'purchaser']
    if (body.target === 'cloud') {
      return this.cloud.landRows({
        rows: data,
        tableId: Math.max(0, Math.floor(Number(body.tableId) || 0)),
        tableName: body.tableId ? undefined : (body.tableName || `招标信息 ${new Date().toISOString().slice(0, 10)}`),
        fields: TENDER_FIELDS,
        dedupBy: identity,
        source: '日常工作·招标查询',
      })
    }
    return this.local.landRows({
      rows: data,
      tableId: Math.max(0, Math.floor(Number(body.tableId) || 0)),
      tableName: body.tableId ? undefined : (body.tableName || `招标信息 ${new Date().toISOString().slice(0, 10)}`),
      fields: TENDER_FIELDS,
      dedupBy: identity,
      source: '日常工作·招标查询',
    })
  }

  /* ------------------------------ 多维表格 ------------------------------ */

  localTables(): unknown {
    return this.local.list()
  }

  localTable(id: number): unknown {
    return this.local.get(id)
  }

  cloudTables(): Promise<unknown> {
    return this.cloud.list()
  }

  cloudTable(id: number): Promise<unknown> {
    return this.cloud.get(id)
  }
}

export { PlatformAccountError }
