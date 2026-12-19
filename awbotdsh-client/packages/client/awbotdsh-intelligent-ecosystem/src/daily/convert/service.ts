/**
 * 全能格式转换域的总装：文档 / 表格 / 文本之间的转换在这里按「读入 → 中间表示 → 写出」组合，
 * 音视频交给 media 执行器。所有输入都以内存字节处理，不落用户文件。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/daily/convert/service
 */
import { buildDocxFromBlocks } from '../docx.ts'
import { buildXlsx } from '../xlsx-codec.ts'
import { pdfFromTextLines, type PdfTextLine } from '../../shared/pdf.ts'
import {
  decodeLoose, docxToParagraphs, headingLevel, htmlToTable, htmlToText, joinPages, markdownToDocxBlocks,
  markdownToHtml, markdownToText, parseCsv, pdfToLines, tableFromJson, toCsv, toHtmlTable, toJsonFromTable,
  toMarkdownTable, wrapHtml, xlsxToTable, type Table,
} from './readers.ts'
import { convertMedia, isMediaTarget, localExecutor } from './media.ts'
import { BUILTIN_PAIRS, extOf, isBuiltinPair, normalizeExt, stemOf, type ConvertJob, type ConvertOutput, type ConvertResult } from './types.ts'

/** 宿主注入的依赖：shell 执行器（媒体转换用），缺省时媒体转换走本机子进程。 */
export interface ConvertDeps {
  shell?: Parameters<typeof convertMedia>[1]
}

/** PDF 写出用的最小 profile 文案。 */
const PDF_PROFILE = {
  error: (code: string, message: string): Error => Object.assign(new Error(message), { code }),
  producer: 'awbotdsh-intelligent-ecosystem',
  defaultTitle: 'Converted document',
}

const TEXT_MIME: Record<string, string> = {
  txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', html: 'text/html; charset=utf-8',
  csv: 'text/csv; charset=utf-8', json: 'application/json; charset=utf-8',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
}

function output (name: string, ext: string, data: string | Uint8Array, mime?: string): ConvertOutput {
  const base64 = typeof data === 'string' ? Buffer.from(data, 'utf8').toString('base64') : Buffer.from(data).toString('base64')
  return { name, mime: mime ?? TEXT_MIME[ext] ?? 'application/octet-stream', base64 }
}

function textOf (bytes: Uint8Array): string {
  return decodeLoose(bytes).replace(/\r\n?/g, '\n')
}

function htmlEscapeLines (text: string): string {
  const paragraphs = text.split(/\n{2,}/).map(chunk => chunk.trim()).filter(Boolean)
  return wrapHtml(paragraphs.map(chunk => `<p>${chunk.split('\n').map(line => line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')).join('<br>')}</p>`).join('\n'))
}

function linesFromTable (rows: Table): string[] {
  return rows.map(row => row.join('\t'))
}

/** 表格 → 字符文本：制表符分隔。 */
function tableToTxt (rows: Table): string {
  return linesFromTable(rows).join('\n')
}

/** 文档段落 → Markdown（标题按层级加 #）。 */
function paragraphsToMarkdown (paragraphs: Array<{ text: string; style: string }>): string {
  return paragraphs.map(paragraph => {
    const level = headingLevel(paragraph.style)
    return level ? `${'#'.repeat(level)} ${paragraph.text}` : paragraph.text
  }).join('\n\n')
}

/** PDF 文本页 → Markdown：每页一个二级标题，正文照抄。 */
function pagesToMarkdown (pages: string[][]): string {
  return pages.map((lines, index) => `## Page ${index + 1}\n\n${lines.join('\n')}`).join('\n\n')
}

/** 文本 → PDF 行：按 A4 宽度约 90 个字符折行，行高 14。 */
function textToPdfLines (text: string): PdfTextLine[] {
  const lines: PdfTextLine[] = []
  const max = 90
  let y = 800
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const chunks = raw.length > max ? Array.from({ length: Math.ceil(raw.length / max) }, (_, index) => raw.slice(index * max, (index + 1) * max)) : [raw]
    for (const chunk of chunks) { lines.push({ text: chunk || ' ', x: 48, y, size: 11 }); y -= 14 }
    if (y < 48) break
  }
  return lines
}

/** XLSX 字节：首表一个工作表。 */
function tableToXlsx (rows: Table, sheetName = 'Sheet1'): Uint8Array {
  return buildXlsx([{ id: 'sheet1', name: sheetName, rows: rows.map(row => row.map(value => ({ value }))), merges: [] }])
}

export class ConvertService {
  private readonly deps: ConvertDeps

  constructor(deps: ConvertDeps = {}) {
    this.deps = deps
  }

  /** 清单：内置转换对 + 媒体目标格式，供界面展示。 */
  catalog(): { pairs: Array<{ from: string; to: string; engine: string }>; mediaTargets: string[] } {
    const mediaTargets = ['mp4', 'mkv', 'mov', 'webm', 'avi', 'mp3', 'wav', 'aac', 'flac', 'ogg', 'm4a', 'gif']
    return {
      pairs: BUILTIN_PAIRS.map(([from, to]) => ({ from, to, engine: 'builtin' })),
      mediaTargets,
    }
  }

  /** 单个文件的转换入口：内置对走本地编解码，其余走 ffmpeg。 */
  async convert(job: ConvertJob): Promise<ConvertResult> {
    const from = normalizeExt(job.from || extOf(job.name))
    const to = normalizeExt(job.to)
    const bytes = new Uint8Array(Buffer.from(job.base64, 'base64'))
    const stem = stemOf(job.name)
    try {
      if (isBuiltinPair(from, to)) {
        const outputs = await this.convertBuiltin(from, to, stem, bytes)
        return { ok: true, from, to, engine: 'builtin', outputs }
      }
      if (isMediaTarget(to)) {
        const executor = this.deps.shell ?? localExecutor()
        const converted = await convertMedia({ name: job.name, from, to, base64: job.base64 }, executor)
        return { ok: true, from, to, engine: 'ffmpeg', outputs: [{ ...converted, name: `${stem}.${to}` }] }
      }
      return { ok: false, from, to, engine: 'none', outputs: [], error: `不支持 ${from} → ${to} 的转换` }
    } catch (error) {
      return { ok: false, from, to, engine: isBuiltinPair(from, to) ? 'builtin' : 'ffmpeg', outputs: [], error: error instanceof Error ? error.message : String(error) }
    }
  }

  /** 内置转换矩阵：先把源格式读成中间表示，再写成目标格式。 */
  private async convertBuiltin (from: string, to: string, stem: string, bytes: Uint8Array): Promise<ConvertOutput[]> {
    const text = textOf(bytes)
    // 统一读成「文本 / 表格 / 段落 / 文本页」四类中间表示之一。
    let table: Table | null = null
    let paragraphs: Array<{ text: string; style: string }> | null = null
    let pages: string[][] | null = null
    let plain = text
    if (from === 'csv') table = parseCsv(text)
    else if (from === 'json') table = tableFromJson(text)
    else if (from === 'xlsx') table = xlsxToTable(bytes)
    else if (from === 'docx') paragraphs = docxToParagraphs(bytes)
    else if (from === 'pdf') pages = await pdfToLines(bytes)
    else if (from === 'html') { table = htmlToTable(text); plain = htmlToText(text) }
    else if (from === 'md') plain = markdownToText(text)

    const sourceText = pages ? joinPages(pages) : paragraphs ? paragraphs.map(paragraph => paragraph.text).join('\n') : plain
    const name = `${stem}.${to}`
    // PDF 先按行拍平成一个表格（每行一列），供 xlsx / csv / json / tsv / jsonl 使用。
    const rowsOf = (): Table => table ?? (paragraphs
      ? [['text', 'style'], ...paragraphs.map(paragraph => [paragraph.text, paragraph.style])]
      : pages
        ? [['text'], ...pages.flatMap(lines => lines.map(line => [line]))]
        : sourceText.split('\n').map(line => [line]))

    if (to === 'md') {
      if (table) return [output(name, 'md', toMarkdownTable(table))]
      if (pages) return [output(name, 'md', pagesToMarkdown(pages))]
      if (paragraphs) return [output(name, 'md', paragraphsToMarkdown(paragraphs))]
      return [output(name, 'md', sourceText)]
    }
    if (to === 'txt') {
      if (table) return [output(name, 'txt', tableToTxt(table))]
      return [output(name, 'txt', sourceText)]
    }
    if (to === 'json') return [output(name, 'json', toJsonFromTable(rowsOf()))]
    if (to === 'csv') return [output(name, 'csv', toCsv(rowsOf()))]
    if (to === 'tsv') return [output(name, 'tsv', rowsOf().map(row => row.join('\t')).join('\n'), 'text/tab-separated-values; charset=utf-8')]
    if (to === 'jsonl') {
      const records = rowsOf().map((row, index) => JSON.stringify({ line: index + 1, text: row.join('\t') }))
      return [output(name, 'jsonl', records.join('\n'), 'application/x-ndjson; charset=utf-8')]
    }
    if (to === 'xlsx') return [output(name, 'xlsx', tableToXlsx(rowsOf()))]
    if (to === 'html') {
      if (table) return [output(name, 'html', toHtmlTable(table))]
      if (from === 'md') return [output(name, 'html', markdownToHtml(text))]
      return [output(name, 'html', htmlEscapeLines(sourceText))]
    }
    if (to === 'docx') {
      // HTML 源先把第一个表格读成 Markdown 表格；其余源沿用原文本或纯文本。
      const markdown = table ? toMarkdownTable(table) : from === 'md' ? text : sourceText
      return [output(name, 'docx', buildDocxFromBlocks(markdownToDocxBlocks(markdown) as never))]
    }
    if (to === 'pdf') {
      const lines = textToPdfLines(sourceText)
      return [output(name, 'pdf', pdfFromTextLines([lines], { title: stem }, PDF_PROFILE))]
    }
    throw new Error(`不支持 ${from} → ${to} 的转换`)
  }
}
