/**
 * 日常工作的 Agent 工具面：招标查询与落表、标书项目与章节生成、本地/云端多维表格读写。
 * 全部延迟加载，避免常驻挤占上下文。
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { Context } from '@deepseek-ai/cordis'
import type { DailyService } from './service.ts'
import type { TenderRow } from './types.ts'
import { runTask } from '../task.ts'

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

function rowsOf(value: unknown): TenderRow[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is TenderRow => Boolean(item) && typeof item === 'object' && typeof (item as TenderRow).projectName === 'string')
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
      name: 'daily_word_project_create',
      description: '新建 AI Word 文档项目：粘贴素材并设定目标字数范围。中文：返回项目 id 后调用 daily_word_outline。英文：Create an AI Word document project from source material and a target word range.',
      parameters: {
        title: { type: 'string' as const, description: '文档标题。' },
        sourceText: { type: 'string' as const, required: true, description: '素材正文（文字 / Markdown / 要求说明）。' },
        targetMin: { type: 'number' as const, description: '目标最少字数。' },
        targetMax: { type: 'number' as const, description: '目标最多字数。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.word.create(args)),
    }),
    defineTool({
      name: 'daily_word_project_create_from_tender',
      description: '从招标文件原文新建 AI Word 标书文档。中文：返回项目 id 后调用 daily_word_outline。英文：Create an AI Word bid document from tender text.',
      parameters: {
        title: { type: 'string' as const, description: '文档标题。' },
        tenderText: { type: 'string' as const, required: true, description: '招标文件原文。' },
        targetMin: { type: 'number' as const, description: '目标最少字数。' },
        targetMax: { type: 'number' as const, description: '目标最多字数。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.word.createFromTender(args)),
    }),
    defineTool({
      name: 'daily_word_outline',
      description: '从素材读取 Word 文档大纲（读不到就按常规结构生成）；用户可在界面修改并确认。中文：id 必填；确认前不能生成章节。英文：Extract or generate the outline for an AI Word document.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
        targetMin: { type: 'number' as const, description: '覆盖目标最少字数。' },
        targetMax: { type: 'number' as const, description: '覆盖目标最多字数。' },
        forceGenerate: { type: 'boolean' as const, description: 'true 时不读素材，直接按常规结构生成。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.word.outline(idOf(args.id), args)),
    }),
    defineTool({
      name: 'daily_word_section_generate',
      description: '生成 Word 文档的一个章节（需先确认大纲）。中文：章节可绑定技能与知识库；提示词可改。英文：Generate one confirmed AI Word section with its prompt, skills and knowledge bindings.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
        sectionId: { type: 'string' as const, required: true, description: '章节 id。' },
        prompt: { type: 'string' as const, description: '本章提示词（覆盖默认值，不改存储）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(
        await service.word.generateSection(idOf(args.id), text(args.sectionId), { prompt: args.prompt }),
      ),
    }),
    defineTool({
      name: 'daily_word_generate_all',
      description: '依次生成 Word 文档里所有未完成章节（需先确认大纲）。中文：单章失败不影响其它章节。英文：Generate every unfinished AI Word section.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>, exec) => jsonValue(await longRun(exec, 'insight.word', '生成 Word 全部章节', () => service.word.generateAll(idOf(args.id)))),
    }),
    defineTool({
      name: 'daily_word_section_update',
      description: '修改 Word 文档章节的标题、层级、字数、提示词或正文。中文：写入正文视为已完成。英文：Update an AI Word section title, level, target, prompt or content.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Word 文档 id。' },
        sectionId: { type: 'string' as const, required: true, description: '章节 id。' },
        title: { type: 'string' as const, description: '新标题。' },
        level: { type: 'number' as const, description: '层级 1-6。' },
        targetChars: { type: 'number' as const, description: '目标字数。' },
        prompt: { type: 'string' as const, description: '章节提示词。' },
        content: { type: 'string' as const, description: '章节正文（Markdown）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(
        await service.word.updateSection(idOf(args.id), text(args.sectionId), args),
      ),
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
      description: '用自然语言指令修改 Excel：模型给出受限操作清单（写值、写公式、填充区域、插入行列、改名/加表），校验后落到工作簿。中文：支持 VLOOKUP 等公式；dryRun 只返回变更摘要。英文：Apply a natural-language sheet instruction through a validated operation list.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'Excel 项目 id。' },
        instruction: { type: 'string' as const, required: true, description: '要完成的表格操作，如「在 E 列用 VLOOKUP 按 A 列编号匹配价格表单价」。' },
        sheet: { type: 'string' as const, description: '目标工作表名；省略时由指令决定。' },
        dryRun: { type: 'boolean' as const, description: 'true 时只返回变更摘要，不写入项目。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.excel.applyInstruction(idOf(args.id), {
        instruction: args.instruction,
        sheet: args.sheet,
        dryRun: args.dryRun === true,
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
      name: 'daily_ppt_project_create',
      description: '新建演示文稿项目：粘贴素材（文字 / Markdown / 大纲）并选风格与目标页数。中文：返回项目 id 后调用 daily_ppt_outline。英文：Create a presentation project from source material.',
      parameters: {
        title: { type: 'string' as const, description: '演示标题。' },
        sourceText: { type: 'string' as const, required: true, description: '素材正文。' },
        styleId: { type: 'string' as const, description: '视觉风格 id，如 swiss-minimal、dark-tech、editorial；省略用默认。' },
        pageTarget: { type: 'number' as const, description: '目标页数（最多 60）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.ppt.create(args)),
    }),
    defineTool({
      name: 'daily_ppt_outline',
      description: '从素材读取演示大纲（素材没有结构时按目标页数规划）；用户可在大纲页修改并确认。中文：确认前不能生成页面。英文：Extract or plan the slide outline for a presentation project.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PPT 项目 id。' },
        pageTarget: { type: 'number' as const, description: '覆盖目标页数。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.ppt.outline(idOf(args.id), args)),
    }),
    defineTool({
      name: 'daily_ppt_slide_generate',
      description: '生成演示文稿的一页（需先确认大纲）。中文：页面可绑定技能与知识库；提示词可改。英文：Generate one confirmed slide with its prompt, skills and knowledge bindings.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PPT 项目 id。' },
        slideId: { type: 'string' as const, required: true, description: '页面 id。' },
        prompt: { type: 'string' as const, description: '本页提示词（覆盖默认值，不改存储）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(
        await service.ppt.generateSlide(idOf(args.id), text(args.slideId), { prompt: args.prompt }),
      ),
    }),
    defineTool({
      name: 'daily_ppt_generate_all',
      description: '依次生成演示文稿里所有未完成页面（需先确认大纲）。中文：单页失败不影响其它页面。英文：Generate every unfinished slide.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PPT 项目 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>, exec) => jsonValue(await longRun(exec, 'insight.ppt', '生成演示文稿全部页面', () => service.ppt.generateAll(idOf(args.id)))),
    }),
    defineTool({
      name: 'daily_ppt_slide_update',
      description: '手工修改一页演示文稿：标题、副标题、备注、分级要点或两栏。中文：已确认或未确认都可改。英文：Edit one slide title, subtitle, notes, bullets or two-column content.',
      parameters: {
        id: { type: 'number' as const, required: true, description: 'PPT 项目 id。' },
        slideId: { type: 'string' as const, required: true, description: '页面 id。' },
        title: { type: 'string' as const, description: '页面标题。' },
        subtitle: { type: 'string' as const, description: '副标题。' },
        notes: { type: 'string' as const, description: '演讲者备注。' },
        bullets: { type: 'array' as const, items: { type: 'object', additionalProperties: true } as const, description: '要点数组，元素为字符串或 { text, level }。' },
        left: { type: 'object' as const, additionalProperties: true, description: '左栏 { heading, bullets }。' },
        right: { type: 'object' as const, additionalProperties: true, description: '右栏 { heading, bullets }。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(
        await service.ppt.updateSlideContent(idOf(args.id), text(args.slideId), args),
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
  ]
}
