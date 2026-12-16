/**
 * Word 文档域（v2 块模型）的数据类型：文档、块、行内样式与本地库结构。
 *
 * v2 是全新的模型（仿 Office 的段落 / 表格 / 图片 / 分页），与旧版「章节 + Markdown 正文」不兼容：
 * 旧库文件整体忽略，不做内容迁移。
 */

/** 段落样式：正文、六级标题、引用、无序列表、有序列表。 */
export type WordParagraphStyle = 'normal' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'quote' | 'bullet' | 'number'

/** 段落对齐。 */
export type WordAlign = 'left' | 'center' | 'right' | 'justify'

/** 行内片段：一段同格式的文字。 */
export interface WordRun {
  text: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  /** 文字颜色，`RRGGBB` 六位十六进制（不带 #）。 */
  color?: string
  /** 高亮：Office 命名色（yellow 等）或 `RRGGBB`。 */
  highlight?: string
  /** 字体名，如 宋体、Times New Roman。 */
  fontFamily?: string
  /** 字号（磅）。 */
  fontSize?: number
  /** 超链接地址：只接受 http / https / mailto，最长 2000 字符。 */
  href?: string
}

/** 段落块：样式 + 行内片段；`indent` 为左缩进（磅）。 */
export interface WordParagraphBlock {
  id: string
  type: 'paragraph'
  style: WordParagraphStyle
  runs: WordRun[]
  align?: WordAlign
  indent?: number
}

/** 表格块：纯文本单元格，首行为表头。 */
export interface WordTableBlock {
  id: string
  type: 'table'
  rows: string[][]
}

/** 图片块：base64 图片数据（不含 data: 前缀），`width` 为显示宽度（像素）。 */
export interface WordImageBlock {
  id: string
  type: 'image'
  mime: string
  base64: string
  width: number
}

/** 分页块。 */
export interface WordPageBreakBlock {
  id: string
  type: 'page-break'
}

/** 文档块：段落 / 表格 / 图片 / 分页。 */
export type WordBlock = WordParagraphBlock | WordTableBlock | WordImageBlock | WordPageBreakBlock

/** 页面设置：A4，四边页边距（磅）。 */
export interface WordPage {
  size: 'a4'
  marginTop: number
  marginRight: number
  marginBottom: number
  marginLeft: number
}

/** 一个 Word 文档。 */
export interface WordDoc {
  id: number
  title: string
  blocks: WordBlock[]
  page: WordPage
  createdAt: string
  updatedAt: string
}

/** 本地库文件结构（word-projects.json，v2）。 */
export interface WordDatabase {
  version: 2
  nextId: number
  docs: WordDoc[]
}

/** 列表行：不含块正文，带块数与字数。 */
export interface WordSummary {
  id: number
  title: string
  blockCount: number
  charCount: number
  createdAt: string
  updatedAt: string
}

/** 大纲行：标题块的层级与文字，供大纲侧栏使用。 */
export interface WordOutlineItem {
  blockId: string
  level: number
  text: string
}

/** 选区：块内字符区间（左闭右开）。 */
export interface WordSelection {
  blockId: string
  start: number
  end: number
}

/** AI 指令允许的写操作（白名单）。 */
export type WordOperation =
  | { op: 'replaceBlock'; blockId: string; block: WordBlock }
  | { op: 'insertBlock'; index: number; block: WordBlock }
  | { op: 'removeBlock'; blockId: string }
  | { op: 'setRuns'; blockId: string; runs: WordRun[] }
  | { op: 'setStyle'; blockId: string; style: WordParagraphStyle }

/** 导出格式。 */
export type WordExportFormat = 'docx' | 'markdown' | 'json'

/** 导出结果：文件名、MIME 类型与正文（文本或 DOCX 字节）。 */
export interface WordExport {
  filename: string
  type: string
  body: string | Uint8Array
}

/** AI 指令的执行结果。 */
export interface WordApplyResult {
  doc: WordDoc
  summary: string
  dryRun: boolean
}

/** AI 起草整篇文档的结果：失败的块记在 failures 里，其余块照常写入。 */
export interface WordGenerateResult {
  doc: WordDoc
  failures: string[]
}
