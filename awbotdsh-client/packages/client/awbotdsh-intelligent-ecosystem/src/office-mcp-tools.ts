/**
 * Office / PDF / 转换 / Superpowers 的 MCP 工具目录与 worker 桥接客户端。
 * 单独拆分，避免内置 MCP worker 因工具目录引入主进程服务依赖。
 */
export const OFFICE_MCP_BRIDGE_PATH = '/api/intelligent-work/mcp-office'

export interface OfficeMcpTool {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, Record<string, unknown>>
    required?: string[]
    additionalProperties: false
  }
}

type Row = [name: string, description: string, properties: Record<string, Record<string, unknown>>, required?: string[]]

const idProp = { type: 'number', description: '项目 / 文档 id。' }
const projectIdProp = { type: 'number', description: '编程工程 id。' }
const sheetProp = { type: 'string', description: '工作表名；省略用活动表。' }
const actionProp = (values: string[]): Record<string, unknown> => ({ type: 'string', enum: values })

export const OFFICE_MCP_TOOLS: OfficeMcpTool[] = ([
  ['office_word_list', '列出本机 AI Word 文档（标题、块数、更新时间）。', {}],
  ['office_word_format', '对 Word 文档执行智能排版：标题层级、正文样式、表格、标点、附件分页、落款与页面设置。', {
    id: idProp,
    preset: actionProp(['official', 'report', 'clean']),
    normalizePunctuation: { type: 'boolean' },
    blankLineMode: actionProp(['delete-single', 'keep-single', 'preserve']),
    formatTables: { type: 'boolean' },
    smartTableAlign: { type: 'boolean' },
    formatAttachments: { type: 'boolean' },
    formatSignature: { type: 'boolean' },
    normalizeDate: { type: 'boolean' },
  }, ['id']],
  ['office_word_less_ai_tone', 'Word 去AI味：action=detect 检测并返回报告；action=rewrite 按等级做最小受控改写。', {
    id: idProp,
    action: actionProp(['detect', 'rewrite']),
    levels: { type: 'array', items: { type: 'string' } },
    dryRun: { type: 'boolean' },
    maxBlocks: { type: 'number' },
  }, ['id']],
  ['office_word_toc', 'Word 目录域：插入或更新目录块。', {
    id: idProp,
    action: actionProp(['insert', 'update']),
    index: { type: 'number' },
    blockId: { type: 'string' },
    title: { type: 'string' },
    minLevel: { type: 'number' },
    maxLevel: { type: 'number' },
  }, ['id']],
  ['office_word_comment', 'Word 批注：添加、修改、解决或删除。', {
    id: idProp,
    action: actionProp(['add', 'update', 'remove']),
    blockId: { type: 'string' },
    commentId: { type: 'string' },
    text: { type: 'string' },
    author: { type: 'string' },
    quote: { type: 'string' },
    resolved: { type: 'boolean' },
  }, ['id']],
  ['office_word_revisions', 'Word 修订审阅：列出、开启/关闭修订模式、接受或拒绝修订。', {
    id: idProp,
    action: actionProp(['list', 'track', 'accept', 'reject']),
    revisionId: { type: 'string' },
    enabled: { type: 'boolean' },
  }, ['id']],
  ['office_word_properties', '设置 Word 文档属性：主题、作者、关键词、分类、公司、备注。', {
    id: idProp,
    subject: { type: 'string' },
    author: { type: 'string' },
    keywords: { type: 'string' },
    category: { type: 'string' },
    company: { type: 'string' },
    description: { type: 'string' },
  }, ['id']],
  ['office_word_mail_merge', 'Word 邮件合并：用 rows 对象数组或 xlsx/csv 数据源替换 {{字段}}。', {
    id: idProp,
    rows: { type: 'array', items: { type: 'object', additionalProperties: true } },
    filename: { type: 'string', description: '可选数据源文件名（.xlsx/.csv/.tsv/.txt）。' },
    base64: { type: 'string', description: '可选数据源文件 base64 内容。' },
    commit: { type: 'boolean' },
  }, ['id']],
  ['office_excel_list', '列出本机 AI Excel 工作簿。', {}],
  ['office_excel_apply', '用自然语言操作 AI Excel（校验后原子应用，支持 dryRun 和 baseRevision）。', {
    id: idProp, instruction: { type: 'string' }, sheet: sheetProp, dryRun: { type: 'boolean' }, baseRevision: { type: 'number' },
  }, ['id', 'instruction']],
  ['office_excel_check', '检查 Excel 工作簿：公式错误、非法公式、占位文本、空表、重复表头、合并冲突、数据验证违规等。', { id: idProp }, ['id']],
  ['office_excel_validation', '设置或清除 Excel 数据验证（列表、整数、小数、文本长度、自定义公式）。', {
    id: idProp, action: actionProp(['set', 'clear']), sheet: sheetProp, range: { type: 'string' },
    validationType: actionProp(['list', 'whole', 'decimal', 'textLength', 'custom']), operator: { type: 'string' },
    values: { type: 'array', items: { type: 'string' } }, formula1: { type: 'string' }, formula2: { type: 'string' },
    allowBlank: { type: 'boolean' }, error: { type: 'string' },
  }, ['id']],
  ['office_excel_filter', '设置或清除 Excel 自动筛选与隐藏行。', {
    id: idProp, action: actionProp(['set', 'clear']), sheet: sheetProp, range: { type: 'string' },
    rules: { type: 'array', items: { type: 'object', additionalProperties: true } }, hasHeader: { type: 'boolean' },
  }, ['id']],
  ['office_excel_chart', '添加或删除 Excel 原生图表（柱状/条形/折线/饼图/面积/散点）。', {
    id: idProp, action: actionProp(['add', 'remove']), sheet: sheetProp, chartId: { type: 'string' },
    chartType: actionProp(['column', 'bar', 'line', 'pie', 'area', 'scatter']), title: { type: 'string' },
    categoryRange: { type: 'string' }, series: { type: 'array', items: { type: 'object', additionalProperties: true } },
    x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' },
  }, ['id']],
  ['office_excel_pivot', '创建、刷新或删除 Excel 数据透视表。', {
    id: idProp, action: actionProp(['add', 'refresh', 'remove']), sheet: sheetProp, pivotId: { type: 'string' },
    name: { type: 'string' }, sourceRange: { type: 'string' }, rows: { type: 'array', items: { type: 'string' } },
    columns: { type: 'array', items: { type: 'string' } }, values: { type: 'array', items: { type: 'object', additionalProperties: true } },
    targetSheet: { type: 'string' }, targetCell: { type: 'string' },
  }, ['id']],
  ['office_excel_comment', '设置或删除 Excel 单元格批注。', {
    id: idProp, action: actionProp(['set', 'remove']), sheet: sheetProp, cell: { type: 'string' }, text: { type: 'string' }, author: { type: 'string' },
  }, ['id', 'cell']],
  ['office_ppt_check', '检查 PPT 版式：越界、重叠、字号、对比度、文本溢出、遮挡与空页。', { id: idProp }, ['id']],
  ['office_ppt_fix', '按版式检查结果自动修复 PPT（可撤销）。', { id: idProp }, ['id']],
  ['office_ppt_master', '编辑 PPT 母版：背景、主题配色（主色/辅色/强调色/正文色）、字体、页脚、标识；字段传空串清除覆盖。', {
    id: idProp, background: { type: 'string' }, accentColor: { type: 'string' }, primaryColor: { type: 'string' },
    secondaryColor: { type: 'string' }, textColor: { type: 'string' }, headingFont: { type: 'string' },
    bodyFont: { type: 'string' }, footer: { type: 'string' }, showFooter: { type: 'boolean' }, logoText: { type: 'string' },
  }, ['id']],
  ['office_ppt_chart', '为 PPT 添加或修改原生图表元素。', {
    id: idProp, action: actionProp(['add', 'update']), slideId: { type: 'string' }, elementId: { type: 'string' },
    chartType: actionProp(['column', 'bar', 'line', 'pie', 'area', 'doughnut']), title: { type: 'string' },
    categories: { type: 'array', items: { type: 'string' } }, series: { type: 'array', items: { type: 'object', additionalProperties: true } },
    x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' }, showLegend: { type: 'boolean' },
  }, ['id', 'slideId']],
  ['office_ppt_animation', '设置或重排 PPT 页面动画时间轴。', {
    id: idProp, action: actionProp(['set', 'reorder']), slideId: { type: 'string' },
    animations: { type: 'array', items: { type: 'object', additionalProperties: true } },
    animationId: { type: 'string' }, direction: actionProp(['up', 'down']),
  }, ['id', 'slideId']],
  ['office_pdf_list', '列出本机 AI PDF 文档。', {}],
  ['office_pdf_convert', '把 PDF 转为 AI Word、Excel 或 PPT 项目并返回新项目。', {
    id: idProp, target: actionProp(['word', 'excel', 'ppt']),
  }, ['id', 'target']],
  ['office_pdf_manage', 'PDF 工具箱：新建空白、导入、文本、整理页、提取、拆分、合并、旋转、重排、N-up、缩放、海报、删除页、插入空白页、裁剪、水印、页码、页眉、元数据、压缩、按大小拆分、删除；以及排列、修复、清理、扁平化表单、去注释、删空白页、装订、单页长图、按目录拆分、导出图片、目录/附件/字段读取、页码标签、附件提取、全文查找、两文档对比、按范围拆分、转 Markdown、插入他文档页、按文字切分、转表格、转 TSV、转 JSONL。', {
    id: { type: 'number', description: 'PDF 文档 id（import/create 可省略）。' },
    action: actionProp([
      'create_blank', 'import', 'text', 'info', 'organize', 'extract', 'split', 'merge', 'rotate', 'reorder',
      'nup', 'scale', 'poster', 'delete_pages', 'insert_blank', 'crop', 'watermark', 'page_numbers', 'header',
      'metadata', 'compress', 'split_by_size', 'remove',
      'arrange', 'repair', 'clean', 'flatten', 'remove_annotations', 'remove_blank_pages', 'insert_blank_pages',
      'booklet', 'single_page', 'split_by_bookmarks', 'export_images', 'bookmarks', 'attachments', 'fields',
      'page_labels', 'extract_attachments', 'find', 'compare', 'split_ranges',
      'to_markdown', 'insert_pages', 'split_by_text', 'to_table', 'to_tsv', 'to_jsonl', 'fill_form', 'ocr', 'edit_text', 'annotate', 'sign', 'restyle_form',
    ]),
    name: { type: 'string' }, base64: { type: 'string' }, ids: { type: 'array', items: { type: 'number' } },
    pages: { type: 'array', items: { type: 'number' } }, rotate: { type: 'object', additionalProperties: true },
    order: { type: 'array', items: { type: 'number' } },
    mode: { type: 'string' }, duplicateCount: { type: 'number' }, cols: { type: 'number' }, rows: { type: 'number' },
    pageSize: { type: 'string' }, gap: { type: 'number' }, factor: { type: 'number' }, angle: { type: 'number' },
    after: { type: 'number' }, at: { type: 'number' }, count: { type: 'number' }, box: { type: 'object', additionalProperties: true },
    text: { type: 'string' }, opacity: { type: 'number' }, position: { type: 'string' }, start: { type: 'number' },
    metadata: { type: 'object', additionalProperties: true }, sizeMb: { type: 'number' }, sheet: { type: 'string' },
    page: { type: 'number', description: '导出图片时的页码（1 起）。' },
    query: { type: 'string', description: 'find 的查找词。' }, matchCase: { type: 'boolean' },
    otherId: { type: 'number', description: 'compare / insert_pages 的另一个文档 id。' }, ranges: { type: 'string', description: 'split_ranges 的页码范围，如 1-3,5,8-。' },
    marker: { type: 'string', description: 'split_by_text 的切分标记文字。' },
    values: { type: 'object', additionalProperties: true, description: 'fill_form 的字段名 → 值。' },
    flatten: { type: 'boolean', description: 'fill_form 后是否扁平化去掉交互控件。' },
    language: { type: 'string', description: 'ocr 的 Tesseract 语言，如 chi_sim+eng。' },
    find: { type: 'string', description: 'edit_text 要查找的文字。' },
    replace: { type: 'string', description: 'edit_text 的替换文字；空串表示删除。' },
    annotations: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'annotate：{ page（1 起）, kind: highlight|note|strikeout, x, y, width, height, text?, author?, color? }。' },
    image: { type: 'string', description: 'sign 的签名图片（PNG base64）。' },
    x: { type: 'number', description: 'sign 的横向位置（pt，左下角原点）。' }, y: { type: 'number', description: 'sign 的纵向位置（pt）。' },
    width: { type: 'number', description: 'sign 的签名宽度（pt）。' }, height: { type: 'number', description: 'sign 的签名高度（pt）。' },
    signer: { type: 'string', description: 'sign 的签名人。' }, reason: { type: 'string', description: 'sign 的签名事由。' },
  }, ['action']],
  ['office_convert_file', '全能格式转换：docx/xlsx/pptx/pdf/md/html/csv/json/txt 与音视频格式转换（本机转换）。', {
    name: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
    base64: { type: 'string' }, kind: actionProp(['file', 'media']),
  }, ['name', 'to', 'base64']],
  ['office_diagram_create', '从结构化描述生成本机架构图 / 流程图文档：kind=swimlane（泳道）、layered（分层架构）或 matrix（矩阵）。纯本地布局。', {
    kind: actionProp(['swimlane', 'layered', 'matrix']),
    title: { type: 'string' },
    lanes: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'swimlane：{ name, items: [{ label, detail?, id? }] }。' },
    layers: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'layered：{ name, items: [{ label, detail?, id? }], color? }。' },
    columns: { type: 'array', items: { type: 'string' }, description: 'matrix：列头。' },
    rows: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'matrix：{ name, cells }。' },
    links: { type: 'array', items: { type: 'object', additionalProperties: true }, description: '连线：{ from, to, label? }。' },
  }, ['kind']],
  ['office_search', '跨本机 AI Word / Excel / PPT / PDF 文档库全文检索，返回类型、id、标题、命中位置、摘要与分数。', {
    query: { type: 'string', description: '检索词，多个词用空格分隔。' },
    kinds: { type: 'array', items: { type: 'string', enum: ['word', 'excel', 'ppt', 'pdf'] }, description: '只搜指定类型；省略搜全部。' },
    limit: { type: 'number', minimum: 1, maximum: 100, description: '最多返回条数，默认 20。' },
  }, ['query']],
  ['office_ask', '基于本机 AI Word / Excel / PPT / PDF 文档库回答问题：先全文检索取证，再返回带引用的答复与来源。', {
    question: { type: 'string', description: '要回答的问题。' },
    kinds: { type: 'array', items: { type: 'string', enum: ['word', 'excel', 'ppt', 'pdf'] }, description: '只检索指定类型；省略检索全部。' },
    limit: { type: 'number', minimum: 1, maximum: 40, description: '取证候选数，默认 12。' },
  }, ['question']],
  ['office_excel_audit', '审计 AI Excel 工作簿：错误值、自引用/循环引用、外部引用、缺失工作表、重复表头、空白行与合并区域问题。', {
    id: idProp,
  }, ['id']],
  ['office_word_insights', '分析 AI Word 文档：结构统计、阅读时长、标题层级、最长段落、占位符、重复短语与问题清单。', {
    id: idProp,
  }, ['id']],
  ['office_word_diff', '对比两篇 AI Word 文档的块序列，返回 added / removed / changed 与前后文本。', {
    beforeId: { type: 'number', description: '旧版本文档 id。' },
    afterId: { type: 'number', description: '新版本文档 id。' },
  }, ['beforeId', 'afterId']],
  ['office_ppt_outline', '导出 AI PPT 为 Markdown 大纲，或把 Markdown 大纲解析为结构化页面输入。', {
    action: actionProp(['export', 'import']),
    id: idProp,
    markdown: { type: 'string', description: 'action=import 时的 Markdown 大纲。' },
  }, ['action']],
  ['office_ppt_style', '从一份 PPTX 提取主题配色与字体并保存为自定义 PPT 风格，或删除已导入的自定义风格。', {
    action: actionProp(['list', 'import', 'remove']),
    base64: { type: 'string', description: 'import：.pptx 文件的 base64 内容。' },
    name: { type: 'string', description: 'import：风格名；省略用 PPTX 标题。' },
    filename: { type: 'string', description: 'import：原始文件名。' },
    id: { type: 'string', description: 'remove：自定义风格 id（custom- 开头）。' },
  }, ['action']],
  ['office_pdf_text_diff', '逐页逐行对比两份 AI PDF 文本，返回页状态与行级 added/removed/changed。', {
    id: idProp,
    otherId: { type: 'number', description: '第二份 PDF 的 id。' },
    maxEntries: { type: 'number', minimum: 1, description: '最多保留的页条目，默认 500。' },
    ignoreWhitespace: { type: 'boolean', description: '是否忽略空白差异，默认 true。' },
  }, ['id', 'otherId']],
  ['office_text_cleanup', '清洗办公文本：零宽/控制字符、空白折叠、中英文标点规范化、断行合并与段落去重，返回文本与变更统计。', {
    text: { type: 'string', description: '原始文本。' },
    options: { type: 'object', additionalProperties: true, description: 'cleanupOfficeText 的开关：collapseSpaces/normalizePunctuation/removeControlChars/trimLines/mergeBrokenLines/dedupeParagraphs。' },
  }, ['text']],
  ['office_key_points', '从长文本提取关键要点：按词频、数字、信号词与长度打分并去重排序。', {
    text: { type: 'string', description: '原始文本。' },
    limit: { type: 'number', minimum: 1, maximum: 30, description: '返回条数，默认 10。' },
  }, ['text']],
  ['office_table_tools', '表格文本工具：解析 CSV/TSV/Markdown 表格并做统计、去重、转置或过滤，可再格式化输出。', {
    text: { type: 'string', description: '表格文本。' },
    format: actionProp(['auto', 'csv', 'tsv', 'markdown']),
    action: actionProp(['stats', 'dedupe', 'transpose', 'filter']),
    output: actionProp(['csv', 'tsv', 'markdown']),
    query: { type: 'string', description: 'filter 的匹配文本。' },
    column: { type: 'number', description: 'filter 的列号（1 起）；省略搜全部列。' },
  }, ['text', 'action']],
  ['office_subtitle_convert', '字幕格式互转：SRT / VTT / ASS 自动识别源格式，返回目标格式文本与时间轴。', {
    text: { type: 'string', description: '源字幕文本。' },
    to: actionProp(['srt', 'vtt', 'ass']),
    from: actionProp(['srt', 'vtt', 'ass']),
  }, ['text', 'to']],
  ['office_novel', '小说创作工作流：6 问定位、章节规划、写章提示词、章节体检与导入 Word。', {
    action: actionProp(['plan', 'prompt', 'check', 'import']),
    emotion: { type: 'string' }, genre: { type: 'string' }, lead: { type: 'string' }, twist: { type: 'string' },
    conflict: { type: 'string' }, targetWords: { type: 'number' }, chapter: { type: 'number' },
    outline: { type: 'string' }, previousTail: { type: 'string' }, markdown: { type: 'string' },
    title: { type: 'string' }, wordId: idProp, preset: actionProp(['male', 'female']),
  }, ['action']],
  ['office_gongwen_layout', '按 GB/T 9704-2012 识别公文段落角色并给出字号、字体与版式建议。', {
    id: idProp,
  }, ['id']],
  ['office_gongwen_apply', '把 GB/T 9704-2012 公文格式直接应用到 Word 文档并返回排版结果。', {
    id: idProp,
  }, ['id']],
  ['office_sensitive_preview', '预览文本中的敏感信息并生成打码后的文本（不写回文档）。', {
    text: { type: 'string', description: '要检查的文本。' },
  }, ['text']],
  ['office_summarize', '用宿主模型总结长文：自动识别格式，支持指定字数、语言与重点；plan=true 只返回分块与提示词。', {
    text: { type: 'string', description: '要摘要的原文。' },
    format: actionProp(['bullets', 'tldr', 'takeaways', 'action-items', 'executive', 'meeting', 'email', 'thread', 'chapter', 'eli5', 'progressive']),
    length: { type: 'number', description: '目标字数。' },
    language: { type: 'string', description: '输出语言，默认中文。' },
    focus: { type: 'string', description: '重点关注的内容。' },
    plan: { type: 'boolean', description: '只规划，不调用模型。' },
  }, ['text']],
  ['office_merge', '把另一份文档追加到当前文档：Word 合并块、Excel 合并工作表、PPT 合并页面。', {
    kind: actionProp(['word', 'excel', 'ppt']),
    id: idProp,
    otherId: { type: 'number', description: '被追加的项目 id。' },
  }, ['kind', 'id', 'otherId']],
  ['office_writer', '写作工具：小说故事圣经/卷规划/九维审查、公众号长文审查与提示词、法律起诉状、论文图表（SVG）。', {
    action: actionProp(['novel-bible', 'novel-volume', 'novel-review', 'article-review', 'article-prompt', 'legal-templates', 'legal-draft', 'academic-figure']),
    title: { type: 'string' }, volume: { type: 'number' }, from: { type: 'number' }, to: { type: 'number' },
    markdown: { type: 'string' }, outline: { type: 'string' }, preset: actionProp(['male', 'female']),
    body: { type: 'string' }, topic: { type: 'string' }, angle: { type: 'string' },
    details: { type: 'object', additionalProperties: true }, cause: { type: 'string' }, description: { type: 'string' },
    figure: { type: 'object', additionalProperties: true, description: 'academic-figure 输入：type/categories/series/journal/column/theme/cjk/matrix/survival/roc。' },
  }, ['action']],
  ['office_word_footnote', '给 AI Word 文档添加脚注并随 DOCX 往返。', {
    id: idProp, text: { type: 'string', description: '脚注正文。' },
    index: { type: 'number', description: '插入位置（0 起）；省略追加到末尾。' },
    author: { type: 'string' },
  }, ['id', 'text']],
  ['office_word_bookmark', '给 AI Word 文档添加书签或交叉引用（REF 域）。', {
    id: idProp, name: { type: 'string', description: '书签名。' },
    target: { type: 'string', description: '交叉引用目标书签；省略只定义书签。' },
    text: { type: 'string' }, index: { type: 'number' },
  }, ['id', 'name']],
  ['office_code_superpowers', '编程卡片 Superpowers 研发流程：技能库、计划、任务、真实验证门禁与提示词。', {
    action: actionProp(['skills', 'skill', 'plans', 'plan', 'create-plan', 'update-plan', 'remove-plan', 'start-task', 'update-task', 'verify-task', 'complete-plan', 'prompt']),
    projectId: projectIdProp, id: { type: 'number' }, planId: { type: 'number' }, taskId: { type: 'string' },
    skillId: { type: 'string' }, skillIds: { type: 'array', items: { type: 'string' } },
    title: { type: 'string' }, goal: { type: 'string' }, architecture: { type: 'string' }, spec: { type: 'string' },
    planText: { type: 'string' }, tasks: { type: 'array', items: { type: 'object', additionalProperties: true } },
    constraints: { type: 'array', items: { type: 'string' } }, reviewFocus: { type: 'array', items: { type: 'string' } },
    executionMode: actionProp(['inline', 'subagent']), status: { type: 'string' }, worktree: { type: 'boolean' },
    command: { type: 'string' }, confirm: { type: 'boolean' }, timeoutMinutes: { type: 'number' },
    testCommand: { type: 'string' }, description: { type: 'string' }, acceptance: { type: 'string' },
    notes: { type: 'string' }, files: { type: 'array', items: { type: 'string' } },
  }, ['action']],
  ['office_artifact_list', 'List all artifacts (Word / Excel / PPT / PDF / mind map / flowchart / prototype / presentation / table / memo / image / creation project). 中文：列出智慧生态全部产物，可按类型与关键字过滤。', {
    kind: { type: 'string', description: '产物类型：word / excel / ppt / pdf / mindmap / flowchart / prototype / presentation / table / memo / image / creation；省略或 all 表示全部。' },
    q: { type: 'string', description: '按标题、副标题或 id 过滤的关键字。' },
    limit: { type: 'number', description: '返回条数上限（默认 100，最大 500）。' },
    offset: { type: 'number', description: '偏移量。' },
  }],
  ['office_artifact_get', 'Get one artifact summary by kind and id. 中文：按类型与 id 读取产物摘要。', {
    kind: { type: 'string', description: '产物类型：word / excel / ppt / pdf / mindmap / flowchart / prototype / presentation / table / memo / image / creation。' },
    id: { type: 'string', description: '产物原始 id（rawId）。' },
  }, ['kind', 'id']],
] satisfies Row[]).map(([name, description, properties, required = []]) => ({
  name,
  description,
  inputSchema: {
    type: 'object' as const,
    properties,
    ...(required.length ? { required } : {}),
    additionalProperties: false as const,
  },
}))

/** 内置 MCP worker 调用主进程桥接：不在子进程直接读写 JSON 状态库。 */
export async function callOfficeMcpBridge (name: string, args: Record<string, unknown>): Promise<unknown> {
  const url = process.env.AWBOT_ECOSYSTEM_BRIDGE_URL || ''
  const token = process.env.AWBOT_ECOSYSTEM_BRIDGE_TOKEN || ''
  if (!url || !token) throw new Error('Office MCP 桥接未配置：请从智慧生态宿主进程启动该 MCP server')
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-awbotdsh-mcp-token': token },
    body: JSON.stringify({ tool: name, args }),
    signal: AbortSignal.timeout(120_000),
  })
  const data = await response.json().catch(() => null) as { ok?: boolean; result?: unknown; error?: string } | null
  if (!response.ok || !data?.ok) throw new Error(data?.error || `Office MCP 桥接失败（HTTP ${response.status}）`)
  return data.result
}
