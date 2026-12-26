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
import type { ApiTestRunnerDeps } from './code/apitest/runner.ts'
import type { ReverseMcpService } from './code/reverse.ts'
import { ConvertService } from './convert/service.ts'
import { ExcelService } from './excel-service.ts'
import { FlowchartService } from './flowchart/service.ts'
import { LocalTableStore } from './local-tables.ts'
import { MindMapService } from './mindmap/service.ts'
import type { OfficeDocumentAdapter } from './office-adapter.ts'
import { PptService } from './ppt-service.ts'
import { PresentationService } from './presentation/service.ts'
import { PrototypeService } from './prototype/service.ts'
import { PrototypeDesigner } from './prototype/designer.ts'
import type { PrototypeMediaBridge } from './prototype/types.ts'
import { MemoService } from './memos-service.ts'
import { PdfService } from './pdf/service.ts'
import { ResearchService } from './research/service.ts'
import { WordService, blockText } from './word-service.ts'
import type { WordBlock, WordDoc } from './word-types.ts'
import {
  excelSearchDocument,
  parseOfficeSearchKinds,
  pdfSearchDocument,
  pptSearchDocument,
  searchOfficeDocuments,
  wordSearchDocument,
  type OfficeSearchDocument,
  type OfficeSearchHit,
  type OfficeSearchKind,
  type OfficeSearchResult,
} from './office/search.ts'
import { askOfficeDocuments, type OfficeAskResult } from './office/ask.ts'
import { auditExcelWorkbook, type ExcelAuditReport } from './office/excel-audit.ts'
import { analyzeWordDocument, diffWordDocuments, type WordDiffEntry, type WordInsights } from './office/word-insights.ts'
import { markdownToOutline, outlineToSlideInputs, pptToMarkdown, type OutlineSlide, type OutlineSlideInput } from './office/ppt-outline.ts'
import { diffPdfText, type PdfTextDiff, type PdfTextDiffOptions } from './pdf/text-diff.ts'
import { cleanupOfficeText, extractKeyPoints, type CleanupOptions, type CleanupResult, type KeyPoint } from './office/text-cleanup.ts'
import { dedupeRows, filterTable, formatTable, parseTable, tableStats, transposeTable, type ColumnStats, type ParsedTable, type TableFormat } from './office/table-tools.ts'
import { convertSubtitles, type SubtitleConvertResult, type SubtitleFormat } from './office/subtitle-tools.ts'
import {
  checkNovelChapter,
  novelChapterPrompt,
  novelToWordBlocks,
  planNovel,
  type NovelCheck,
  type NovelGene,
  type NovelPlan,
} from './office/novel.ts'
import { GONGWEN_PAGE_MARGINS, layoutGongwen, previewSensitive, type GongwenLayout, type SensitivePreview } from './office/gongwen.ts'
import { planSummary, type SummaryPlan, type SummaryRequest } from './office/summary.ts'
import { articlePrompt, reviewArticle, type ArticleReport } from './office/article.ts'
import { draftLawsuit, lawsuitTemplates, type LawsuitDraft } from './office/legal.ts'
import { renderAcademicFigure, type AcademicFigure, type AcademicFigureInput } from './office/academic-figure.ts'
import {
  parseStoryBible,
  parseChapterPlan,
  reviewNovelChapter,
  storyBibleTemplate,
  volumePlanTemplate,
  type ChapterReview,
  type ChapterPlanRow,
} from './office/novel.ts'
import { publishWordDoc, type BrowserPublishBridge, type WordPublishResponse } from './word-publish.ts'
import { WechatPublishService, type WechatConfigStatus, type WechatCredentialStore } from './wechat-publish.ts'
import { PlatformAccountError, refreshPlatformSession } from './platform-account.ts'
import { readDeviceBinding } from '../shared/device-binding.ts'
import { pluginRoot } from '../settings.ts'
import { TENDER_FIELDS, TenderService, awardOverview, inferProfile, matchTenderRows, tenderRowData, type AwardRecord, type CompanyProfile, type TenderWeb } from './tender-service.ts'
import { getTenderEnabled, listTenderSources, pickTenderSources, removeTenderSource, saveTenderSource, setTenderEnabled } from './tender-sources.ts'
import { TenderReviewService } from './tender-review-service.ts'
import { TenderSubscriptionService } from './tender-subscription-service.ts'
import type { TenderRow } from './types.ts'
import { CreationService } from '../creations/public.ts'

export interface DailyDeps {
  llm: LlmRunner
  web: TenderWeb
  /** 本机知识检索：按项目 / 查询返回可注入的条目文本。 */
  knowledge(query: string, limit: number): string
  /** 知识库项目清单（标书章节可绑定的库）。 */
  knowledgeProjects(): Array<{ name: string; count: number }>
  skills: { list(): Promise<Array<{ name: string; description: string }>>; get(name: string): Promise<{ content: string } | undefined> }
  /** 编程卡片的宿主编译执行器与环境探测；缺省时卡片只读。`apiTest` 为 API/UI 测试框架注入宿主工具、模型网关与 shell。 */
  code?: { executor?: CodeExecutor; env?: CodeEnvProvider; reverse?: ReverseMcpService; apiTest?: ApiTestRunnerDeps }
  /** 桌面端 Office 引擎；缺省时 Excel 只做模型内编辑与 xlsx 导出。 */
  office?: OfficeDocumentAdapter
  /** 受管浏览器发布桥：Chrome 插件优先，CDP 兜底。 */
  browser?: BrowserPublishBridge
  /** 宿主凭据服务：保存微信公众号 AppSecret（与营销工具共用同一凭据键）。 */
  wechatCredentials?: WechatCredentialStore
  /** 媒体接口桥（awbotdsh-api-link）：原型卡片按提示词生成图片时使用；缺省时该入口报可行动错误。 */
  media?: PrototypeMediaBridge | null
  /** 创作域服务：设置与数据根（`$DSH_HOME/awbotdsh-ecosystem/creations`）。 */
  creation?: CreationService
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
  readonly tenderReview: TenderReviewService
  readonly tenderSubscriptions: TenderSubscriptionService
  readonly bid: BidService
  readonly research: ResearchService
  readonly word: WordService
  readonly ppt: PptService
  readonly presentation: PresentationService
  readonly excel: ExcelService
  readonly mindmap: MindMapService
  readonly flowchart: FlowchartService
  readonly prototype: PrototypeService
  readonly prototypeDesigner: PrototypeDesigner
  readonly code: CodeService
  readonly memos: MemoService
  readonly convert: ConvertService
  readonly pdf: PdfService
  readonly wechatPublisher: WechatPublishService
  readonly creation: CreationService
  private readonly deps: DailyDeps

  constructor(deps: DailyDeps) {
    this.deps = deps
    this.creation = deps.creation ?? CreationService.empty()
    this.wechatPublisher = new WechatPublishService(deps.wechatCredentials)
    this.local = new LocalTableStore()
    this.code = new CodeService(deps.code ?? {})
    this.memos = new MemoService()
    this.convert = new ConvertService(deps.code?.executor ? { shell: deps.code.executor } : {})
    this.pdf = new PdfService()
    this.tender = new TenderService({ web: deps.web, llm: deps.llm })
    this.tenderReview = new TenderReviewService({ llm: deps.llm, web: deps.web })
    this.tenderSubscriptions = new TenderSubscriptionService({
      search: async (query, signal) => {
        const all = await listTenderSources()
        const sources = query.sources.length ? query.sources : pickTenderSources(all, await getTenderEnabled(all))
        const result = await this.tender.search({ ...query, sources }, signal)
        return { rows: result.rows, warnings: result.warnings }
      },
      resolveSources: async keys => pickTenderSources(await listTenderSources(), keys),
    })
    const knowledge = (project: string, query: string, limit: number): string => deps.knowledge(`${project} ${query}`, limit)
    const skill = async (name: string): Promise<string> => (await deps.skills.get(name).catch(() => undefined))?.content ?? ''
    this.bid = new BidService({ llm: deps.llm, knowledge, skill })
    this.research = new ResearchService({
      llm: deps.llm,
      knowledge,
      skill,
      web: deps.web,
      ...(deps.code?.executor ? { executor: deps.code.executor } : {}),
      dataRoot: pluginRoot(),
    })
    this.word = new WordService({ llm: deps.llm, knowledge, skill, ...(deps.office ? { office: deps.office } : {}) })
    this.ppt = new PptService({ llm: deps.llm, knowledge, skill, ...(deps.office ? { office: deps.office } : {}) })
    this.excel = new ExcelService({ llm: deps.llm, ...(deps.office ? { office: deps.office } : {}) })
    this.mindmap = new MindMapService()
    this.flowchart = new FlowchartService()
    this.prototype = new PrototypeService()
    this.prototypeDesigner = new PrototypeDesigner(deps.llm)
    // 演示画布的帧只引用已有产物：表格用同一实例，PPT / 思维导图 / 原型按需读取。
    // 必须在 ppt / mindmap / prototype 赋值之后构造，否则拿到的是未初始化的属性。
    this.presentation = new PresentationService({ ppt: this.ppt, tables: this.local, mindmap: this.mindmap, prototype: this.prototype })
  }

  static async create(deps: DailyDeps): Promise<DailyService> {
    const service = new DailyService(deps)
    await service.local.init()
    await service.bid.init()
    await service.tenderReview.init()
    await service.tenderSubscriptions.init()
    await service.research.init()
    await service.word.init()
    await service.ppt.init()
    await service.presentation.init()
    await service.excel.init()
    await service.mindmap.init()
    await service.flowchart.init()
    await service.prototype.init()
    await service.code.init()
    await service.memos.init()
    await service.pdf.init()
    return service
  }

  dispose(): void {
    this.code.dispose()
  }

  /** 多平台发送 Word 文档：微信公众号已配置时走公众号官方接口；其余渠道 Chrome 插件优先，CDP 兜底。 */
  sendWord(id: number, title: string, platforms: string[]): Promise<WordPublishResponse> {
    return publishWordDoc(this.word.get(id), title, platforms, this.deps.browser, this.wechatPublisher)
  }

  /** 微信公众号发送配置状态（AppSecret 不回显）。 */
  wechatConfigStatus(): Promise<WechatConfigStatus> {
    return this.wechatPublisher.status()
  }

  saveWechatConfig(input: Record<string, unknown>): Promise<WechatConfigStatus> {
    return this.wechatPublisher.saveConfig(input)
  }

  testWechatConfig(): Promise<{ ok: true; status: WechatConfigStatus }> {
    return this.wechatPublisher.test()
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
        tenderReviews: this.tenderReview.list().length,
        tenderSubscriptions: this.tenderSubscriptions.list().length,
        pptProjects: this.ppt.list().length,
        presentationDecks: this.presentation.list().length,
        wordProjects: this.word.list().length,
        excelProjects: this.excel.list().length,
        mindmapDocs: this.mindmap.list().length,
        flowchartDocs: this.flowchart.list().length,
        prototypeDocs: this.prototype.list().length,
        codeProjects: this.code.listProjects().length,
        memos: this.memos.list().total,
        pdfDocuments: this.pdf.list().length,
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

  /** PDF 转 Office：按目标创建对应项目并返回新项目，供 PDF 面板与工具面共用。 */
  async convertPdfToOffice(pdfId: number, target: 'word' | 'excel' | 'ppt'): Promise<{ what: 'word' | 'excel' | 'ppt'; doc: unknown }> {
    const { record, bytes } = await this.pdf.bytes(pdfId)
    const title = record.name.replace(/\.pdf$/i, '').trim() || '导入的 PDF'
    if (target === 'word') {
      const created = await this.word.create({ title })
      const doc = await this.word.importPdf(created.id, { bytes })
      return { what: 'word', doc }
    }
    const extracted = await this.pdf.text(pdfId)
    if (target === 'excel') {
      const rows = pdfLinesToRows(extracted.pages)
      if (!rows.length) throw new Error('PDF 里没有可转换为表格的文字内容')
      const doc = await this.excel.importRows({ rows, title, sheetName: 'PDF' })
      return { what: 'excel', doc }
    }
    const doc = await this.ppt.importTextPages({ title, sourceName: record.name, pages: extracted.pages })
    return { what: 'ppt', doc }
  }

  /** 跨办公文档库全文检索：覆盖 Word / Excel / PPT / PDF，PDF 只提取最近若干份的正文。 */
  async searchOffice(options: { query: string; kinds?: unknown; limit?: number }): Promise<OfficeSearchResult> {
    const kinds = parseOfficeSearchKinds(options.kinds)
    const wanted = (kind: OfficeSearchKind): boolean => kinds.length === 0 || kinds.includes(kind)
    const docs: OfficeSearchDocument[] = []
    if (wanted('word')) {
      for (const item of this.word.list()) {
        try {
          docs.push(wordSearchDocument(this.word.get(item.id)))
        } catch {
          // 已被并发删除或读取失败的文档直接跳过，不影响其余结果。
        }
      }
    }
    if (wanted('excel')) {
      for (const item of this.excel.list()) {
        try {
          docs.push(excelSearchDocument(this.excel.get(item.id)))
        } catch {
          // 已被并发删除或读取失败的文档直接跳过，不影响其余结果。
        }
      }
    }
    if (wanted('ppt')) {
      for (const item of this.ppt.list()) {
        try {
          docs.push(pptSearchDocument(this.ppt.get(item.id)))
        } catch {
          // 已被并发删除或读取失败的文档直接跳过，不影响其余结果。
        }
      }
    }
    let skippedPdf = 0
    if (wanted('pdf')) {
      const items = this.pdf.list()
      const scanCount = Math.min(items.length, 12)
      for (const [index, item] of items.entries()) {
        if (index >= scanCount) {
          docs.push({ kind: 'pdf', id: item.id, title: item.name, updatedAt: item.updatedAt, segments: [] })
          skippedPdf += 1
          continue
        }
        try {
          const extracted = await this.pdf.text(item.id)
          docs.push(pdfSearchDocument(item, extracted.pages))
        } catch {
          docs.push({ kind: 'pdf', id: item.id, title: item.name, updatedAt: item.updatedAt, segments: [] })
          skippedPdf += 1
        }
      }
    }
    const result = searchOfficeDocuments(docs, options)
    return { ...result, skippedPdf }
  }

  /** 跨文档问答：先检索取证，再让模型只依据片段回答并返回可核对的引用。 */
  async askOffice(options: { question: string; kinds?: unknown; limit?: number }): Promise<OfficeAskResult> {
    const question = options.question.trim()
    if (!question) throw new Error('question 不能为空')
    const found = await this.searchOffice({ query: question, kinds: options.kinds, limit: options.limit ?? 12 })
    return askOfficeDocuments(this.deps.llm, question, found.items, found.total)
  }

  /**
   * 跨文档摘要：按查询取出命中文档，为每份文档生成摘要，再给一段综合结论。
   * @param options.query - 主题或问题。
   * @param options.kinds - 文档类型过滤。
   * @param options.maxDocs - 最多总结几份文档（默认 5）。
   */
  async crossDocumentSummary(options: { query: string; kinds?: unknown; maxDocs?: number }, preferred?: { provider: string; model: string } | null): Promise<{ query: string; documents: Array<{ kind: OfficeSearchKind; id: number; title: string; summary: string }>; overall: string; matched: number }> {
    const query = options.query.trim()
    if (!query) throw new Error('请先填写要总结的主题')
    const found = await this.searchOffice({ query, kinds: options.kinds, limit: 60 })
    const seen = new Set<string>()
    const picked: OfficeSearchHit[] = []
    for (const hit of found.items) {
      const key = `${hit.kind}:${hit.id}`
      if (seen.has(key)) continue
      seen.add(key)
      picked.push(hit)
      if (picked.length >= Math.max(1, Math.min(10, options.maxDocs ?? 5))) break
    }
    if (!picked.length) return { query, documents: [], overall: '本机文档库里没有找到与该主题相关的文档。', matched: found.total }
    const documents: Array<{ kind: OfficeSearchKind; id: number; title: string; summary: string }> = []
    for (const hit of picked) {
      const summary = await this.deps.llm.complete({
        system: '你是严谨的中文摘要编辑：只依据给出的片段，概括这份文档与主题相关的内容，2-3 句，保留关键数字与结论，不编造。',
        user: `主题：${query}\n文档：${hit.kind}「${hit.title}」\n片段：\n${hit.text.slice(0, 3000)}`,
        maxTokens: 400,
      }, preferred)
      documents.push({ kind: hit.kind, id: hit.id, title: hit.title, summary: summary.trim() })
    }
    const overall = await this.deps.llm.complete({
      system: '你是研究助手：基于各文档摘要写一段 3-5 句的综合结论，指出共识、分歧与缺口，不引入摘要之外的信息。',
      user: `主题：${query}\n\n` + documents.map((item, index) => `[${index + 1}] ${item.kind}「${item.title}」：${item.summary}`).join('\n'),
      maxTokens: 600,
    }, preferred)
    return { query, documents, overall: overall.trim(), matched: found.total }
  }

  /** Excel 工作簿质量审计：错误值、循环引用、外部引用、表头与合并区域等。 */
  auditExcel(id: number): ExcelAuditReport {
    return auditExcelWorkbook(this.excel.get(id))
  }

  /** Word 文档洞察：结构统计、阅读时长、占位符、重复短语与问题清单。 */
  wordInsights(id: number): WordInsights {
    return analyzeWordDocument(this.word.get(id))
  }

  /** 两篇 Word 文档的块级差异。 */
  diffWord(beforeId: number, afterId: number): WordDiffEntry[] {
    return diffWordDocuments(this.word.get(beforeId), this.word.get(afterId))
  }

  /** PPT 导出为 Markdown 大纲。 */
  pptOutline(id: number): { markdown: string } {
    return { markdown: pptToMarkdown(this.ppt.get(id)) }
  }

  /** Markdown 大纲转成可交给 PPT 新建页的结构。 */
  pptOutlineImport(markdown: string): { slides: OutlineSlide[]; inputs: OutlineSlideInput[] } {
    const slides = markdownToOutline(markdown)
    if (!slides.length) throw new Error('Markdown 里没有解析出任何幻灯片（需要 ## 标题）')
    return { slides, inputs: outlineToSlideInputs(slides) }
  }

  /** 两份 PDF 的逐页逐行文本差异。 */
  async diffPdf(id: number, otherId: number, options: PdfTextDiffOptions = {}): Promise<PdfTextDiff> {
    const [left, right] = await Promise.all([this.pdf.text(id), this.pdf.text(otherId)])
    return diffPdfText(left.pages, right.pages, options)
  }

  /** 清洗粘贴或导入的办公文本。 */
  cleanOfficeText(text: string, options: CleanupOptions = {}): CleanupResult {
    return cleanupOfficeText(text, options)
  }

  /** 从长文本里提取关键要点。 */
  officeKeyPoints(text: string, limit = 10): KeyPoint[] {
    return extractKeyPoints(text, limit)
  }

  /** 解析表格文本（CSV / TSV / Markdown）。 */
  parseOfficeTable(text: string, format: TableFormat | 'auto' = 'auto'): ParsedTable {
    return parseTable(text, format)
  }

  /** 表格统计、去重、转置与过滤等纯数据操作。 */  officeTableAction(input: {
    text: string
    format?: TableFormat | 'auto'
    action: 'stats' | 'dedupe' | 'transpose' | 'filter'
    output?: TableFormat
    query?: string
    column?: number
  }): { table?: ParsedTable; stats?: ColumnStats[]; removed?: number; text?: string } {
    const table = parseTable(input.text, input.format ?? 'auto')
    switch (input.action) {
      case 'stats': return { stats: tableStats(table) }
      case 'dedupe': {
        const result = dedupeRows(table)
        return { table: result.table, removed: result.removed, ...(input.output ? { text: formatTable(result.table, input.output) } : {}) }
      }
      case 'transpose': {
        const result = transposeTable(table)
        return { table: result, ...(input.output ? { text: formatTable(result, input.output) } : {}) }
      }
      default: {
        const result = filterTable(table, input.query ?? '', input.column)
        return { table: result, ...(input.output ? { text: formatTable(result, input.output) } : {}) }
      }
    }
  }

  /** 字幕格式互转（SRT / VTT / ASS）。 */
  convertSubtitleText(text: string, to: SubtitleFormat, from?: SubtitleFormat): SubtitleConvertResult {
    return convertSubtitles(text, to, from)
  }

  /** 小说创作：定位 6 问、规划章节、生成写章提示词、机检章节，并把设定/章节导入 Word。 */
  async novel(input: {
    action: 'plan' | 'prompt' | 'check' | 'import' | 'bible' | 'volume' | 'review'
    gene?: Record<string, unknown>
    chapter?: number
    outline?: string
    previousTail?: string
    markdown?: string
    title?: string
    wordId?: number
    preset?: string
    volume?: number
    from?: number
    to?: number
  }): Promise<NovelPlan | { prompt: string } | NovelCheck | { doc: unknown; check: NovelCheck } | { markdown: string } | { rows: ChapterPlanRow[]; markdown: string } | ChapterReview> {
    if (input.action === 'bible') return { markdown: storyBibleTemplate(input.title ?? '') }
    if (input.action === 'volume') {
      const from = Math.max(1, Math.floor(Number(input.from) || 1))
      const to = Math.max(from, Math.floor(Number(input.to) || from + 9))
      return { rows: parseChapterPlan(volumePlanTemplate(Math.max(1, Math.floor(Number(input.volume) || 1)), from, to)), markdown: volumePlanTemplate(Math.max(1, Math.floor(Number(input.volume) || 1)), from, to) }
    }
    if (input.action === 'review') {
      const bible = input.markdown && input.markdown.includes('故事圣经') ? parseStoryBible(input.markdown) : null
      return reviewNovelChapter(input.outline ?? '', bible, input.preset === 'male' ? { preset: 'male' } : {})
    }
    if (input.action === 'plan') return planNovel((input.gene ?? {}) as Partial<NovelGene>)
    if (input.action === 'prompt') {
      const plan = planNovel((input.gene ?? {}) as Partial<NovelGene>)
      return { prompt: novelChapterPrompt(plan, Math.max(1, Math.floor(Number(input.chapter) || 1)), input.outline ?? '', input.previousTail ?? '') }
    }
    const markdown = input.markdown ?? ''
    if (input.action === 'check') return checkNovelChapter(markdown, input.preset === 'male' ? { preset: 'male' } : {})
    const wordId = Math.floor(Number(input.wordId) || 0)
    if (!wordId) throw new Error('导入小说需要 wordId：请先新建或选择一个 Word 文档')
    const blocks = novelToWordBlocks(markdown, input.title ?? '')
    if (!blocks.length) throw new Error('没有可导入的小说内容')
    const doc = await this.word.replaceBlocks(wordId, { blocks })
    return { doc, check: checkNovelChapter(markdown, input.preset === 'male' ? { preset: 'male' } : {}) }
  }

  /** 公众号/财经长文审查（纯规则）。 */
  reviewArticleDraft(title: string, body: string): ArticleReport {
    return reviewArticle({ title, body })
  }

  /** 公众号写作提示词：可直接作为 AI Word 的写作指令。 */
  articleWritingPrompt(topic: string, angle = ''): { prompt: string } {
    return { prompt: articlePrompt(topic, angle) }
  }

  /**
   * 一键成文：按选题调用宿主模型写长文，并写成新的 Word 文档。
   * @param topic - 选题。
   * @param angle - 可选角度。
   * @returns 新文档与字数。
   */
  async generateArticle(topic: string, angle = '', preferred?: { provider: string; model: string } | null): Promise<{ doc: WordDoc; words: number }> {
    const cleanTopic = topic.trim().slice(0, 500)
    if (!cleanTopic) throw new Error('请先填写文章选题')
    const prompt = articlePrompt(cleanTopic, angle.trim())
    const markdown = await this.deps.llm.complete({
      system: '你是资深中文财经编辑，严格按给定要求写作，只输出 Markdown 正文，不输出解释。',
      user: prompt,
      maxTokens: 8000,
    }, preferred)
    const body = markdown.replace(/^```(?:markdown|md)?\s*\n?/i, '').replace(/\n?```\s*$/, '').trim()
    if (!body) throw new Error('模型没有返回文章内容：请重试或把选题写得更具体')
    const doc = await this.word.create({ title: cleanTopic })
    const saved = await this.word.importText(doc.id, { text: body, format: 'markdown' })
    const words = body.replace(/\s+/g, '').length
    return { doc: saved, words }
  }

  /** 法律文书：列出模板或起草要素式起诉状。 */
  lawsuit(input: { action: 'templates' | 'draft'; details?: Record<string, unknown>; cause?: string; templateId?: string; description?: string }): { templates?: Array<{ id: string; cause: string }> } | LawsuitDraft {
    if (input.action === 'templates') return { templates: lawsuitTemplates().map(item => ({ id: item.id, cause: item.cause })) }
    return draftLawsuit({
      ...(input.details ? { details: input.details } : {}),
      ...(input.cause ? { cause: input.cause } : {}),
      ...(input.templateId ? { templateId: input.templateId } : {}),
      ...(input.description ? { description: input.description } : {}),
    })
  }

  /** 论文级图表：渲染为 SVG，并给出期刊版面规范。 */
  academicFigure(input: AcademicFigureInput): AcademicFigure {
    return renderAcademicFigure(input)
  }

  /** 公文格式识别与排版建议（GB/T 9704-2012）。 */
  gongwenLayout(id: number): GongwenLayout {
    const doc = this.word.get(id)
    const paragraphs = doc.blocks.flatMap(block => (block.type === 'paragraph' ? [blockText(block)] : []))
    return layoutGongwen(paragraphs)
  }

  /**
   * 按 GB/T 9704 成文：把识别出的字号、字体、对齐、缩进与版心写回 Word 文档。
   * @param id - 文档 id。
   * @returns 排版后的文档与识别结果。
   */
  async applyGongwen(id: number): Promise<{ doc: WordDoc; layout: GongwenLayout }> {
    const doc = this.word.get(id)
    const layout = layoutGongwen(doc.blocks.flatMap(block => (block.type === 'paragraph' ? [blockText(block)] : [])))
    const byIndex = new Map(layout.paragraphs.map(item => [item.index, item]))
    let paraIndex = -1
    const blocks = doc.blocks.map((block): WordBlock => {
      if (block.type !== 'paragraph') return block
      paraIndex += 1
      const plan = byIndex.get(paraIndex)
      if (!plan) return block
      const runs = block.runs.map(run => ({ ...run, fontFamily: plan.font, fontSize: plan.points, ...(plan.bold ? { bold: true } : {}) }))
      const next: WordBlock = {
        ...block,
        runs: runs.length ? runs : [{ text: plan.text, fontFamily: plan.font, fontSize: plan.points }],
        align: plan.align,
        firstLineIndent: plan.firstLineIndent * plan.points,
      }
      if (plan.role === 'signature' || plan.role === 'date') next.indent = plan.points * 2
      return next
    })
    await this.word.update(id, { page: { ...GONGWEN_PAGE_MARGINS } })
    const saved = await this.word.replaceBlocks(id, { blocks })
    return { doc: saved, layout: { ...layout, paragraphs: layout.paragraphs.filter(item => item.role !== 'blank') } }
  }

  /** 敏感信息打码预览：返回命中清单与打码后的文本，不写回文档。 */
  sensitivePreview(text: string): SensitivePreview {
    return previewSensitive(text)
  }

  /** 摘要规划（纯规则）：识别格式、分块、目标长度与提示词，不调用模型。 */
  summaryPlan(request: SummaryRequest): SummaryPlan {
    return planSummary(request)
  }

  /**
   * 用宿主模型生成摘要：先做摘要规划，再把提示词交给 AWBotDSH 模型网关。
   * @param request - 文本、格式、长度、语言与重点。
   * @param preferred - 本次可选的模型覆盖。
   * @returns 摘要正文与规划统计。
   */
  async summarize(request: SummaryRequest, preferred?: { provider: string; model: string } | null): Promise<{ summary: string; plan: Omit<SummaryPlan, 'prompt'> }> {
    const plan = planSummary(request)
    const summary = await this.deps.llm.complete({
      system: '你是严谨的文字编辑，只依据原文总结，不编造，保留人名、数字、日期与结论。',
      user: plan.prompt,
      maxTokens: 4000,
    }, preferred)
    const { prompt: _prompt, ...rest } = plan
    return { summary: summary.trim(), plan: rest }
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

  /** 按企业信息给一批招标行打契合度分并降序；不联网、只用已检索到的行。 */
  matchRows(body: Record<string, unknown>) {
    const rows = Array.isArray(body.rows) ? body.rows as TenderRow[] : []
    if (!rows.length) throw new Error('没有可匹配的招标行，请先检索')
    const profile: CompanyProfile = {
      ...(strOf(body.name) ? { name: strOf(body.name) } : {}),
      ...(strOf(body.business) ? { business: strOf(body.business) } : {}),
      ...(strOf(body.region) ? { region: strOf(body.region) } : {}),
      ...(strOf(body.qualifications) ? { qualifications: strOf(body.qualifications) } : {}),
      ...(Number(body.minBudget) ? { minBudget: Number(body.minBudget) } : {}),
      ...(Number(body.maxBudget) ? { maxBudget: Number(body.maxBudget) } : {}),
    }
    return { profile, rows: matchTenderRows(rows, profile) }
  }

  /** 由历史记录推断企业画像（纯规则）；返回画像、依据与限制说明。 */
  inferCompanyProfile(body: Record<string, unknown>) {
    const records: AwardRecord[] = (Array.isArray(body.records) ? body.records : []).map((item) => {
      const row = item && typeof item === 'object' ? item as Record<string, unknown> : {}
      return {
        projectName: strOf(row.projectName),
        category: strOf(row.category),
        region: strOf(row.region),
        amount: Number(row.amount) || null,
      }
    }).filter(record => record.projectName)
    if (!records.length) throw new Error('没有可用的历史记录，请先检索或导入企业的中标/项目记录')
    return inferProfile(strOf(body.name), records)
  }

  /** 企业中标画像：按企业名过滤检索行，出时间/地区/行业/金额段分布。 */
  awardOverview(body: Record<string, unknown>) {
    const company = strOf(body.company)
    if (!company) throw new Error('请填写企业名称')
    const rows = Array.isArray(body.rows) ? body.rows as TenderRow[] : []
    if (!rows.length) throw new Error('没有可统计的招标行，请先检索')
    return awardOverview(company, rows)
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

/** PDF 文字行转表格行：优先制表符，其次两个及以上空格分列。 */
function pdfLinesToRows(pages: string[][]): string[][] {
  const rows: string[][] = []
  for (const lines of pages) {
    for (const raw of lines) {
      const line = raw.trim()
      if (!line) continue
      const cells = line.split(/\t+|\s{2,}/).map(cell => cell.trim()).filter((cell, index, list) => !(index === list.length - 1 && !cell))
      rows.push(cells.length ? cells : [line])
    }
  }
  return rows
}
