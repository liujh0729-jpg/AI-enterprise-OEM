/**
 * 日常工作的 Agent 工具面：招标查询与落表、标书项目与章节生成、AI 科研项目、本地/云端多维表格读写。
 * 全部延迟加载，避免常驻挤占上下文。
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { Context } from '@deepseek-ai/cordis'
import type { DailyService } from './service.ts'
import type { TenderRow } from './types.ts'
import { runTask } from '../task.ts'
import { runView, type AggregateOp, type FilterOp, type ViewFilter, type ViewSort } from './data-view.ts'
import { pdfOutline, pdfPageNumbers, pdfSectionText } from './pdf/outline.ts'
import { groupHits, searchItems, type QuickItem, type QuickItemKind } from './quick-search.ts'
import { describeRuleSet, parseRuleSet } from './collection-rules.ts'
import { journalDate, mergeDaily, streakOf } from './journal.ts'
import { mermaidBlocks, mermaidKind, mermaidToFlow, mermaidToOutline } from './mermaid.ts'
import { messageOf } from '../shared/narrow.ts'
import { getArtifact, historyOf, imageRecordSummary, imageStore, listArtifacts } from './artifacts.ts'
import { createTesseractEngine, DEFAULT_OCR_LANGUAGE } from './pdf/ocr.ts'
import { creationTools } from '../creations/public.ts'

function json(value: unknown): string {
  const raw = JSON.stringify(value)
  return raw.replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

function jsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

const output = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: json(value) }],
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function idOf(value: unknown): number {
  const parsed = Math.floor(Number(value) || 0)
  return parsed > 0 ? parsed : 0
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function rowsOf(value: unknown): TenderRow[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is TenderRow => Boolean(item) && typeof item === 'object' && typeof (item as TenderRow).projectName === 'string')
}

/** 导出结果的 JSON 化：文本直接返回；二进制（docx）转 base64，避免 JSON 值带不可序列化的 Uint8Array。 */
function exportValue(result: { filename: string; type: string; body: string | Uint8Array }): Record<string, unknown> {
  const body = typeof result.body === 'string' ? result.body : Buffer.from(result.body).toString('base64')
  return { filename: result.filename, type: result.type, encoding: typeof result.body === 'string' ? 'text' : 'base64', body }
}

const FILTER_OPS: readonly FilterOp[] = ['is', 'is-not', 'is-empty', 'is-not-empty', 'contains', 'not-contains', 'gt', 'gte', 'lt', 'lte', 'before', 'after']
const AGGREGATE_OPS: readonly AggregateOp[] = ['count', 'count-values', 'sum', 'avg', 'min', 'max']

/** 视图条件按列真实存在且条件适用于该列类型收口；不适用就报出具体字段，而不是静默丢弃。 */
function viewOf(
  value: unknown,
  keys: Set<string>,
  typeOf: (key: string) => string,
): { filters: ViewFilter[]; sorts: ViewSort[]; groupBy?: string; aggregates: Record<string, AggregateOp> } {
  const input = recordOf(value)
  const filters: ViewFilter[] = []
  for (const item of Array.isArray(input.filters) ? input.filters : []) {
    const raw = recordOf(item)
    const key = text(raw.key)
    const op = text(raw.op) as FilterOp
    if (!keys.has(key)) throw new Error(`筛选列「${key}」不存在`)
    if (!FILTER_OPS.includes(op)) throw new Error(`筛选条件「${op}」无效`)
    if (['gt', 'gte', 'lt', 'lte'].includes(op) && typeOf(key) !== 'number') throw new Error(`列「${key}」不是数值列，不支持「${op}」`)
    if (['before', 'after'].includes(op) && typeOf(key) !== 'date') throw new Error(`列「${key}」不是日期列，不支持「${op}」`)
    filters.push({ key, op, ...(raw.value !== undefined ? { value: raw.value } : {}) })
  }
  const sorts: ViewSort[] = []
  for (const item of Array.isArray(input.sorts) ? input.sorts : []) {
    const raw = recordOf(item)
    const key = text(raw.key)
    if (!keys.has(key)) throw new Error(`排序列「${key}」不存在`)
    sorts.push({ key, direction: raw.direction === 'desc' ? 'desc' : 'asc' })
  }
  const groupBy = text(input.groupBy) || undefined
  if (groupBy && !keys.has(groupBy)) throw new Error(`分组列「${groupBy}」不存在`)
  const aggregates: Record<string, AggregateOp> = {}
  for (const [key, op] of Object.entries(recordOf(input.aggregates))) {
    if (!keys.has(key)) throw new Error(`聚合列「${key}」不存在`)
    if (!AGGREGATE_OPS.includes(op as AggregateOp)) throw new Error(`聚合函数「${String(op)}」无效`)
    aggregates[key] = op as AggregateOp
  }
  return { filters, sorts, ...(groupBy ? { groupBy } : {}), aggregates }
}

/**
 * 日常工作工具：查询招标 → 保存到本地/线上多维表格；标书项目 → 大纲 → 逐章生成 → 导出；
 * 直接读写本地与云端多维表格。
 */
export function dailyTools(service: DailyService, ctx?: Context): ToolDefinition[] {
  // 长任务（全章标书、全套 PPT）优先交给任务管理后台；无 jobs 或无会话时同步执行，返回结果。
  const longRun = async <T>(
    exec: { agent?: { session?: { id?: string } } },
    kind: string,
    label: string,
    work: () => Promise<T>,
  ): Promise<unknown> => {
    if (!ctx) return work()
    const owner = exec.agent?.session?.id
    const task = await runTask(ctx, {
      kind,
      label,
      ...(owner === undefined ? {} : { owner }),
      run: work,
      settle: (result, error) => error
        ? {
          status: 'failed' as const,
          detail: error instanceof Error ? error.message : typeof error === 'string' ? error : JSON.stringify(error),
        }
        : { status: 'completed' as const, result: JSON.stringify(result) },
    })
    return task.mode === 'job'
      ? { taskId: task.jobId, background: true, hint: '任务已在后台运行，可在会话的后台任务分区查看进度或取消，完成后读取结果。' }
      : task.result
  }
  return [
    defineTool({
      name: 'daily_tender_search',
      description: '按关键词在选中的公开招标数据源检索招标信息，返回结构化行（项目、采购人、预算、截止时间、来源链接）。中文：先查数据源目录再搜索；结果可交给 daily_tender_save 落表。英文：Search public tender sources and return structured bidding rows.',
      parameters: {
        keyword: { type: 'string' as const, required: true, description: '查询关键词，如「智慧园区 建设」。' },
        sources: { type: 'array' as const, items: { type: 'string' }, required: true, description: '数据源 key 数组（来自 daily_tender_sources）。' },
        region: { type: 'string' as const, description: '地区过滤，如「江苏」。' },
        days: { type: 'number' as const, description: '只看最近 N 天发布的公告。' },
        limit: { type: 'number' as const, description: '最多返回行数，默认 60。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.tenderSearch(args)),
    }),
    defineTool({
      name: 'daily_tender_sources',
      description: '列出招标数据源目录（内置公开渠道 + 用户自定义站点）。中文：搜索前先确认可用的数据源 key。英文：List tender data sources and their keys.',
      parameters: {},
      output,
      deferLoading: true,
      execute: async () => jsonValue(await service.state()),
    }),
    defineTool({
      name: 'daily_tender_save',
      description: '把查询到的招标行保存到本地或云端多维表格（按项目名称 + 采购人幂等）。中文：target=local 存本机，target=cloud 存平台（需先登录平台账号）。英文：Persist tender rows into a local or cloud data table.',
      parameters: {
        rows: { type: 'array' as const, items: { type: 'object', additionalProperties: true } as const, required: true, description: 'daily_tender_search 返回的 rows。' },
        target: { type: 'string' as const, enum: ['local', 'cloud'], required: true, description: '保存去向。' },
        tableId: { type: 'number' as const, description: '已有表 id；省略则按 tableName 新建。' },
        tableName: { type: 'string' as const, description: '新表名称。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.saveRows({
        rows: rowsOf(args.rows),
        target: args.target === 'cloud' ? 'cloud' : 'local',
        tableId: idOf(args.tableId),
        tableName: text(args.tableName),
      })),
    }),
    defineTool({
      name: 'daily_bid_project_create',
      description: '新建标书项目：粘贴招标文件原文并设定目标字数范围。中文：返回项目 id 后调用 daily_bid_outline。英文：Create a bid document project from tender text and a target word range.',
      parameters: {
        title: { type: 'string' as const, description: '项目标题。' },
        tenderText: { type: 'string' as const, required: true, description: '招标文件原文。' },
        targetMin: { type: 'number' as const, description: '目标最少字数。' },
        targetMax: { type: 'number' as const, description: '目标最多字数。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.bid.create(args)),
    }),
    defineTool({
      name: 'daily_bid_outline',
      description: '从招标文件读取应标大纲（读不到就自动生成）；用户可在大纲页修改并确认。中文：id 必填；确认前不能生成章节。英文：Extract or generate the bid outline for a project.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '标书项目 id。' },
        targetMin: { type: 'number' as const, description: '覆盖目标最少字数。' },
        targetMax: { type: 'number' as const, description: '覆盖目标最多字数。' },
        forceGenerate: { type: 'boolean' as const, description: 'true 时不读原文，直接按常规结构生成。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.bid.outline(idOf(args.id), args)),
    }),
    defineTool({
      name: 'daily_bid_section_generate',
      description: '生成标书的一个章节（需先确认大纲）。中文：章节可绑定技能与知识库；提示词可改。英文：Generate one confirmed bid section with its prompt, skills and knowledge bindings.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '标书项目 id。' },
        sectionId: { type: 'string' as const, required: true, description: '章节 id。' },
        prompt: { type: 'string' as const, description: '本章提示词（覆盖默认值，不改存储）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(
        await service.bid.generateSection(idOf(args.id), text(args.sectionId), { prompt: args.prompt }),
      ),
    }),
    defineTool({
      name: 'daily_bid_generate_all',
      description: '依次生成标书项目里所有未完成章节（需先确认大纲）。中文：单章失败不影响其它章节。英文：Generate every unfinished bid section.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '标书项目 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>, exec) => jsonValue(await longRun(exec, 'insight.bid', '生成标书全部章节', () => service.bid.generateAll(idOf(args.id)))),
    }),
    defineTool({
      name: 'daily_tender_match',
      description: '按企业信息给已检索到的招标行打契合度分（业务/地区/金额/资质），返回排序后的行与命中理由。中文：先 daily_tender_search 再匹配；纯规则可解释。英文：Score retrieved tender rows against a company profile and rank them.',
      parameters: {
        rows: { type: 'array' as const, items: { type: 'object', additionalProperties: true } as const, required: true, description: 'daily_tender_search 返回的 rows。' },
        name: { type: 'string' as const, description: '企业名称。' },
        business: { type: 'string' as const, description: '主营业务 / 擅长领域，空格分隔。' },
        region: { type: 'string' as const, description: '所在地区，如「江苏」。' },
        minBudget: { type: 'number' as const, description: '项目金额下限（万元）。' },
        maxBudget: { type: 'number' as const, description: '项目金额上限（万元）。' },
        qualifications: { type: 'string' as const, description: '资质或关键词，空格分隔。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(service.matchRows(args)),
    }),
    defineTool({
      name: 'daily_tender_review_create',
      description: '新建招标解析审查项目：粘贴招标文件原文。中文：返回 id 后调用 daily_tender_review_analyze。英文：Create a tender review project from the tender text.',
      parameters: {
        title: { type: 'string' as const, description: '项目标题。' },
        tenderText: { type: 'string' as const, required: true, description: '招标文件原文。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.tenderReview.create(args)),
    }),
    defineTool({
      name: 'daily_tender_review_analyze',
      description: '解析并审查招标文件：抽取要求清单、评分办法、时间节点，并检查合规性、歧视性/排他性、评分办法、完整性与前后矛盾。中文：结果可用 daily_tender_review_export 导出报告。英文：Parse and audit a tender document into requirements and findings.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '招标解析项目 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>, exec) => jsonValue(await longRun(exec, 'insight.bid', '解析审查招标文件', () => service.tenderReview.analyze(idOf(args.id)))),
    }),
    defineTool({
      name: 'daily_tender_review_export',
      description: '导出招标文件审查报告（Markdown 或 Word 字节）。中文：format=word 返回 docx 的 base64 与文件名。英文：Export the tender review report as Markdown or Word.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '招标解析项目 id。' },
        format: { type: 'string' as const, description: 'markdown（缺省）或 word。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(exportValue(service.tenderReview.export(idOf(args.id), text(args.format) || 'markdown'))),
    }),
    defineTool({
      name: 'daily_tender_profile_infer',
      description: '由企业历史中标/项目记录推断画像（业务、地区、金额区间），纯规则可解释。中文：records 每项含 projectName，可选 category/region/amount。英文：Infer a company profile from historical award records.',
      parameters: {
        name: { type: 'string' as const, description: '企业名称。' },
        records: { type: 'array' as const, items: { type: 'object', additionalProperties: true } as const, required: true, description: '历史记录数组。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(service.inferCompanyProfile(args)),
    }),
    defineTool({
      name: 'daily_tender_company_overview',
      description: '企业中标画像：按企业名过滤检索行，出年份/地区/行业/金额段分布。中文：先 daily_tender_search。英文：Summarize a company award profile by year, region, industry and amount band.',
      parameters: {
        company: { type: 'string' as const, required: true, description: '企业名称。' },
        rows: { type: 'array' as const, items: { type: 'object', additionalProperties: true } as const, required: true, description: 'daily_tender_search 返回的 rows。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(service.awardOverview(args)),
    }),
    defineTool({
      name: 'daily_tender_subscription',
      description: '标讯订阅与商机日报：action=save 保存条件、list 列出、run 生成一页式清单、remove 删除、schedule 挂定时任务。中文：run 会按条件重新检索并去重。英文：Manage tender subscriptions and generate opportunity briefings.',
      parameters: {
        action: { type: 'string' as const, enum: ['save', 'list', 'run', 'remove', 'schedule'], required: true, description: '要执行的动作。' },
        id: { type: 'number' as const, description: '订阅 id（run/remove/schedule 用）。' },
        name: { type: 'string' as const, description: '订阅名称（save 用）。' },
        keyword: { type: 'string' as const, description: '关键词（save 必填）。' },
        region: { type: 'string' as const, description: '地区。' },
        days: { type: 'number' as const, description: '只看最近 N 天。' },
        minBudget: { type: 'number' as const, description: '金额下限（万元）。' },
        cron: { type: 'string' as const, description: '定时 cron（5 段），如 0 9 * * *。' },
        sources: { type: 'array' as const, items: { type: 'string' }, description: '数据源 key 数组。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const action = text(args.action)
        if (action === 'save') return jsonValue(await service.tenderSubscriptions.save(args))
        if (action === 'list') return jsonValue(service.tenderSubscriptions.list())
        if (action === 'run') return jsonValue(await service.tenderSubscriptions.run(idOf(args.id)))
        if (action === 'remove') return jsonValue(await service.tenderSubscriptions.remove(idOf(args.id)))
        if (action === 'schedule') return jsonValue(await service.tenderSubscriptions.schedule(idOf(args.id)))
        throw new Error('未知动作：' + action)
      },
    }),
    defineTool({
      name: 'daily_tender_review_diff',
      description: '招标解析项目重新解析后，对比与上一版的要求清单、审查发现、评分办法和时间节点变化。英文：Show clause changes between the latest and previous tender review.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '招标解析项目 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(service.tenderReview.diff(idOf(args.id))),
    }),
    defineTool({
      name: 'daily_bid_review',
      description: '标书质量审查：对照招标文件检查已生成的投标文件的合规性、查重、核对与一致性，返回得分、维度与问题清单。中文：需已有章节正文。英文：Audit a generated bid document for compliance, duplication, cross-check and consistency.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '标书项目 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>, exec) => jsonValue(await longRun(exec, 'insight.bid', '标书质量审查', () => service.bid.review(idOf(args.id)))),
    }),
    defineTool({
      name: 'daily_bid_review_export',
      description: '导出标书质量审查报告（Markdown 或 Word 字节）。英文：Export the bid quality review report as Markdown or Word.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '标书项目 id。' },
        format: { type: 'string' as const, description: 'markdown（缺省）或 word。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(exportValue(service.bid.exportReview(idOf(args.id), text(args.format) || 'markdown'))),
    }),
    defineTool({
      name: 'daily_word_project_create',
      description: '新建 Word 文档：只给标题就创建空白 A4 文档，直接可编辑。英文：Create a blank editable A4 Word document.',
      parameters: {
        title: { type: 'string' as const, description: '文档标题。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.word.create({ title: args.title })),
    }),
    defineTool({
      name: 'daily_word_import',
      description: '把 Markdown 或纯文本导入 Word 文档，按标题、列表、表格、引用解析成块。mode=append 追加，缺省替换整篇。英文：Import Markdown or plain text into blocks, replacing or appending.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
        text: { type: 'string' as const, required: true, description: '要导入的正文。' },
        format: { type: 'string' as const, description: 'markdown（缺省）或 text。' },
        mode: { type: 'string' as const, description: 'append 追加；缺省替换。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.word.importText(
        idOf(args.id), { text: args.text, format: args.format, mode: args.mode },
      )),
    }),
    defineTool({
      name: 'daily_word_generate',
      description: '让 AI 起草整篇 Word 文档（块级模型），返回文档与失败项。中文：主题或指令二选一即可。英文：Draft the whole document as blocks; returns the doc and failures.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
        topic: { type: 'string' as const, description: '文档主题。' },
        instruction: { type: 'string' as const, description: '额外的写作要求。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>, exec) => jsonValue(await longRun(exec, 'insight.word', 'AI 起草 Word 文档', () => service.word.generateDoc(idOf(args.id), { topic: args.topic, instruction: args.instruction }))),
    }),
    defineTool({
      name: 'daily_word_apply',
      description: '用自然语言指令修改 Word 文档：可限定某个块或一段选区，支持替换文本、改样式/格式、重写表格与查找替换；返回 diff 摘要与检查结果，dryRun 只预览。英文：Apply a natural-language edit to a block or selection, including table and find/replace operations; dryRun previews.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
        instruction: { type: 'string' as const, required: true, description: '要怎么改，如「把第二段改得更简洁」。' },
        blockId: { type: 'string' as const, description: '只在某个块内修改。' },
        selection: { type: 'object' as const, additionalProperties: true, description: '块内选区 { blockId, start, end }。' },
        dryRun: { type: 'boolean' as const, description: 'true 时只返回预览。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.word.applyInstruction(idOf(args.id), {
        instruction: args.instruction,
        blockId: args.blockId,
        selection: args.selection,
        dryRun: args.dryRun === true,
      })),
    }),
    defineTool({
      name: 'daily_word_block_update',
      description: '直接修改 Word 的一个块（文本、样式、对齐等），不调用模型。英文：Update one block directly without the model.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
        blockId: { type: 'string' as const, required: true, description: '块 id。' },
        patch: { type: 'object' as const, additionalProperties: true, required: true, description: '块补丁，如 { text } 或 { style }。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(
        await service.word.updateBlock(idOf(args.id), text(args.blockId), args.patch),
      ),
    }),
    defineTool({
      name: 'daily_word_check',
      description: '检查 Word 文档质量：标题层级跳级、重复标题、占位文本、空表、过长段落与空段落堆积。中文：返回 issues 与 counts，可按 blockId 定位。英文：Check a Word document for structural and content issues.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
      },
      output,
      deferLoading: true,
      execute: (args: Record<string, unknown>) => Promise.resolve(jsonValue(service.word.check(idOf(args.id)))),
    }),
    defineTool({
      name: 'daily_word_format',
      description: '对 Word 文档执行智能排版：识别主标题/副标题与一至四级标题，统一正文与表格样式，处理附件分页、落款、中文标点、空行与页面边距。中文：preset 可选 official（公文）/ report（报告）/ clean（简洁整理）。英文：Format a Word document with smart heading, body, table, attachment, signature, punctuation and page layout rules.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
        preset: { type: 'string' as const, enum: ['official', 'report', 'clean'], description: '排版预设：official 公文、report 报告、clean 简洁整理。' },
        normalizePunctuation: { type: 'boolean' as const, description: '是否规范化中文标点（默认 true）。' },
        blankLineMode: { type: 'string' as const, enum: ['delete-single', 'keep-single', 'preserve'], description: '空行处理：delete-single 删除单个空行并把连续空行压为 1；keep-single 保留一个；preserve 不改。' },
        formatTables: { type: 'boolean' as const, description: '是否统一表格字体字号、表头与对齐。' },
        smartTableAlign: { type: 'boolean' as const, description: '表格智能对齐：表头/序号/短文本居中，数字靠右，长文本靠左。' },
        formatAttachments: { type: 'boolean' as const, description: '是否识别附件标识并分页。' },
        formatSignature: { type: 'boolean' as const, description: '是否识别并右对齐机关落款与日期。' },
        normalizeDate: { type: 'boolean' as const, description: '是否把落款日期统一为 YYYY年M月D日。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.word.format(idOf(args.id), {
        ...(typeof args.preset === 'string' ? { preset: args.preset } : {}),
        ...(typeof args.normalizePunctuation === 'boolean' ? { normalizePunctuation: args.normalizePunctuation } : {}),
        ...(typeof args.blankLineMode === 'string' ? { blankLineMode: args.blankLineMode } : {}),
        ...(typeof args.formatTables === 'boolean' ? { formatTables: args.formatTables } : {}),
        ...(typeof args.smartTableAlign === 'boolean' ? { smartTableAlign: args.smartTableAlign } : {}),
        ...(typeof args.formatAttachments === 'boolean' ? { formatAttachments: args.formatAttachments } : {}),
        ...(typeof args.formatSignature === 'boolean' ? { formatSignature: args.formatSignature } : {}),
        ...(typeof args.normalizeDate === 'boolean' ? { normalizeDate: args.normalizeDate } : {}),
      })),
    }),
    defineTool({
      name: 'daily_word_less_ai_tone',
      description: '对 Word 文档做“去AI味”：检测提示语冒号、翻案腔对举、起手式、翻译腔、顿号密集并列、近义词轮换、同构句式、破折号和分号等问题；改写在保留事实与数字的前提下只做最小改写，可先检测预览再应用。中文：action=detect 只返回检测报告，action=rewrite 才按等级改写并可撤销。英文：Detect and conservatively rewrite AI-sounding patterns in a Word document; detect returns a report and rewrite applies minimal edits.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
        action: { type: 'string' as const, enum: ['detect', 'rewrite'], description: 'detect 只检测；rewrite 检测并改写。' },
        levels: { type: 'array' as const, items: { type: 'string', enum: ['A', 'B', 'C', 'F', 'H'] }, description: '改写等级，默认 A/B/F；C/H 默认只报告。' },
        dryRun: { type: 'boolean' as const, description: 'rewrite 时 true 只返回改写预览，不写入文档。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const id = idOf(args.id)
        if (args.action !== 'rewrite') return jsonValue(service.word.aiToneDetect(id))
        return jsonValue(await service.word.rewriteAiTone(id, {
          levels: args.levels,
          dryRun: args.dryRun === true,
        }))
      },
    }),
    defineTool({
      name: 'daily_word_toc',
      description: '为 Word 文档插入或更新目录域：按标题层级生成目录条目。中文：action=insert 插入目录块，action=update 刷新目录条目。英文：Insert or refresh a table-of-contents field in a Word document.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
        action: { type: 'string' as const, enum: ['insert', 'update'], description: 'insert 插入新目录；update 刷新已有目录。' },
        index: { type: 'number' as const, description: '插入位置（0 起），默认开头。' },
        blockId: { type: 'string' as const, description: 'update 时指定目录块 id。' },
        title: { type: 'string' as const, description: '目录标题，默认「目录」。' },
        minLevel: { type: 'number' as const, description: '最小标题级别（1-6）。' },
        maxLevel: { type: 'number' as const, description: '最大标题级别（1-6）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const id = idOf(args.id)
        if (args.action === 'update') return jsonValue(await service.word.updateToc(id, args.blockId))
        return jsonValue(await service.word.insertToc(id, {
          ...(args.index === undefined ? {} : { index: args.index }),
          ...(args.title === undefined ? {} : { title: args.title }),
          ...(args.minLevel === undefined ? {} : { minLevel: args.minLevel }),
          ...(args.maxLevel === undefined ? {} : { maxLevel: args.maxLevel }),
        }))
      },
    }),
    defineTool({
      name: 'daily_word_comment',
      description: '管理 Word 文档批注：添加、修改、解决或删除。中文：action=add/update/remove，按 blockId 或 commentId 操作。英文：Add, update, resolve or remove comments in a Word document.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
        action: { type: 'string' as const, enum: ['add', 'update', 'remove'], description: '批注操作。' },
        blockId: { type: 'string' as const, description: 'add 时目标块 id。' },
        commentId: { type: 'string' as const, description: 'update/remove 时批注 id。' },
        text: { type: 'string' as const, description: '批注内容。' },
        author: { type: 'string' as const, description: '批注作者。' },
        quote: { type: 'string' as const, description: '引用片段。' },
        resolved: { type: 'boolean' as const, description: 'update 时是否标记已解决。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const id = idOf(args.id)
        if (args.action === 'update') return jsonValue(await service.word.updateComment(id, text(args.commentId), { text: args.text, resolved: args.resolved }))
        if (args.action === 'remove') return jsonValue(await service.word.removeComment(id, text(args.commentId)))
        return jsonValue(await service.word.addComment(id, {
          blockId: args.blockId, text: args.text, author: args.author, quote: args.quote,
        }))
      },
    }),
    defineTool({
      name: 'daily_word_revisions',
      description: '审阅 Word 修订：开启/关闭修订模式，列出待审阅修订，或接受/拒绝某条修订。中文：action=list/track/accept/reject。英文：List or review tracked changes in a Word document, toggle track-changes mode, or accept/reject one revision.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
        action: { type: 'string' as const, enum: ['list', 'track', 'accept', 'reject'], description: '修订操作。' },
        revisionId: { type: 'string' as const, description: 'accept/reject 的修订 id。' },
        enabled: { type: 'boolean' as const, description: 'track 时是否开启修订模式。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const id = idOf(args.id)
        if (args.action === 'track') return jsonValue(await service.word.setTrackChanges(id, args.enabled === true))
        if (args.action === 'accept') return jsonValue(await service.word.acceptRevision(id, text(args.revisionId)))
        if (args.action === 'reject') return jsonValue(await service.word.rejectRevision(id, text(args.revisionId)))
        return jsonValue(service.word.trackedRevisions(id))
      },
    }),
    defineTool({
      name: 'daily_word_properties',
      description: '设置 Word 文档属性：主题、作者、关键词、分类、公司、备注与最后修改者。中文：写入 DOCX 的 core/app 属性。英文：Update Word document properties (subject, author, keywords, category, company, description).',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
        subject: { type: 'string' as const, description: '主题。' },
        author: { type: 'string' as const, description: '作者。' },
        keywords: { type: 'string' as const, description: '关键词。' },
        category: { type: 'string' as const, description: '分类。' },
        company: { type: 'string' as const, description: '公司。' },
        description: { type: 'string' as const, description: '备注说明。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.word.updateProperties(idOf(args.id), args)),
    }),
    defineTool({
      name: 'daily_word_mail_merge',
      description: 'Word 邮件合并：把文档里的 {{字段}} 按行数据替换，返回每行结果文档；commit=true 时批量保存为新文档。中文：rows 为对象数组，每项包含字段键值。英文：Mail-merge {{field}} placeholders with row objects and optionally save merged documents.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 模板文档 id。' },
        rows: { type: 'array' as const, items: { type: 'object' as const, additionalProperties: true }, required: true, description: '合并数据行（对象数组）。' },
        commit: { type: 'boolean' as const, description: 'true 时把每行合并结果保存为新文档。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.word.mailMerge(idOf(args.id), {
        rows: args.rows,
        commit: args.commit === true,
      })),
    }),
    defineTool({
      name: 'daily_pdf_to_office',
      description: '把 AI PDF 文档转换为 AI Word、Excel 或 PPT 项目并返回新项目 id。中文：target=word/excel/ppt；PDF 文字会按页转换为文档段落、表格行或幻灯片。英文：Convert an AI PDF document into a new Word, Excel or PPT project and return its id.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PDF 文档 id（来自 pdf/list）。' },
        target: { type: 'string' as const, enum: ['word', 'excel', 'ppt'], required: true, description: '目标编辑器：word / excel / ppt。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.convertPdfToOffice(
        idOf(args.id),
        args.target === 'word' ? 'word' : args.target === 'excel' ? 'excel' : 'ppt',
      )),
    }),
    defineTool({
      name: 'daily_pdf_outline',
      description: '按章节纲要读取 AI PDF：不传 page 时返回各节起始页、标题、字数与首段；传 page 时返回该节全文。中文：先看纲要，再按节读取，避免一次读入整份 PDF。英文: Read an AI PDF by section outline, or one section by its start page.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PDF 文档 id（来自 pdf/list）。' },
        page: { type: 'number' as const, description: '节的起始页（1 起）；省略时只返回纲要。' },
        maxSections: { type: 'number' as const, description: '纲要最多节数，0 表示全部。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const { pages } = await service.pdf.text(idOf(args.id))
        if (args.page !== undefined) return jsonValue({ page: idOf(args.page), text: pdfSectionText(pages, idOf(args.page)) })
        return jsonValue({ pages: pdfPageNumbers(pages), sections: pdfOutline(pages, idOf(args.maxSections)) })
      },
    }),
    defineTool({
      name: 'daily_office_search',
      description: '跨本地 AI Word / Excel / PPT / PDF 文档库全文检索，返回类型、id、标题、命中位置、摘要与分数。' +
        '中文：多个关键词用空格分隔，结果里的 id 可直接交给对应文档工具继续处理。' +
        '英文：Full-text search across local AI Word, Excel, PPT and PDF libraries and return ranked hits.',
      parameters: {
        query: { type: 'string' as const, required: true, description: '检索词；多个词以空格分隔。' },
        kinds: { type: 'array' as const, items: { type: 'string', enum: ['word', 'excel', 'ppt', 'pdf'] }, description: '只搜指定类型；省略搜全部。' },
        limit: { type: 'number' as const, description: '最多返回条数，默认 20，上限 100。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.searchOffice({
        query: text(args.query),
        kinds: args.kinds,
        limit: idOf(args.limit) || 20,
      })),
    }),
    defineTool({
      name: 'daily_office_ask',
      description: '基于本机 AI Word / Excel / PPT / PDF 文档库回答问题，先全文检索取证再生成带引用的答复。' +
        '中文：只依据取证片段回答，返回 answer、citations 与 sources，便于核对原文。' +
        '英文：Answer a question from local AI Word, Excel, PPT and PDF libraries with retrieval-grounded citations.',
      parameters: {
        question: { type: 'string' as const, required: true, description: '要回答的问题。' },
        kinds: { type: 'array' as const, items: { type: 'string', enum: ['word', 'excel', 'ppt', 'pdf'] }, description: '只检索指定类型；省略检索全部。' },
        limit: { type: 'number' as const, description: '取证候选数，默认 12。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.askOffice({
        question: text(args.question),
        kinds: args.kinds,
        limit: idOf(args.limit) || 12,
      })),
    }),
    defineTool({
      name: 'daily_excel_audit',
      description: '审计 AI Excel 工作簿：错误值、自引用与循环引用、外部引用、缺失工作表、重复表头、空白行与合并区域问题。' +
        '中文：返回 issues 与计数，可按 sheet/cell 定位。英文：Audit an AI Excel workbook for formula and structure issues.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Excel 项目 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(service.auditExcel(idOf(args.id))),
    }),
    defineTool({
      name: 'daily_word_insights',
      description: '分析 AI Word 文档的可读性与结构：段落/表格/字数、阅读时长、标题层级、最长段落、占位符、重复短语与问题清单。' +
        '中文：返回 issues 便于后续修复。英文：Analyze a Word document structure, readability and issues.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(service.wordInsights(idOf(args.id))),
    }),
    defineTool({
      name: 'daily_word_diff',
      description: '对比两篇 AI Word 文档的块序列，返回 added / removed / changed 及前后文本。' +
        '中文：用于改稿审阅与版本对照。英文：Diff two Word documents by block sequence.',
      parameters: {
        beforeId: { type: 'number' as const, required: true, description: '旧版本文档 id。' },
        afterId: { type: 'number' as const, required: true, description: '新版本文档 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(service.diffWord(idOf(args.beforeId), idOf(args.afterId))),
    }),
    defineTool({
      name: 'daily_ppt_outline',
      description: '把 AI PPT 演示文稿导出为 Markdown 大纲；或把 Markdown 大纲解析成可新建页面的结构化输入。' +
        '中文：action=export 需要 id；action=import 需要 markdown。英文：Export a PPT deck to Markdown outline or parse Markdown into slide inputs.',
      parameters: {
        action: { type: 'string' as const, enum: ['export', 'import'], required: true, description: 'export 导出 / import 解析。' },
        id: { type: 'number' as const, description: 'action=export 时的 PPT 项目 id。' },
        markdown: { type: 'string' as const, description: 'action=import 时的 Markdown 大纲。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(
        args.action === 'import'
          ? service.pptOutlineImport(text(args.markdown))
          : service.pptOutline(idOf(args.id)),
      ),
    }),
    defineTool({
      name: 'daily_pdf_text_diff',
      description: '逐页逐行对比两份 AI PDF 的文本，返回页状态、行级 added/removed/changed 与计数。' +
        '中文：比 pdf/compare 更细，适合合同与版本审阅。英文：Line-level text diff between two PDFs.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '左侧 PDF id。' },
        otherId: { type: 'number' as const, required: true, description: '右侧 PDF id。' },
        maxEntries: { type: 'number' as const, description: '最多保留的页条目，默认 500。' },
        ignoreWhitespace: { type: 'boolean' as const, description: '是否忽略空白差异，默认 true。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.diffPdf(idOf(args.id), idOf(args.otherId), {
        maxEntries: idOf(args.maxEntries) || 500,
        ignoreWhitespace: args.ignoreWhitespace !== false,
      })),
    }),
    defineTool({
      name: 'daily_subtitle_convert',
      description: '字幕格式互转：SRT / VTT / ASS 自动识别源格式并输出目标格式。中文：返回时间轴与转换后的全文。英文：Convert subtitle files between SRT, VTT and ASS.',
      parameters: {
        text: { type: 'string' as const, required: true, description: '源字幕文本。' },
        to: { type: 'string' as const, enum: ['srt', 'vtt', 'ass'], required: true, description: '目标格式。' },
        from: { type: 'string' as const, enum: ['srt', 'vtt', 'ass'], description: '源格式；省略自动识别。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(service.convertSubtitleText(
        text(args.text),
        args.to === 'vtt' ? 'vtt' : args.to === 'ass' ? 'ass' : 'srt',
        args.from === 'vtt' ? 'vtt' : args.from === 'ass' ? 'ass' : args.from === 'srt' ? 'srt' : undefined,
      )),
    }),
    defineTool({
      name: 'daily_novel',
      description: '小说创作工作流：6 问定位、章节规划、写章提示词、章节体检（字数/对话/长段/AI味）与导入 Word。' +
        '中文：action=plan 规划；prompt 生成写章提示词；check 体检 markdown；import 把设定或章节写进 Word（需 wordId）。' +
        '英文：Plan, prompt, check and import a serialized novel into Word.',
      parameters: {
        action: { type: 'string' as const, enum: ['plan', 'prompt', 'check', 'import'], required: true, description: '操作。' },
        emotion: { type: 'string' as const, description: '情绪标签：打脸爽文/极致虐恋/爆笑反套路/悬疑惊悚/治愈甜宠/脑洞大开。' },
        genre: { type: 'string' as const, description: '题材：悬疑推理/现代言情/古代言情/奇幻玄幻/科幻未来/武侠仙侠/历史架空/都市现实。' },
        lead: { type: 'string' as const, description: '主角结构：男主独角戏/女主独角戏/双主角/群像。' },
        twist: { type: 'string' as const, description: '核心反差点，如扮猪吃虎、马甲掉落。' },
        conflict: { type: 'string' as const, description: '核心冲突，如查明真相、复仇雪恨。' },
        targetWords: { type: 'number' as const, description: '目标总字数。' },
        chapter: { type: 'number' as const, description: 'prompt 时的章节序号（1 起）。' },
        outline: { type: 'string' as const, description: 'prompt 时的本章细纲。' },
        previousTail: { type: 'string' as const, description: 'prompt 时的上一章结尾。' },
        markdown: { type: 'string' as const, description: 'check/import 的小说 Markdown。' },
        title: { type: 'string' as const, description: 'import 时的文档标题。' },
        wordId: { type: 'number' as const, description: 'import 的目标 Word 文档 id。' },
        preset: { type: 'string' as const, enum: ['male', 'female'], description: 'check 的字数档：male 2500-3000，默认 2200-2500。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.novel({
        action: args.action === 'plan' ? 'plan' : args.action === 'prompt' ? 'prompt' : args.action === 'import' ? 'import' : 'check',
        gene: {
          emotion: text(args.emotion), genre: text(args.genre), lead: text(args.lead),
          twist: text(args.twist), conflict: text(args.conflict), targetWords: idOf(args.targetWords),
        },
        chapter: idOf(args.chapter),
        outline: text(args.outline),
        previousTail: text(args.previousTail),
        markdown: text(args.markdown),
        title: text(args.title),
        wordId: idOf(args.wordId),
        preset: text(args.preset),
      })),
    }),
    defineTool({
      name: 'daily_writer',
      description: '写作工具：小说故事圣经/卷规划/九维审查、公众号长文审查与提示词、法律起诉状、论文图表。' +
        '中文：action=novel-bible|novel-volume|novel-review|article-review|article-prompt|legal-templates|legal-draft|academic-figure。' +
        '英文：Writing toolkit for novels, WeChat-style articles, legal complaints and academic figures.',
      parameters: {
        action: {
          type: 'string' as const, required: true,
          enum: ['novel-bible', 'novel-volume', 'novel-review', 'article-review', 'article-prompt', 'legal-templates', 'legal-draft', 'academic-figure'],
          description: '要执行的动作。',
        },
        title: { type: 'string' as const, description: '小说/文章标题。' },
        volume: { type: 'number' as const, description: '卷号。' },
        from: { type: 'number' as const, description: '起始章。' },
        to: { type: 'number' as const, description: '结束章。' },
        markdown: { type: 'string' as const, description: '章节正文或故事圣经 Markdown。' },
        outline: { type: 'string' as const, description: 'novel-review 的章节 Markdown。' },
        preset: { type: 'string' as const, enum: ['male', 'female'], description: '字数档。' },
        body: { type: 'string' as const, description: 'article-review 的正文。' },
        topic: { type: 'string' as const, description: 'article-prompt 的选题。' },
        angle: { type: 'string' as const, description: 'article-prompt 的角度。' },
        details: { type: 'object' as const, additionalProperties: true, description: 'legal-draft 的要素名 → 值。' },
        cause: { type: 'string' as const, description: 'legal-draft 的案由。' },
        description: { type: 'string' as const, description: 'legal-draft 的案件描述（识别案由）。' },
        figure: { type: 'object' as const, additionalProperties: true, description: 'academic-figure 的输入（type/categories/series/journal 等）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const action = text(args.action)
        if (action === 'novel-bible') return jsonValue(service.novel({ action: 'bible', title: text(args.title) }))
        if (action === 'novel-volume') {
          return jsonValue(service.novel({
            action: 'volume', volume: idOf(args.volume) || 1, from: idOf(args.from) || 1, to: idOf(args.to) || 10,
          }))
        }
        if (action === 'novel-review') {
          return jsonValue(service.novel({
            action: 'review', outline: text(args.outline), markdown: text(args.markdown),
            ...(text(args.preset) === 'male' ? { preset: 'male' } : {}),
          }))
        }
        if (action === 'article-review') return jsonValue(service.reviewArticleDraft(text(args.title), text(args.body)))
        if (action === 'article-prompt') return jsonValue(service.articleWritingPrompt(text(args.topic), text(args.angle)))
        if (action === 'legal-templates') return jsonValue(service.lawsuit({ action: 'templates' }))
        if (action === 'legal-draft') {
          return jsonValue(service.lawsuit({
            action: 'draft', details: recordOf(args.details), cause: text(args.cause), description: text(args.description),
          }))
        }
        return jsonValue(service.academicFigure(recordOf(args.figure) as never))
      },
    }),
    defineTool({
      name: 'daily_gongwen_layout',
      description: '按 GB/T 9704-2012 识别 AI Word 公文的段落角色（标题/主送/正文/落款/附件/附注）并给出字号字体版式建议。中文：返回文种与每段版式。英文：Classify and lay out a Chinese official document per GB/T 9704-2012.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(service.gongwenLayout(idOf(args.id))),
    }),
    defineTool({
      name: 'daily_gongwen_apply',
      description: '把 GB/T 9704-2012 公文格式直接应用到 AI Word 文档：标题小标宋二号居中，正文仿宋三号两端对齐首行缩进两字，一级标题黑体、二级楷体，落款与日期右对齐，并设置公文版心。中文：一键成文并返回排版结果。英文：Apply the Chinese official-document layout to a Word file in place.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.applyGongwen(idOf(args.id))),
    }),
    defineTool({
      name: 'daily_sensitive_preview',
      description: '预览文本中的敏感信息（身份证、手机号、银行卡、邮箱）并生成打码后的文本，不写回任何文档。中文：返回命中清单、分类计数与脱敏样例。英文：Preview PII matches and a masked copy without touching any document.',
      parameters: {
        text: { type: 'string' as const, required: true, description: '要检查的文本。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(service.sensitivePreview(text(args.text))),
    }),
    defineTool({
      name: 'daily_summarize',
      description: '用宿主模型总结长文：自动识别格式（要点/TL;DR/关键结论/待办/高管摘要/会议/邮件/对话/章节/ELI5/递进），支持指定字数、语言与重点。' +
        '中文：plan=true 只返回分块与提示词，不调用模型。英文：Summarize long content with the host model in many formats, with optional length, language and focus.',
      parameters: {
        text: { type: 'string' as const, required: true, description: '要摘要的原文。' },
        format: { type: 'string' as const, enum: ['bullets', 'tldr', 'takeaways', 'action-items', 'executive', 'meeting', 'email', 'thread', 'chapter', 'eli5', 'progressive'], description: '摘要格式；省略自动识别。' },
        length: { type: 'number' as const, description: '目标字数；省略按格式默认。' },
        language: { type: 'string' as const, description: '输出语言，默认中文。' },
        focus: { type: 'string' as const, description: '重点关注的内容，如“风险与数字”。' },
        plan: { type: 'boolean' as const, description: 'true 时只规划，不调用模型。' },
        parserSelection: { type: 'object' as const, additionalProperties: true, description: '本次使用的模型 { provider, model }；省略用默认模型。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>, exec) => {
        const request = {
          text: text(args.text),
          ...(text(args.format) ? { format: text(args.format) as never } : {}),
          ...(idOf(args.length) ? { length: idOf(args.length) } : {}),
          ...(text(args.language) ? { language: text(args.language) } : {}),
          ...(text(args.focus) ? { focus: text(args.focus) } : {}),
        }
        if (args.plan === true) return jsonValue(service.summaryPlan(request))
        return jsonValue(await longRun(exec, 'insight.summary', '生成摘要', () =>
          service.summarize(request, recordOf(args.parserSelection) as never)))
      },
    }),
    defineTool({
      name: 'daily_pdf_fill_form',
      description: '填写 AI PDF 的表单字段：按字段名写入值，可再扁平化。中文：先用 pdf/fields 查看可用字段；字段不存在会报错并列出可用字段。英文：Fill AcroForm fields of a PDF by name, optionally flattening afterwards.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PDF 文档 id。' },
        values: { type: 'object' as const, additionalProperties: true, required: true, description: '字段名 → 值（对象）。' },
        flatten: { type: 'boolean' as const, description: '填写后是否扁平化去掉交互控件。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.pdf.fillForm(
        idOf(args.id),
        recordOf(args.values) as Record<string, string>,
        { flatten: args.flatten === true },
      )),
    }),
    defineTool({
      name: 'daily_pdf_ocr',
      description: '对扫描版 PDF 做 OCR 并把可搜索文字层写回文档。中文：pages 可限定页码；需要本机 Tesseract 与语言包，缺失会返回可行动错误。英文：OCR scanned PDF pages and write a searchable text layer back into the document.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PDF 文档 id。' },
        pages: { type: 'array' as const, items: { type: 'number' }, description: '页码数组（1 起）；省略识别全部页。' },
        language: { type: 'string' as const, description: 'Tesseract 语言，如 chi_sim+eng（默认）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>, exec) => jsonValue(await longRun(exec, 'insight.pdf', 'OCR 识别 PDF', () => service.pdf.ocr(idOf(args.id), {
        pages: Array.isArray(args.pages) ? args.pages.map(idOf).filter(page => page > 0) : [],
        ...(text(args.language) ? { language: text(args.language) } : {}),
      }))),
    }),
    defineTool({
      name: 'daily_word_footnote',
      description: '给 AI Word 文档添加脚注：在指定位置插入脚注引用并保存脚注正文。中文：index 省略时追加到末尾，脚注随 DOCX 导出/导入往返。英文：Add a footnote reference and body to a Word document at an optional index.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
        text: { type: 'string' as const, required: true, description: '脚注正文。' },
        index: { type: 'number' as const, description: '插入位置（0 起）；省略追加到末尾。' },
        author: { type: 'string' as const, description: '脚注作者。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.word.addFootnote(idOf(args.id), {
        text: args.text,
        index: args.index,
        author: args.author,
      })),
    }),
    defineTool({
      name: 'daily_word_bookmark',
      description: '给 AI Word 文档添加书签或交叉引用。中文：不传 target 时定义书签；传 target 时插入引用该书签的交叉引用（REF 域）。英文：Add a bookmark, or a cross-reference to an existing bookmark.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
        name: { type: 'string' as const, required: true, description: '书签名（字母开头，字母数字下划线）。' },
        target: { type: 'string' as const, description: '交叉引用的目标书签名；省略则只定义书签。' },
        text: { type: 'string' as const, description: '交叉引用显示文字。' },
        index: { type: 'number' as const, description: '插入位置（0 起）；省略追加到末尾。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.word.addBookmark(idOf(args.id), {
        name: args.name,
        target: args.target,
        text: args.text,
        index: args.index,
      })),
    }),
    defineTool({
      name: 'daily_pdf_edit_text',
      description: '在 AI PDF 的页内文字层里查找并替换文字（区分大小写，可限定页码）。中文：替换为空串即删除；扫描件需先 OCR。英文：Find and replace text inside PDF page content streams, optionally limited to pages.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PDF 文档 id。' },
        find: { type: 'string' as const, required: true, description: '要查找的文字。' },
        replace: { type: 'string' as const, required: true, description: '替换成的文字；空串表示删除。' },
        pages: { type: 'array' as const, items: { type: 'number' }, description: '限定页码（1 起）；省略处理全部页。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.pdf.editText(
        idOf(args.id), text(args.find), text(args.replace),
        { pages: Array.isArray(args.pages) ? args.pages.map(idOf).filter(page => page > 0) : [] },
      )),
    }),
    defineTool({
      name: 'daily_office_merge',
      description: '把另一份文档追加到当前文档：Word 合并块、Excel 合并工作表、PPT 合并页面。中文：kind=word/excel/ppt，同名工作表自动加序号。英文：Append another Word document, Excel workbook or PPT deck into the target project.',
      parameters: {
        kind: { type: 'string' as const, enum: ['word', 'excel', 'ppt'], required: true, description: '文档类型。' },
        id: { type: 'number' as const, required: true, description: '目标项目 id。' },
        otherId: { type: 'number' as const, required: true, description: '被追加的项目 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const id = idOf(args.id)
        const otherId = idOf(args.otherId)
        if (args.kind === 'word') return jsonValue(await service.word.appendDocument(id, otherId))
        if (args.kind === 'excel') return jsonValue(await service.excel.appendWorkbook(id, otherId))
        return jsonValue(await service.ppt.appendDeck(id, otherId))
      },
    }),
    defineTool({
      name: 'daily_excel_list',
      description: '列出本机 AI Excel 项目（标题、工作表数、行列数）。中文：返回项目 id 后可调用 daily_excel_apply。英文：List local AI Excel projects.',
      parameters: {},
      output,
      deferLoading: true,
      execute: () => Promise.resolve(jsonValue(service.excel.list())),
    }),
    defineTool({
      name: 'daily_excel_apply',
      description: '用自然语言指令修改 Excel：模型给出受限操作清单（写值/公式、区域填充、清除、复制、排序、查找替换、冻结窗格、插入行列、改名/加表、样式），校验后落到工作簿。中文：支持 VLOOKUP 等公式；dryRun 只返回变更摘要；可用 daily_excel_check 自检。英文：Apply a natural-language sheet instruction through a validated operation list; dryRun previews changes.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Excel 项目 id。' },
        instruction: { type: 'string' as const, required: true, description: '要完成的表格操作，如「在 E 列用 VLOOKUP 按 A 列编号匹配价格表单价」。' },
        sheet: { type: 'string' as const, description: '目标工作表名；省略时由指令决定。' },
        dryRun: { type: 'boolean' as const, description: 'true 时只返回变更摘要，不写入项目。' },
        baseRevision: { type: 'number' as const, description: '可选：基于的工作簿 revision；与当前不一致时拒绝写入并提示刷新。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.excel.applyInstruction(idOf(args.id), {
        instruction: args.instruction,
        sheet: args.sheet,
        dryRun: args.dryRun === true,
        ...(args.baseRevision === undefined ? {} : { baseRevision: args.baseRevision }),
      })),
    }),
    defineTool({
      name: 'daily_excel_set_cell',
      description: '手工写入 Excel 单元格：值或公式。中文：与 AI 指令写回同一份模型。英文：Write one cell with a value or formula into the same workbook model.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Excel 项目 id。' },
        sheet: { type: 'string' as const, description: '工作表名；省略用第一张。' },
        cell: { type: 'string' as const, required: true, description: 'A1 地址，如 E2。' },
        value: { type: 'string' as const, required: true, description: '单元格内容；以 = 开头按公式写入。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.excel.setCell(idOf(args.id), {
        sheet: args.sheet,
        cell: args.cell,
        value: args.value,
      })),
    }),
    defineTool({
      name: 'daily_excel_recalculate',
      description: '用宿主 LibreOffice 引擎重算工作簿公式并写回缓存值。中文：桌面端可用；结果更新项目模型。英文：Recalculate workbook formulas with the Host LibreOffice engine and update cached values.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Excel 项目 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.excel.recalculate(idOf(args.id))),
    }),
    defineTool({
      name: 'daily_excel_check',
      description: '检查 Excel 工作簿：公式错误值、非法或外部公式、占位文本、空表、重复表头、合并冲突与冻结越界。中文：返回 issues 与 counts，可按 sheet/cell 定位。英文: Check an Excel workbook for formula, data and structure issues.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Excel 项目 id。' },
      },
      output,
      deferLoading: true,
      execute: (args: Record<string, unknown>) => Promise.resolve(jsonValue(service.excel.check(idOf(args.id)))),
    }),
    defineTool({
      name: 'daily_excel_validation',
      description: '为 Excel 区域设置或清除数据验证（列表、整数、小数、文本长度、自定义）。中文：action=set/clear；写入不符合规则的值会被拒绝，检查结果会报出违规单元格。英文：Set or clear data validation rules on an Excel range; invalid edits are rejected.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Excel 项目 id。' },
        action: { type: 'string' as const, enum: ['set', 'clear'], description: 'set 设置；clear 清除。' },
        sheet: { type: 'string' as const, description: '工作表名；省略用活动表。' },
        range: { type: 'string' as const, description: 'A1 区域，如 C2:C100；clear 时可省略表示整表。' },
        validationType: { type: 'string' as const, enum: ['list', 'whole', 'decimal', 'textLength', 'custom'], description: '验证类型。' },
        operator: { type: 'string' as const, description: '比较运算符：between/notBetween/greaterThan/lessThan/greaterThanOrEqual/lessThanOrEqual/equal/notEqual。' },
        values: { type: 'array' as const, items: { type: 'string' }, description: 'list 类型候选值。' },
        formula1: { type: 'string' as const, description: '条件一（数值、长度或自定义公式）。' },
        formula2: { type: 'string' as const, description: '条件二（between 使用）。' },
        allowBlank: { type: 'boolean' as const, description: '是否允许空值。' },
        error: { type: 'string' as const, description: '错误提示。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const id = idOf(args.id)
        if (args.action === 'clear') return jsonValue(await service.excel.clearDataValidations(id, { sheet: args.sheet, range: args.range }))
        return jsonValue(await service.excel.setDataValidation(id, args))
      },
    }),
    defineTool({
      name: 'daily_excel_filter',
      description: '设置或清除 Excel 自动筛选与隐藏行：按列条件筛选数据区域，自动隐藏不匹配行。中文：action=set/clear；规则 [{column, operator, value?, value2?}]，operator 支持 equals/notEquals/contains/greaterThan/lessThan/between/notEmpty/empty。英文：Apply or clear an auto-filter on an Excel range and hide non-matching rows.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Excel 项目 id。' },
        action: { type: 'string' as const, enum: ['set', 'clear'], description: 'set 设置筛选；clear 清除。' },
        sheet: { type: 'string' as const, description: '工作表名；省略用活动表。' },
        range: { type: 'string' as const, description: '包含表头的筛选区域，如 A1:D100。' },
        rules: { type: 'array' as const, items: { type: 'object' as const, additionalProperties: true }, description: '筛选规则数组。' },
        hasHeader: { type: 'boolean' as const, description: '区域首行是否表头，默认 true。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const id = idOf(args.id)
        if (args.action === 'clear') return jsonValue(await service.excel.clearFilter(id, { sheet: args.sheet }))
        return jsonValue(await service.excel.setFilter(id, {
          sheet: args.sheet, range: args.range, rules: args.rules, hasHeader: args.hasHeader,
        }))
      },
    }),
    defineTool({
      name: 'daily_excel_chart',
      description: '创建或删除 Excel 原生图表元素：柱状、条形、折线、饼图、面积、散点，数据来自单元格区域并导出为 XLSX 图表部件。中文：action=add/remove。英文：Add or remove native chart elements in an Excel workbook, exported as XLSX chart parts.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Excel 项目 id。' },
        action: { type: 'string' as const, enum: ['add', 'remove'], description: 'add 添加图表；remove 删除图表。' },
        sheet: { type: 'string' as const, description: '工作表名；省略用活动表。' },
        chartId: { type: 'string' as const, description: 'remove 时图表 id。' },
        chartType: { type: 'string' as const, enum: ['column', 'bar', 'line', 'pie', 'area', 'scatter'], description: '图表类型。' },
        title: { type: 'string' as const, description: '图表标题。' },
        categoryRange: { type: 'string' as const, description: '分类轴区域，如 A2:A10。' },
        series: { type: 'array' as const, items: { type: 'object' as const, additionalProperties: true }, description: '系列数组 [{ name?, range }]。' },
        x: { type: 'number' as const, description: '图表左上角 X（像素）。' },
        y: { type: 'number' as const, description: '图表左上角 Y（像素）。' },
        w: { type: 'number' as const, description: '图表宽度（像素）。' },
        h: { type: 'number' as const, description: '图表高度（像素）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const id = idOf(args.id)
        if (args.action === 'remove') return jsonValue(await service.excel.removeChart(id, { sheet: args.sheet, chartId: args.chartId }))
        return jsonValue(await service.excel.addChart(id, args))
      },
    }),
    defineTool({
      name: 'daily_excel_pivot',
      description: '创建、刷新或删除 Excel 数据透视表：按源区域分组汇总并写到目标工作表。中文：action=add/refresh/remove；values 为 [{column, aggregate:sum|count|avg|max|min}]。英文：Create, refresh or remove a pivot table that aggregates a source range into a target sheet.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Excel 项目 id。' },
        action: { type: 'string' as const, enum: ['add', 'refresh', 'remove'], description: '透视表操作。' },
        sheet: { type: 'string' as const, description: '源工作表名。' },
        name: { type: 'string' as const, description: '透视表名称。' },
        sourceRange: { type: 'string' as const, description: '源区域（含表头），如 A1:D100。' },
        rows: { type: 'array' as const, items: { type: 'string' }, description: '行维度列名。' },
        columns: { type: 'array' as const, items: { type: 'string' }, description: '列维度列名。' },
        values: { type: 'array' as const, items: { type: 'object' as const, additionalProperties: true }, description: '汇总值 [{column, aggregate}]。' },
        targetSheet: { type: 'string' as const, description: '输出工作表名，默认当前表。' },
        targetCell: { type: 'string' as const, description: '输出起始单元格，默认 A1。' },
        pivotId: { type: 'string' as const, description: 'refresh/remove 时透视表 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const id = idOf(args.id)
        if (args.action === 'refresh') return jsonValue(await service.excel.refreshPivotTables(id, { sheet: args.sheet, pivotId: args.pivotId }))
        if (args.action === 'remove') return jsonValue(await service.excel.removePivotTable(id, { sheet: args.sheet, pivotId: args.pivotId }))
        return jsonValue(await service.excel.addPivotTable(id, args))
      },
    }),
    defineTool({
      name: 'daily_excel_comment',
      description: '给 Excel 单元格添加或删除批注。中文：action=set/remove；批注会随 XLSX 导出为 comments 部件。英文：Set or remove cell comments that are exported as XLSX comments parts.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Excel 项目 id。' },
        action: { type: 'string' as const, enum: ['set', 'remove'], description: 'set 设置批注；remove 删除批注。' },
        sheet: { type: 'string' as const, description: '工作表名；省略用活动表。' },
        cell: { type: 'string' as const, required: true, description: '单元格地址，如 B2。' },
        text: { type: 'string' as const, description: '批注内容。' },
        author: { type: 'string' as const, description: '批注作者。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const id = idOf(args.id)
        if (args.action === 'remove') return jsonValue(await service.excel.removeComment(id, { sheet: args.sheet, cell: args.cell }))
        return jsonValue(await service.excel.setComment(id, { sheet: args.sheet, cell: args.cell, text: args.text, author: args.author }))
      },
    }),
    defineTool({
      name: 'daily_ppt_project_create',
      description: '新建演示文稿：只给标题就创建空白 16:9 演示，直接可编辑。英文：Create a blank editable 16:9 presentation.',
      parameters: {
        title: { type: 'string' as const, description: '演示标题。' },
        styleId: { type: 'string' as const, description: '视觉风格 id，如 swiss-minimal、dark-tech、editorial；省略用默认。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.ppt.create(args)),
    }),
    defineTool({
      name: 'daily_ppt_generate',
      description: '让 AI 从主题或指令生成整套演示文稿页面，返回文档与失败项。英文：Generate deck slides from a topic or instruction; returns the deck and failures.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PPT 项目 id。' },
        topic: { type: 'string' as const, description: '演示主题。' },
        pageTarget: { type: 'number' as const, description: '目标页数。' },
        instruction: { type: 'string' as const, description: '额外要求。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>, exec) => jsonValue(await longRun(exec, 'insight.ppt', '生成演示文稿页面', () => service.ppt.generateDeck(idOf(args.id), { topic: args.topic, pageTarget: args.pageTarget, instruction: args.instruction }))),
    }),
    defineTool({
      name: 'daily_ppt_apply',
      description: '用自然语言指令修改演示文稿（可限定某一页），支持文本、样式、位置尺寸、对齐、均匀分布、背景与备注；返回摘要与布局检查结果，dryRun 只预览。英文：Apply a natural-language edit to a slide or the deck including style, transform, alignment, distribution and layout checks; dryRun previews.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PPT 项目 id。' },
        instruction: { type: 'string' as const, required: true, description: '要怎么改，如「把第三页改成两栏对比」。' },
        slideId: { type: 'string' as const, description: '只改这一页；省略改整套。' },
        dryRun: { type: 'boolean' as const, description: 'true 时只返回预览。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.ppt.applyInstruction(idOf(args.id), {
        instruction: args.instruction,
        slideId: args.slideId,
        dryRun: args.dryRun === true,
      })),
    }),
    defineTool({
      name: 'daily_ppt_slide_update',
      description: '直接修改一页演示文稿：新增、修改、删除、重排元素，或改背景与备注。英文：Edit one slide elements, background or notes directly.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PPT 项目 id。' },
        slideId: { type: 'string' as const, required: true, description: '页面 id。' },
        patch: { type: 'object' as const, additionalProperties: true, required: true, description: '页面补丁，如 { elements, background, speakerNotes, kind }。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(
        await service.ppt.updateSlide(idOf(args.id), text(args.slideId), recordOf(args.patch)),
      ),
    }),
    defineTool({
      name: 'daily_ppt_slide_add',
      description: '新增一页演示文稿（缺省追加到末尾）。中文：返回项目后可用 daily_ppt_slide_update 填写内容。英文：Add a slide, optionally after another slide.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PPT 项目 id。' },
        afterId: { type: 'string' as const, description: '插在该页之后；省略追加到末尾。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.ppt.addSlide(idOf(args.id), args.afterId)),
    }),
    defineTool({
      name: 'daily_ppt_slide_remove',
      description: '删除演示文稿的一页。英文：Remove one slide.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PPT 项目 id。' },
        slideId: { type: 'string' as const, required: true, description: '页面 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.ppt.removeSlide(idOf(args.id), text(args.slideId))),
    }),
    defineTool({
      name: 'daily_ppt_slide_move',
      description: '上移或下移演示文稿的一页。英文：Move one slide up or down.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PPT 项目 id。' },
        slideId: { type: 'string' as const, required: true, description: '页面 id。' },
        direction: { type: 'string' as const, required: true, description: 'up 或 down。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(
        await service.ppt.moveSlide(idOf(args.id), text(args.slideId), args.direction === 'up' ? 'up' : 'down'),
      ),
    }),
    defineTool({
      name: 'daily_ppt_check',
      description: '检查演示文稿版式：画布越界、元素重叠、字号过小、低对比度、文本溢出、文本被图片遮挡与空页。中文：返回 issues、counts 与每项可执行的 suggest 修复操作。英文: Audit slide layout and return actionable issues and suggested fixes.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PPT 项目 id。' },
      },
      output,
      deferLoading: true,
      execute: (args: Record<string, unknown>) => Promise.resolve(jsonValue(service.ppt.check(idOf(args.id)))),
    }),
    defineTool({
      name: 'daily_ppt_fix',
      description: '按版式检查结果自动修复演示文稿：越界、字号过小、低对比度、文本溢出与层级问题，可撤销。中文：返回 fixed 摘要与修复后的 issues。英文: Auto-fix detected slide layout issues; undoable.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PPT 项目 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.ppt.fix(idOf(args.id))),
    }),
    defineTool({
      name: 'daily_ppt_master',
      description: '编辑演示文稿母版：默认背景色、主题配色（主色/辅色/强调色/正文色）、标题/正文字体、页脚、标识文字。中文：修改后应用到所有页面与 PPTX 主题/母版部件。英文：Edit presentation master settings (background, theme colors, fonts, footer, logo) applied to slides and exported PPTX theme.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PPT 项目 id。' },
        background: { type: 'string' as const, description: '默认背景色 #RRGGBB。' },
        accentColor: { type: 'string' as const, description: '强调色 #RRGGBB。' },
        primaryColor: { type: 'string' as const, description: '主题主色 #RRGGBB。' },
        secondaryColor: { type: 'string' as const, description: '主题辅色 #RRGGBB。' },
        textColor: { type: 'string' as const, description: '正文色 #RRGGBB。' },
        headingFont: { type: 'string' as const, description: '标题字体。' },
        bodyFont: { type: 'string' as const, description: '正文字体。' },
        footer: { type: 'string' as const, description: '母版页脚文字。' },
        showFooter: { type: 'boolean' as const, description: '是否显示页脚。' },
        logoText: { type: 'string' as const, description: '左上角标识文字。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const { id, ...patch } = args
        return jsonValue(await service.ppt.updateMaster(idOf(id), patch))
      },
    }),
    defineTool({
      name: 'daily_ppt_chart',
      description: '为演示文稿页面添加或修改图表元素：柱状、条形、折线、饼图、环形、面积，导出为原生 PPTX 图表。中文：action=add/update，series 为 [{name, values, color?}]。英文：Add or update native chart elements on a slide, exported as PPTX chart parts.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PPT 项目 id。' },
        action: { type: 'string' as const, enum: ['add', 'update'], description: 'add 新增图表；update 修改已有图表。' },
        slideId: { type: 'string' as const, required: true, description: '页面 id。' },
        elementId: { type: 'string' as const, description: 'update 时图表元素 id。' },
        chartType: { type: 'string' as const, enum: ['column', 'bar', 'line', 'pie', 'area', 'doughnut'], description: '图表类型。' },
        title: { type: 'string' as const, description: '图表标题。' },
        categories: { type: 'array' as const, items: { type: 'string' }, description: '分类标签。' },
        series: { type: 'array' as const, items: { type: 'object' as const, additionalProperties: true }, description: '系列数组 [{name, values, color?}]。' },
        x: { type: 'number' as const, description: 'X（画布像素）。' },
        y: { type: 'number' as const, description: 'Y（画布像素）。' },
        w: { type: 'number' as const, description: '宽度。' },
        h: { type: 'number' as const, description: '高度。' },
        showLegend: { type: 'boolean' as const, description: '是否显示图例。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const id = idOf(args.id)
        if (args.action === 'update') return jsonValue(await service.ppt.updateChart(id, text(args.slideId), text(args.elementId), args))
        return jsonValue(await service.ppt.addChart(id, text(args.slideId), args))
      },
    }),
    defineTool({
      name: 'daily_ppt_animation',
      description: '编辑演示文稿页面动画时间轴：设置元素的入场效果、触发方式、时长、延迟，或调整顺序。中文：action=set/reorder；effect 支持 appear/fade/flyIn/zoom/wipe/floatIn。英文：Set or reorder slide animation timeline entries (entrance effects, triggers, duration, delay).',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PPT 项目 id。' },
        action: { type: 'string' as const, enum: ['set', 'reorder'], description: 'set 设置动画列表；reorder 调整顺序。' },
        slideId: { type: 'string' as const, required: true, description: '页面 id。' },
        animations: { type: 'array' as const, items: { type: 'object' as const, additionalProperties: true }, description: '动画数组 [{elementId, effect, trigger, duration, delay}]。' },
        animationId: { type: 'string' as const, description: 'reorder 时动画 id。' },
        direction: { type: 'string' as const, enum: ['up', 'down'], description: 'reorder 方向。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const id = idOf(args.id)
        if (args.action === 'reorder') {
          return jsonValue(await service.ppt.reorderAnimations(id, text(args.slideId), text(args.animationId), text(args.direction)))
        }
        return jsonValue(await service.ppt.setAnimations(id, text(args.slideId), args.animations))
      },
    }),
    defineTool({
      name: 'daily_ppt_style_import',
      description: '从一份 PPTX 自动提取配色与字体并保存为自定义风格（PPT 风格栏可选用），或删除已导入的自定义风格。中文：action=import（base64 为 .pptx）/ remove（id 为 custom- 开头的风格 id）。英文：Import a custom PPT style from a PPTX theme, or remove an imported style.',
      parameters: {
        action: { type: 'string' as const, enum: ['import', 'remove'], required: true, description: 'import 从 PPTX 导入；remove 删除自定义风格。' },
        base64: { type: 'string' as const, description: 'import：.pptx 文件的 base64 内容。' },
        name: { type: 'string' as const, description: 'import：风格名；省略用 PPTX 标题。' },
        filename: { type: 'string' as const, description: 'import：原始文件名（.ppt 需要桌面端 Office 引擎转换）。' },
        id: { type: 'string' as const, description: 'remove：自定义风格 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        if (args.action === 'remove') return jsonValue(await service.ppt.removeStyle(text(args.id)))
        const base64 = text(args.base64)
        if (!base64) throw new Error('导入风格需要 base64 编码的 .pptx 内容')
        return jsonValue(await service.ppt.importStyleFromPptx({
          bytes: new Uint8Array(Buffer.from(base64, 'base64')),
          name: args.name,
          ...(typeof args.filename === 'string' ? { filename: args.filename } : {}),
        }))
      },
    }),
    defineTool({
      name: 'daily_local_table_land',
      description: '把任意行保存到本地多维表格（列缺失时自动补列，可按 dedupBy 幂等）。中文：离线可用；与云端同构。英文：Land rows into a local multi-dimensional table.',
      parameters: {
        tableId: { type: 'number' as const, description: '已有表 id；省略则新建。' },
        tableName: { type: 'string' as const, description: '新表名称。' },
        rows: { type: 'array' as const, items: { type: 'object', additionalProperties: true } as const, required: true, description: '行数据（键为列键或列名）。' },
        fields: { type: 'array' as const, items: { type: 'object', additionalProperties: true } as const, description: '期望表头 [{ name, key, type, choices? }]。' },
        dedupBy: { type: 'array' as const, items: { type: 'string' }, description: '幂等键（列键）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.local.landRows(args)),
    }),
    defineTool({
      name: 'daily_cloud_table_land',
      description: '把任意行保存到云端多维表格（平台接口，需登录平台账号）。中文：与本地同构，target 由工具名决定。英文：Land rows into the platform cloud table.',
      parameters: {
        tableId: { type: 'number' as const, description: '已有表 id；省略则新建。' },
        tableName: { type: 'string' as const, description: '新表名称。' },
        rows: { type: 'array' as const, items: { type: 'object', additionalProperties: true } as const, required: true, description: '行数据。' },
        fields: { type: 'array' as const, items: { type: 'object', additionalProperties: true } as const, description: '期望表头 [{ name, key, type, choices? }]。' },
        dedupBy: { type: 'array' as const, items: { type: 'string' }, description: '幂等键（列键）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.cloud.landRows(args)),
    }),
    defineTool({
      name: 'daily_local_table_view',
      description: '对本地多维表格执行数据视图：筛选、排序、分组与聚合一次完成。中文：先不传 view 看总行数，再按需加 filters/sorts/groupBy/aggregates；条件列必须真实存在。英文：Run a filtered, sorted, grouped and aggregated view over a local data table.',
      parameters: {
        tableId: { type: 'number' as const, required: true, description: '表 id。' },
        view: {
          type: 'object' as const,
          additionalProperties: true,
          description: '视图定义：{ filters:[{ key, op, value? }], sorts:[{ key, direction }], groupBy?, aggregates?:{ 列键: count|count-values|sum|avg|min|max } }。',
        },
        limit: { type: 'number' as const, description: '返回行数上限，默认 100，最大 500。' },
        page: { type: 'number' as const, description: '分页页码，默认 1。' },
      },
      output,
      deferLoading: true,
      execute: (args: Record<string, unknown>) => {
        const table = service.local.get(idOf(args.tableId))
        const all = service.local.rows(table.id, { page: 1, pageSize: 200 }).list
        if (all.length >= 200) throw new Error('本地表格超过 200 行：请先用导出或分页读取，视图暂只处理一次取齐的结果')
        const keys = new Set(table.fields.map(field => field.fieldKey))
        const typeOf = (key: string): string => table.fields.find(field => field.fieldKey === key)?.fieldType ?? 'text'
        const spec = viewOf(args.view, keys, typeOf)
        const result = runView(table.fields, all, spec)
        const limit = Math.min(500, Math.max(1, idOf(args.limit) || 100))
        const page = Math.max(1, idOf(args.page) || 1)
        return Promise.resolve(jsonValue({
          tableId: table.id,
          tableName: table.name,
          total: result.total,
          matched: result.matched,
          page,
          limit,
          rows: result.rows.slice((page - 1) * limit, page * limit),
          groups: result.groups,
        }))
      },
    }),
    defineTool({
      name: 'daily_collection_rule_validate',
      description: '校验并归一化一条可保存的集合规则集（筛选/排序/分组/聚合），返回规范化的视图定义与一行中文摘要。中文：列键必须真实存在，中英文条件别名等价。英文: Validate and normalize a saved collection rule set over local tables.',
      parameters: {
        tableId: { type: 'number' as const, required: true, description: '规则集所属的本地表 id（用于校验列）。' },
        ruleSet: { type: 'object' as const, additionalProperties: true, required: true, description: '{ id, name, description, view: { filters, sorts, groupBy, aggregates } }。' },
      },
      output,
      deferLoading: true,
      execute: (args: Record<string, unknown>) => {
        const table = service.local.get(idOf(args.tableId))
        const set = parseRuleSet(args.ruleSet, table.fields)
        return Promise.resolve(jsonValue({ ruleSet: set, summary: describeRuleSet(set) }))
      },
    }),
    defineTool({
      name: 'daily_presentation_create',
      description: '新建演示画布（无边框画布，帧引用已有产物）。中文：建好后用 daily_presentation_frame_add 加帧，再打开放映页。英文: Create a presentation canvas deck.',
      parameters: {
        title: { type: 'string' as const, description: '标题。' },
        width: { type: 'number' as const, description: '画布宽度，默认 1280。' },
        height: { type: 'number' as const, description: '画布高度，默认 720。' },
        background: { type: 'string' as const, description: '背景色 #RRGGBB。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.presentation.create(args)),
    }),
    defineTool({
      name: 'daily_presentation_frame_add',
      description: '给演示画布加一帧。source.kind 取 ppt-slide（deckId+slideId）、table-view（tableId+可选 view）、markdown（markdown）、html（prototypeId+可选 pageId）、mindmap（mindmapId+可选 sheetId）。中文：帧只引用已有产物，不复制内容。英文: Add a frame referencing an existing artifact.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '演示画布 id。' },
        title: { type: 'string' as const, description: '帧标题。' },
        source: { type: 'object' as const, additionalProperties: true, required: true, description: '内容来源：{ kind, ...定位字段 }。' },
        x: { type: 'number' as const, description: '画布横坐标。' },
        y: { type: 'number' as const, description: '画布纵坐标。' },
        w: { type: 'number' as const, description: '帧宽。' },
        h: { type: 'number' as const, description: '帧高。' },
        order: { type: 'number' as const, description: '放映顺序；缺省追加到末尾。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.presentation.addFrame(idOf(args.id), {
        title: args.title, source: args.source, x: args.x, y: args.y, w: args.w, h: args.h, order: args.order,
      })),
    }),
    defineTool({
      name: 'daily_presentation_from_outline',
      description: '从 Markdown 大纲一键成帧：每个一级/二级标题一帧，标题下内容为帧正文。中文：适合把报告大纲或会议纪要直接变成可放映画布。英文: Turn a Markdown outline into presentation frames.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '演示画布 id。' },
        outline: { type: 'string' as const, required: true, description: 'Markdown 大纲文本。' },
        replace: { type: 'boolean' as const, description: 'true 时先清空现有帧。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.presentation.fromOutline(idOf(args.id), {
        outline: args.outline, replace: args.replace,
      })),
    }),
    defineTool({
      name: 'daily_presentation_update',
      description: '修改演示画布的标题、画布尺寸或背景色。中文：任一字段省略即保持不变。英文: Update a presentation canvas deck.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '演示画布 id。' },
        title: { type: 'string' as const, description: '新标题。' },
        width: { type: 'number' as const, description: '画布宽度。' },
        height: { type: 'number' as const, description: '画布高度。' },
        background: { type: 'string' as const, description: '背景色 #RRGGBB。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.presentation.update(idOf(args.id), {
        title: args.title, width: args.width, height: args.height, background: args.background,
      })),
    }),
    defineTool({
      name: 'daily_presentation_frame_update',
      description: '修改演示画布的一帧：标题、来源、坐标尺寸、版式、放映顺序或隐藏。中文：只传要改的字段；改 source 时整块替换。英文: Update one presentation frame.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '演示画布 id。' },
        frameId: { type: 'string' as const, required: true, description: '帧 id。' },
        patch: { type: 'object' as const, additionalProperties: true, required: true, description: '{ title, source, x, y, w, h, layout, order, hidden } 的子集。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.presentation.updateFrame(idOf(args.id), text(args.frameId), recordOf(args.patch))),
    }),
    defineTool({
      name: 'daily_presentation_frame_move',
      description: '调整演示画布的放映顺序：按 direction 上/下移一位，或直接给 order。中文：画布位置不变，只改放映次序。英文: Reorder a presentation frame.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '演示画布 id。' },
        frameId: { type: 'string' as const, required: true, description: '帧 id。' },
        direction: { type: 'string' as const, enum: ['up', 'down'], description: '上移或下移一位。' },
        order: { type: 'number' as const, description: '目标顺序（0 起）；给了它就忽略 direction。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.presentation.moveFrame(idOf(args.id), text(args.frameId), {
        direction: args.direction, order: args.order,
      })),
    }),
    defineTool({
      name: 'daily_presentation_frame_remove',
      description: '删除演示画布的一帧。中文：返回被删除的帧 id。英文: Remove one presentation frame.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '演示画布 id。' },
        frameId: { type: 'string' as const, required: true, description: '帧 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.presentation.removeFrame(idOf(args.id), text(args.frameId))),
    }),
    defineTool({
      name: 'daily_presentation_remove',
      description: '删除整份演示画布。中文：不可恢复。英文: Remove a presentation canvas deck.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '演示画布 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.presentation.remove(idOf(args.id))),
    }),
    defineTool({
      name: 'daily_presentation_check',
      description: '核对演示画布每帧引用的源是否仍可解析。中文：返回 ok=false 的帧需要先修复来源。英文: Check that every frame resolves its source.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '演示画布 id。' },
      },
      output,
      deferLoading: true,
      execute: (args: Record<string, unknown>) => Promise.resolve(jsonValue(service.presentation.check(idOf(args.id)))),
    }),
    defineTool({
      name: 'daily_quick_search',
      description: '跨日常工作的本地产物统一速查：按标题、正文、收藏与更新时间打分并分组。中文：kinds 可限定类型（table/ppt/word/excel/mindmap/flowchart/prototype/pdf/memo/presentation 等）；空查询按最近更新。英文: Rank and group local artifacts for a query across the daily workspace.',
      parameters: {
        query: { type: 'string' as const, description: '查询串；省略时按最近更新。' },
        kinds: { type: 'array' as const, items: { type: 'string' }, description: '限定类型。' },
        favoritesOnly: { type: 'boolean' as const, description: '只看收藏。' },
        limit: { type: 'number' as const, description: '数量上限，默认 20，最大 100。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const kinds = Array.isArray(args.kinds) ? args.kinds.filter((kind): kind is QuickItemKind => typeof kind === 'string') : undefined
        const items: QuickItem[] = [
          ...service.local.list().map(table => ({ id: `table:${table.id}`, kind: 'table' as const, title: table.name, text: table.description, updatedAt: table.updatedAt })),
          ...service.ppt.list().map(deck => ({ id: `ppt:${deck.id}`, kind: 'ppt' as const, title: deck.title, text: deck.audience, updatedAt: deck.updatedAt })),
          ...service.word.list().map(doc => ({ id: `word:${doc.id}`, kind: 'word' as const, title: doc.title, updatedAt: doc.updatedAt })),
          ...service.excel.list().map(doc => ({ id: `excel:${doc.id}`, kind: 'excel' as const, title: doc.title, updatedAt: doc.updatedAt })),
          ...service.mindmap.list().map(doc => ({ id: `mindmap:${doc.id}`, kind: 'mindmap' as const, title: doc.title, updatedAt: doc.updatedAt })),
          ...service.flowchart.list().map(doc => ({ id: `flowchart:${doc.id}`, kind: 'flowchart' as const, title: doc.title, updatedAt: doc.updatedAt })),
          ...service.prototype.list().map(doc => ({ id: `prototype:${doc.id}`, kind: 'prototype' as const, title: doc.title, updatedAt: doc.updatedAt })),
          ...service.pdf.list().map(doc => ({ id: `pdf:${doc.id}`, kind: 'pdf' as const, title: doc.name })),
          ...service.presentation.list().map(deck => ({ id: `presentation:${deck.id}`, kind: 'presentation' as const, title: deck.title, updatedAt: deck.updatedAt })),
          ...service.presentation.list().flatMap(deck => service.presentation.get(deck.id).frames.map(frame => ({
            id: `frame:${deck.id}:${frame.id}`,
            kind: 'frame' as const,
            title: frame.title || `${deck.title} 第 ${frame.order + 1} 帧`,
            text: `${frame.source.kind} ${deck.title}`,
            updatedAt: deck.updatedAt,
          }))),
        ]
        const hits = searchItems(items, text(args.query), {
          limit: idOf(args.limit) || 20,
          ...(kinds?.length ? { kinds } : {}),
          ...(args.favoritesOnly === true ? { favoritesOnly: true } : {}),
        })
        return jsonValue({ total: hits.length, groups: groupHits(hits) })
      },
    }),
    defineTool({
      name: 'daily_mermaid_diagrams',
      description: '扫描一段 Markdown 里的 Mermaid 代码块并转换：流程图转节点/连线，思维导图转 Markdown 大纲，其它种类只列种类与起始行。中文：不渲染图片，只返回结构化结果，可再交给流程图或思维导图工具。英文: Extract and convert Mermaid blocks from Markdown (no rendering).',
      parameters: {
        markdown: { type: 'string' as const, required: true, description: '含 mermaid 围栏的 Markdown 文本。' },
      },
      output,
      deferLoading: true,
      execute: (args: Record<string, unknown>) => {
        const diagrams = mermaidBlocks(text(args.markdown)).map(block => {
          const kind = mermaidKind(block.source)
          if (kind === 'flowchart') {
            try { return { ...block, kind, ...mermaidToFlow(block.source) } } catch (error) { return { ...block, kind, error: messageOf(error) } }
          }
          if (kind === 'mindmap') {
            try { return { ...block, kind, outline: mermaidToOutline(block.source) } } catch (error) { return { ...block, kind, error: messageOf(error) } }
          }
          return { ...block, kind }
        })
        return Promise.resolve(jsonValue({ count: diagrams.length, diagrams }))
      },
    }),
    defineTool({
      name: 'daily_journal_calendar',
      description: '把随手记按天聚合成日志月历：每天条数、按月汇总与截至今天的连续记录天数。中文：适合回顾“哪些天写过、连续多久”。英文: Aggregate memos into a per-day journal calendar with monthly totals and a streak.',
      parameters: {
        timeZone: { type: 'string' as const, description: 'IANA 时区，如 Asia/Shanghai；省略用本机时区。' },
        today: { type: 'string' as const, description: '今天 YYYY-MM-DD；省略取当前日期。' },
      },
      output,
      deferLoading: true,
      execute: (args: Record<string, unknown>) => {
        const timeZone = text(args.timeZone) || undefined
        const memos = service.memos.list().memos.filter(memo => !memo.archived)
        const byDay = new Map<string, number>()
        for (const memo of memos) {
          let date: string
          try {
            date = journalDate(memo.createdAt || memo.updatedAt, timeZone)
          } catch {
            continue
          }
          byDay.set(date, (byDay.get(date) ?? 0) + 1)
        }
        const days = [...byDay.entries()].map(([date, count]) => ({ date, label: date.slice(5), count }))
        const today = /^\d{4}-\d{2}-\d{2}$/.test(text(args.today)) ? text(args.today) : journalDate(new Date(), timeZone)
        return Promise.resolve(jsonValue({ today, total: memos.length, streak: streakOf([...byDay.keys()], today), months: mergeDaily(days) }))
      },
    }),
    ...researchTools(service, longRun),
  ]
}

/** 科研工具：建项目 → 文献 → 大纲 → 逐节生成 → 实验 → 审阅 → 归档。 */
function researchTools(
  service: DailyService,
  longRun: <T>(exec: { agent?: { session?: { id?: string } } }, kind: string, label: string, work: () => Promise<T>) => Promise<unknown>,
): ToolDefinition[] {
  return [
    defineTool({
      name: 'daily_research_project_create',
      description: '新建科研项目：给定题目、领域、目标与种子材料。中文：返回项目 id 后调用 daily_research_literature 或 daily_research_outline。英文：Create a research project and return its id.',
      parameters: {
        title: { type: 'string' as const, required: true, description: '项目标题。' },
        field: { type: 'string' as const, required: true, description: '研究领域，如「材料科学」。' },
        goal: { type: 'string' as const, required: true, description: '研究目标。' },
        seedText: { type: 'string' as const, required: true, description: '种子材料（摘要、笔记或立项背景）。' },
        kind: { type: 'string' as const, description: '项目类型；省略用默认值。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.research.create({
        title: text(args.title),
        field: text(args.field),
        goal: text(args.goal),
        seedText: text(args.seedText),
        ...(args.kind === undefined ? {} : { kind: text(args.kind) }),
      })),
    }),
    defineTool({
      name: 'daily_research_literature',
      description: '检索并整理项目文献：可按查询词与条数上限收敛。中文：id 必填；结果写入项目的 literature。英文：Search and store literature for a research project.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '科研项目 id。' },
        query: { type: 'string' as const, description: '检索关键词；省略时按项目目标检索。' },
        limit: { type: 'number' as const, description: '最多返回条数。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.research.literature(idOf(args.id), {
        query: args.query,
        limit: args.limit,
      })),
    }),
    defineTool({
      name: 'daily_research_outline',
      description: '生成或读取项目大纲。中文：forceGenerate=true 时丢弃已有大纲重新生成；确认前不能生成章节。英文：Generate or read the project outline; forceGenerate regenerates it.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '科研项目 id。' },
        forceGenerate: { type: 'boolean' as const, description: 'true 时强制重新生成。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.research.outline(idOf(args.id), {
        forceGenerate: args.forceGenerate === true,
      })),
    }),
    defineTool({
      name: 'daily_research_section_generate',
      description: '生成大纲中的一个章节（需先确认大纲）。中文：prompt 只影响本次生成。英文：Generate one outline section with an optional prompt.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '科研项目 id。' },
        sectionId: { type: 'string' as const, required: true, description: '章节 id。' },
        prompt: { type: 'string' as const, description: '本节额外提示词。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.research.generateSection(
        idOf(args.id), text(args.sectionId), { prompt: args.prompt },
      )),
    }),
    defineTool({
      name: 'daily_research_experiment_run',
      description: '运行项目中的一个实验，耗时较长。中文：优先在后台任务里执行，可在后台任务分区查看进度。英文：Run one experiment, preferably as a background task.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '科研项目 id。' },
        experimentId: { type: 'string' as const, required: true, description: '实验 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>, exec) => jsonValue(await longRun(
        exec, 'insight.research', '运行科研实验', () => service.research.runExperiment(idOf(args.id), text(args.experimentId)),
      )),
    }),
    defineTool({
      name: 'daily_research_review',
      description: '对项目做整体审阅：检查大纲、章节与实验结果的一致性。中文：返回 review 字段。英文：Review the project and return its review.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '科研项目 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.research.review(idOf(args.id))),
    }),
    defineTool({
      name: 'daily_research_archive',
      description: '归档科研项目（保留资料，不再出现在活跃列表）。中文：归档前建议先 daily_research_review。英文：Archive a research project.',
      parameters: {
        id: { type: 'number' as const, required: true, description: '科研项目 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.research.archive(idOf(args.id))),
    }),
    defineTool({
      name: 'daily_artifact_list',
      description: '列出智慧生态的全部产物（Word / Excel / PPT / PDF / 思维导图 / 流程图 / 原型 / 演示画布 / 多维表格 / 备忘录 / 图片 / 创作项目），支持按类型筛选与关键字搜索。英文：List all ecosystem artifacts with optional kind filter and keyword search.',
      parameters: {
        kind: { type: 'string' as const, description: '产物类型：word / excel / ppt / pdf / mindmap / flowchart / prototype / presentation / table / memo / image / creation；省略或 all 表示全部。' },
        q: { type: 'string' as const, description: '标题或副标题关键字。' },
        limit: { type: 'number' as const, description: '最多返回条数，默认 100，最大 500。' },
        offset: { type: 'number' as const, description: '起始偏移，默认 0。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await listArtifacts(service, {
        ...(text(args.kind) ? { kind: text(args.kind) } : {}),
        ...(text(args.q) ? { q: text(args.q) } : {}),
        ...(idOf(args.limit) ? { limit: idOf(args.limit) } : {}),
        ...(idOf(args.offset) ? { offset: idOf(args.offset) } : {}),
      })),
    }),
    defineTool({
      name: 'daily_artifact_get',
      description: '读取一个产物的摘要信息。英文：Get one artifact summary by kind and id.',
      parameters: {
        kind: { type: 'string' as const, required: true, description: '产物类型，如 word / ppt / excel / pdf / image。' },
        id: { type: 'string' as const, required: true, description: '产物在该类型下的 id（数字或字符串）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await getArtifact(service, text(args.kind), text(args.id))),
    }),
    defineTool({
      name: 'daily_artifact_history',
      description: '查看一个产物的历史版本（Word 修订与 AI 历史、PPT / Excel 的 AI 历史、PDF / 思维导图 / 流程图 / 原型的历史快照）。只有 canRevert 为 true 的条目可以回退。英文：List history entries of one artifact.',
      parameters: {
        kind: { type: 'string' as const, required: true, description: '产物类型，如 word / ppt / excel / pdf / mindmap / flowchart / prototype。' },
        id: { type: 'string' as const, required: true, description: '产物在该类型下的 id（数字或字符串）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await historyOf(service, text(args.kind), text(args.id))),
    }),
    defineTool({
      name: 'daily_image_save',
      description: '把一张图片保存为本地图片产物（base64）。英文：Save an image artifact from base64 content.',
      parameters: {
        name: { type: 'string' as const, required: true, description: '图片文件名，含扩展名（png/jpg/jpeg/webp/gif/bmp/svg）。' },
        base64: { type: 'string' as const, required: true, description: '图片内容的 base64（可带 data: 前缀）。' },
        source: { type: 'string' as const, description: '来源标记，如 upload / annotate。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const store = await imageStore()
        const record = await store.save({ name: text(args.name), base64: text(args.base64), source: text(args.source) })
        return jsonValue(imageRecordSummary(record))
      },
    }),
    ...creationTools(service.creation),
    defineTool({
      name: 'daily_image_ocr',
      description: '用本机 Tesseract 对一张图片产物做 OCR 识别，返回文字与置信度。英文：OCR an image artifact with local Tesseract and return text and confidence.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '图片产物 id（如 img-xxxx）。' },
        language: { type: 'string' as const, description: 'Tesseract 语言代码，默认 chi_sim+eng。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const store = await imageStore()
        const { bytes } = await store.bytes(text(args.id))
        const language = text(args.language) || DEFAULT_OCR_LANGUAGE
        const recognized = await createTesseractEngine().recognize(bytes, { language })
        return jsonValue({ text: recognized.lines.join('\n'), lines: recognized.lines, confidence: recognized.confidence, language })
      },
    }),
  ]
}
