/**
 * Word 文档域（v2 块模型）的数据类型：文档、块、行内样式与本地库结构。
 *
 * v2 是全新的模型（仿 Office 的段落 / 表格 / 图片 / 分页），与旧版「章节 + Markdown 正文」不兼容：
 * 旧库文件整体忽略，不做内容迁移。
 */

/** 段落样式：正文、六级标题、引用、无序列表、有序列表。 */
export type WordParagraphStyle = 'normal' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'quote' | 'bullet' | 'number' | 'toc1' | 'toc2' | 'toc3'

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

/** 段落块：样式 + 行内片段；`indent` 为左缩进（磅），`firstLineIndent` 为首行缩进（磅），`lineSpacing` 为固定行距（磅）。 */
export interface WordParagraphBlock {
  id: string
  type: 'paragraph'
  style: WordParagraphStyle
  runs: WordRun[]
  align?: WordAlign
  indent?: number
  firstLineIndent?: number
  lineSpacing?: number
}

/** 表格样式：统一字体字号、表头加粗、行距与智能对齐。 */
export interface WordTableStyle {
  fontFamily?: string
  fontSize?: number
  headerFontFamily?: string
  headerBold?: boolean
  lineSpacing?: number
  alignment?: 'left' | 'center' | 'right' | 'smart'
  borderColor?: string
}

/** 表格块：纯文本单元格（首行为表头）与可选统一样式。 */
export interface WordTableBlock {
  id: string
  type: 'table'
  rows: string[][]
  style?: WordTableStyle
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
export interface WordTocEntry {
  level: number
  text: string
  blockId?: string
}

/** 目录域块：更新时按标题层级生成条目，导出 DOCX 时写成 TOC 域。 */
export interface WordTocBlock {
  id: string
  type: 'toc'
  title: string
  minLevel?: number
  maxLevel?: number
  entries: WordTocEntry[]
}

export type WordBlock = WordParagraphBlock | WordTableBlock | WordImageBlock | WordPageBreakBlock | WordTocBlock | WordFootnoteRefBlock | WordBookmarkBlock

/** 脚注引用块：正文里的脚注标记，脚注正文在文档 `footnotes` 里按 id 存放。 */
export interface WordFootnoteRefBlock {
  id: string
  type: 'footnote-ref'
  /** 脚注 id，对应 WordDoc.footnotes。 */
  footnoteId: string
}

/** 书签 / 交叉引用块：定义一个书签，或引用另一个书签。 */
export interface WordBookmarkBlock {
  id: string
  type: 'bookmark'
  /** 书签名（字母开头，字母数字下划线，最长 40）。 */
  name: string
  /** cross-reference：引用目标；缺省时本块只定义书签。 */
  target?: string
  /** 引用显示的文字；缺省时显示目标书签的说明。 */
  text?: string
}

/** 脚注：id、正文与可选作者。 */
export interface WordFootnote {
  id: string
  text: string
  author?: string
}

export interface WordComment {
  id: string
  blockId: string
  quote?: string
  text: string
  author: string
  createdAt: string
  resolved?: boolean
}

export type WordRevisionKind = 'insert' | 'delete' | 'replace' | 'format'

/** 待审阅修订：保存前后块快照，接受保留新内容，拒绝恢复旧内容。 */
export interface WordRevision {
  id: string
  blockId: string
  kind: WordRevisionKind
  summary: string
  before?: WordBlock
  after?: WordBlock
  author: string
  createdAt: string
  status: 'pending' | 'accepted' | 'rejected'
}

export interface WordProperties {
  subject?: string
  author?: string
  keywords?: string
  category?: string
  company?: string
  description?: string
  lastModifiedBy?: string
}

export interface WordPage {
  size: 'a4'
  marginTop: number
  marginRight: number
  marginBottom: number
  marginLeft: number
  header?: string
  footer?: string
}

/** 一个 Word 文档。 */
export interface WordDoc {
  id: number
  title: string
  blocks: WordBlock[]
  page: WordPage
  comments?: WordComment[]
  revisions?: WordRevision[]
  properties?: WordProperties
  trackChanges?: boolean
  /** 脚注：正文块的 footnote-ref 按 id 指向这里。 */
  footnotes?: WordFootnote[]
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

import type { OfficeCheckResult } from './office/types.ts'

/** AI 指令允许的写操作（白名单）。 */
export type WordOperation =
  | { op: 'replaceBlock'; blockId: string; block: WordBlock }
  | { op: 'insertBlock'; index: number; block: WordBlock }
  | { op: 'removeBlock'; blockId: string }
  | { op: 'setRuns'; blockId: string; runs: WordRun[] }
  | { op: 'setStyle'; blockId: string; style: WordParagraphStyle }
  | { op: 'setTable'; blockId: string; rows: string[][] }
  | { op: 'setParagraphFormat'; blockId: string; style?: WordParagraphStyle; align?: WordAlign | null; indent?: number | null }
  | { op: 'findReplace'; find: string; replace: string; blockId?: string; matchCase?: boolean; all?: boolean }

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
  changes?: string[]
  issues?: OfficeCheckResult['issues']
}

/** AI 起草整篇文档的结果：失败的块记在 failures 里，其余块照常写入。 */
export interface WordGenerateResult {
  doc: WordDoc
  failures: string[]
  issues?: OfficeCheckResult['issues']
}
