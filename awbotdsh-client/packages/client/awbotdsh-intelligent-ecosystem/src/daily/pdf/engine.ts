/**
 * PDF 结构读写：对象解析（含对象流）、按页树整理页面、页面裁剪导出与新文件组装。
 * 熔炼自 PdfCraft 的页面整理 / 合并 / 拆分 / 提取能力，用 TypeScript 重写；
 * 加密文档（带 /Encrypt）直接给出可行动的错误，不假装能读。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/daily/pdf/engine
 */
import { inflateSync } from 'node:zlib'

/** 一个间接对象：原始值（数字引用仍是 {ref}）与序列化后的正文。 */
export interface PdfObject {
  num: number
  value: PdfValue
  raw: string
}

/** 对象里的值：数字引用 / 名字 / 数字 / 其他标量或复合结构的原文。 */
export type PdfValue =
  | { ref: number }
  | { name: string }
  | { number: number }
  | { other: string }

/** 打开后的文档：对象表、根节点、页树与加密标记。 */
export interface PdfDocument {
  objects: Map<number, PdfObject>
  trailer: Map<string, PdfValue>
  root: number
  pages: PageRef[]
  encrypted: boolean
  version: string
  /** 原文件按 latin1 读出的全文：流数据与对象定位都基于同一份文本。 */
  text: string
}

/** 页树里的一页：页面对象号、父页树节点与继承来的资源。 */
export interface PageRef {
  id: number
  parent: number
  resources: number | null
}

const WHITESPACE = new Set([' ', '\n', '\r', '\t', '\f', '\0'])
const DELIMITERS = new Set(['(', ')', '<', '>', '[', ']', '{', '}', '/', '%'])

class Reader {
  private index = 0
  constructor (private readonly text: string) {}

  eof (): boolean { return this.index >= this.text.length }
  peek (): string { return this.text[this.index] ?? '' }
  next (): string { return this.text[this.index++] ?? '' }

  skipSpace (): void {
    while (!this.eof()) {
      const char = this.peek()
      if (WHITESPACE.has(char)) { this.index += 1; continue }
      if (char === '%') {
        while (!this.eof() && this.peek() !== '\n' && this.peek() !== '\r') this.index += 1
        continue
      }
      break
    }
  }

  /** 读一个完整的 PDF 值（引用、名字、数字、字面量 / 十六进制字符串、数组、字典）。返回原文与归类。 */
  readValue (): { raw: string; value: PdfValue } {
    this.skipSpace()
    const start = this.index
    const char = this.peek()
    if (char === '[') { this.readArray(); return { raw: this.text.slice(start, this.index), value: { other: this.text.slice(start, this.index) } } }
    if (char === '<' && this.text[this.index + 1] !== '<') { this.readHexString(); return { raw: this.text.slice(start, this.index), value: { other: this.text.slice(start, this.index) } } }
    if (char === '(') { this.readLiteralString(); return { raw: this.text.slice(start, this.index), value: { other: this.text.slice(start, this.index) } } }
    if (char === '<' && this.text[this.index + 1] === '<') { this.readDict(); return { raw: this.text.slice(start, this.index), value: { other: this.text.slice(start, this.index) } } }
    if (char === '/') {
      this.index += 1
      while (!this.eof() && !WHITESPACE.has(this.peek()) && !DELIMITERS.has(this.peek())) this.index += 1
      return { raw: this.text.slice(start, this.index), value: { name: this.text.slice(start + 1, this.index) } }
    }
    // 关键字或数字；数字后面可能跟「整数 整数 R」构成引用。
    const before = this.index
    while (!this.eof() && !WHITESPACE.has(this.peek()) && !DELIMITERS.has(this.peek())) this.index += 1
    // 孤立的定界符（如 ] >> 出现在不该出现的位置）：吞掉一个字符保证前进，避免死循环。
    if (this.index === before) this.index += 1
    const token = this.text.slice(start, this.index)
    if (/^\d+$/.test(token)) {
      const save = this.index
      this.skipSpace()
      const genStart = this.index
      while (!this.eof() && /\d/.test(this.peek())) this.index += 1
      const gen = this.text.slice(genStart, this.index)
      this.skipSpace()
      if (gen && this.peek() === 'R' && !/[A-Za-z0-9]/.test(this.text[this.index + 1] ?? '')) {
        this.index += 1
        return { raw: `${token} ${gen} R`, value: { ref: Number(token) } }
      }
      this.index = save
      return { raw: token, value: { number: Number(token) } }
    }
    return { raw: token, value: { other: token } }
  }

  private readArray (): void {
    this.index += 1
    for (;;) {
      this.skipSpace()
      if (this.eof()) return
      if (this.peek() === ']') { this.index += 1; return }
      this.readValue()
    }
  }

  private readDict (): void {
    this.index += 2
    for (;;) {
      this.skipSpace()
      if (this.eof()) return
      if (this.peek() === '>' && this.text[this.index + 1] === '>') { this.index += 2; return }
      this.readValue()
    }
  }

  private readHexString (): void {
    this.index += 1
    while (!this.eof() && this.peek() !== '>') this.index += 1
    this.index += 1
  }

  private readLiteralString (): void {
    this.index += 1
    let depth = 1
    while (!this.eof() && depth > 0) {
      const char = this.next()
      if (char === '\\') this.index += 1
      else if (char === '(') depth += 1
      else if (char === ')') depth -= 1
    }
  }
}

/** 在字典原文里取键对应的值（不建完整树，够用于 /Root /Pages /Resources 这类查找）。 */
export function dictGet (raw: string, key: string): PdfValue | null {
  const reader = new Reader(raw)
  reader.skipSpace()
  if (reader.peek() !== '<') return null
  reader.readValue() // 整个字典
  // 重新逐项扫描，保留键值配对。
  const inner = new Reader(raw.slice(raw.indexOf('<<') + 2, raw.lastIndexOf('>>')))
  for (;;) {
    inner.skipSpace()
    if (inner.eof()) return null
    const item = inner.readValue()
    if (item.value && 'name' in item.value) {
      const next = inner.readValue()
      if (item.value.name === key) return next.value
    }
  }
}

/** 对象号 → 该对象在原文里的起始偏移（流数据内的假对象头不会覆盖已索引的真对象）。 */
const objectStarts = new WeakMap<PdfDocument, Map<number, number>>()

/** 解析所有「N G obj … endobj」对象；对象流（/ObjStm）里的对象也展开进来。 */
function parseObjects (text: string): { objects: Map<number, PdfObject>; starts: Map<number, number> } {
  const objects = new Map<number, PdfObject>()
  const starts = new Map<number, number>()
  const header = /(\d+)\s+(\d+)\s+obj\b/g
  let match: RegExpExecArray | null
  while ((match = header.exec(text))) {
    const num = Number(match[1])
    const start = header.lastIndex
    const end = text.indexOf('endobj', start)
    if (end < 0) continue
    header.lastIndex = end
    const body = text.slice(start, end)
    const streamAt = body.search(/stream\r?\n/)
    let raw = body
    if (streamAt >= 0) {
      // 去掉流数据，只留字典部分作为对象正文。
      raw = body.slice(0, streamAt)
    }
    const reader = new Reader(raw.trim())
    const { value } = reader.readValue()
    objects.set(num, { num, value, raw: raw.trim() })
    // 记录每个对象号第一次出现的偏移；后出现的（流数据里的伪对象头）不覆盖。
    if (!starts.has(num)) starts.set(num, start)
  }
  return { objects, starts }
}

/** 对象流里的对象：按 /N 与 /First 偏移切开，逐个登记（不覆盖已有的直接对象）。 */
function expandObjectStreams (text: string, objects: Map<number, PdfObject>, starts?: Map<number, number>): void {
  for (const object of [...objects.values()]) {
    const type = dictGet(object.raw, 'Type')
    if (!type || !('name' in type) || type.name !== 'ObjStm') continue
    const stream = starts ? streamOfIndexed(text, starts, object.num) : null
    if (!stream) continue
    const first = dictGet(object.raw, 'First')
    const count = dictGet(object.raw, 'N')
    if (!first || !('number' in first) || !count || !('number' in count)) continue
    const data = stream.toString('latin1')
    const header = data.slice(0, first.number).trim().split(/\s+/)
    for (let index = 0; index < count.number; index += 1) {
      const num = Number(header[index * 2])
      const offset = Number(header[index * 2 + 1])
      const nextOffset = index + 1 < count.number ? Number(header[(index + 1) * 2 + 1]) : data.length - first.number
      if (!Number.isFinite(num) || objects.has(num)) continue
      const raw = data.slice(first.number + offset, first.number + nextOffset).trim()
      const { value } = new Reader(raw).readValue()
      objects.set(num, { num, value, raw })
    }
  }
}

/** 取某个对象的流数据并解码 Flate；没有流时返回 null。追加的叠加流优先查登记表。 */
export function streamOf (text: string, num: number, appended?: Map<number, Buffer>): Buffer | null {
  const overlay = appended?.get(num)
  if (overlay) return overlay
  return streamAt(text, firstObjectStart(text, num))
}

/** 按已建立的偏移索引取流（打开文档之后使用）。 */
function streamOfIndexed (text: string, starts: Map<number, number>, num: number): Buffer | null {
  return streamAt(text, starts.get(num) ?? -1)
}

/** 原文里某对象号第一次出现的正文起点；找不到为 -1。 */
function firstObjectStart (text: string, num: number): number {
  const pattern = new RegExp(`(?:^|[^0-9])${num}\\s+0\\s+obj\\b`)
  const hit = pattern.exec(text)
  return hit ? hit.index + hit[0].length : -1
}

/** 从对象正文起点取流并解码。 */
function streamAt (text: string, start: number): Buffer | null {
  if (start < 0) return null
  const end = text.indexOf('endobj', start)
  if (end < 0) return null
  const body = text.slice(start, end)
  const streamAt = body.search(/stream\r?\n/)
  if (streamAt < 0) return null
  const after = body.indexOf('\n', streamAt) + 1
  const endStream = body.lastIndexOf('endstream')
  if (endStream < 0) return null
  const bytes = Buffer.from(body.slice(after, endStream).replace(/\r?\n$/, ''), 'latin1')
  const dict = body.slice(0, streamAt)
  const filter = dictGet(dict, 'Filter')
  const isFlate = filter && 'name' in filter && filter.name === 'FlateDecode'
  if (!isFlate) return bytes
  // 字典声明 Flate 但数据可能已是明文（例如本插件压缩后的输出里仍残留旧 /Filter）：
  // 以 zlib 帧头判断，失败时按原样返回。
  const looksFlate = bytes.length > 1 && (bytes[0] ?? 0) === 0x78
  if (!looksFlate) return bytes
  try {
    return inflateSync(bytes, { finishFlush: 2 })
  } catch {
    return bytes
  }
}

function trailerValues (text: string, objects: Map<number, PdfObject>): Map<string, PdfValue> {
  const trailer = new Map<string, PdfValue>()
  for (const match of text.matchAll(/trailer\s*<<([\s\S]*?)>>/g)) {
    const raw = `<<${match[1] ?? ''}>>`
    for (const key of ['Root', 'Info', 'Size', 'Encrypt']) {
      const value = dictGet(raw, key)
      if (value) trailer.set(key, value)
    }
  }
  // 交叉引用流（xref stream）：字典里的 /Root /Info /Encrypt 在对象里。
  for (const object of objects.values()) {
    if (!/\/Type\s*\/XRef\b/.test(object.raw)) continue
    for (const key of ['Root', 'Info', 'Size', 'Encrypt', 'Prev']) {
      const value = dictGet(object.raw, key)
      if (value && !trailer.has(key)) trailer.set(key, value)
    }
  }
  return trailer
}

/** 走页树收集页面，沿 /Parent 继承 /Resources。 */
function collectPages (objects: Map<number, PdfObject>, rootPages: number): PageRef[] {
  const pages: PageRef[] = []
  // 环形或过深的页树不能递归到栈溢出：每个对象只进入一次，并限制深度。
  const visited = new Set<number>()
  const visit = (id: number, inherited: number | null, depth: number): void => {
    if (depth > 64 || visited.has(id)) return
    visited.add(id)
    const object = objects.get(id)
    if (!object) return
    const resourcesValue = dictGet(object.raw, 'Resources')
    // 资源可以是引用对象，也可以是内联字典：内联字典没有对象号，继承时保留为 null 并在取用时回退。
    const resources = resourcesValue && 'ref' in resourcesValue ? resourcesValue.ref : inherited
    const type = dictGet(object.raw, 'Type')
    const kids = dictGet(object.raw, 'Kids')
    const isPages = (type && 'name' in type && type.name === 'Pages') || (kids && 'other' in kids)
    if (isPages && kids && 'other' in kids) {
      for (const kid of kids.other.match(/(\d+)\s+0\s+R/g) ?? []) {
        visit(Number(kid.split(/\s+/)[0]), resources, depth + 1)
      }
      return
    }
    pages.push({ id, parent: id, resources })
  }
  visit(rootPages, null, 0)
  return pages
}

/**
 * 打开 PDF。
 * @param bytes - 完整文件字节。
 * @returns 对象表、页树与加密标记。
 */
export function openPdf (bytes: Uint8Array): PdfDocument {
  const text = Buffer.from(bytes).toString('latin1')
  const versionMatch = /%PDF-(\d\.\d)/.exec(text.slice(0, 16))
  if (!versionMatch) throw new Error('不是有效的 PDF 文件')
  const { objects, starts } = parseObjects(text)
  expandObjectStreams(text, objects, starts)
  const trailer = trailerValues(text, objects)
  const encrypted = trailer.has('Encrypt')
  const rootValue = trailer.get('Root')
  const root = rootValue && 'ref' in rootValue ? rootValue.ref : 0
  const rootObject = root ? objects.get(root) : undefined
  const pagesValue = rootObject ? dictGet(rootObject.raw, 'Pages') : null
  const pagesRef = pagesValue && 'ref' in pagesValue ? pagesValue.ref : 0
  const pages = pagesRef ? collectPages(objects, pagesRef) : []
  const document: PdfDocument = { objects, trailer, root, pages, encrypted, version: versionMatch[1] ?? '1.4', text }
  objectStarts.set(document, starts)
  return document
}

/** 单页对象的引用顺序：按页整理的入口。 */
export function pageIds (document: PdfDocument): number[] {
  return document.pages.map(page => page.id)
}

/** 页面的显示尺寸（已考虑 /Rotate 的 90/270 交换），单位 pt。 */
export function pageSize (document: PdfDocument, pageIndex: number): { width: number; height: number } {
  const page = document.pages[pageIndex]
  const raw = page ? document.objects.get(page.id)?.raw ?? '' : ''
  const box = /\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(raw)
  let width = box ? Math.abs(Number(box[3]) - Number(box[1])) : 595.28
  let height = box ? Math.abs(Number(box[4]) - Number(box[2])) : 841.89
  if (!box) {
    // 页面可能继承页树节点的 /MediaBox。
    const inherited = inheritedValue(document, pageIndex, 'MediaBox')
    const match = inherited ? /\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(inherited) : null
    if (match) {
      width = Math.abs(Number(match[3]) - Number(match[1]))
      height = Math.abs(Number(match[4]) - Number(match[2]))
    }
  }
  const rotation = Number(/\/Rotate\s+(-?\d+)/.exec(raw)?.[1] ?? 0)
  const normalized = ((rotation % 360) + 360) % 360
  return normalized === 90 || normalized === 270 ? { width: height, height: width } : { width, height }
}

/** 页面或其祖先页树节点的某个条目原文（/MediaBox /Resources 等可继承）。 */
export function inheritedValue (document: PdfDocument, pageIndex: number, key: string): string | null {
  const page = document.pages[pageIndex]
  if (!page) return null
  const direct = dictGet(document.objects.get(page.id)?.raw ?? '', key)
  if (direct) return 'ref' in direct ? document.objects.get(direct.ref)?.raw ?? null : 'other' in direct ? direct.other : null
  // 页树节点：沿所有 /Pages 对象查，命中即返回。
  for (const object of document.objects.values()) {
    if (!/\/Type\s*\/Pages\b/.test(object.raw)) continue
    const value = dictGet(object.raw, key)
    if (value && 'other' in value) return value.other
  }
  return null
}

/** 页面内容流的拼接字节（/Contents 可为单个流或流数组）。 */
export function pageContent (document: PdfDocument, pageIndex: number): Buffer {
  const page = document.pages[pageIndex]
  const raw = page ? document.objects.get(page.id)?.raw ?? '' : ''
  const contents = dictGet(raw, 'Contents')
  const appended = appendedStreams.get(document)
  const parts: Buffer[] = []
  if (contents && 'ref' in contents) {
    const stream = streamOf(document.text, contents.ref, appended)
    if (stream) parts.push(stream)
  } else if (contents && 'other' in contents) {
    for (const ref of contents.other.match(/(\d+)\s+\d+\s+R/g) ?? []) {
      const stream = streamOf(document.text, Number(ref.split(/\s+/)[0]), appended)
      if (stream) parts.push(stream)
    }
  }
  return Buffer.concat(parts)
}

/**
 * 新建一个内容流对象，并把页面 /Contents 指向它（替换原来的内容）。
 * 用于页内文字编辑：原流保持不动，新流写入改写后的完整内容。
 */
export function setPageContent (document: PdfDocument, pageIndex: number, content: Buffer): void {
  const page = document.pages[pageIndex]
  if (!page) return
  let streams = appendedStreams.get(document)
  if (!streams) { streams = new Map(); appendedStreams.set(document, streams) }
  const maxNum = Math.max(0, ...document.objects.keys(), ...streams.keys())
  const streamNum = maxNum + 1
  document.objects.set(streamNum, { num: streamNum, value: { other: '' }, raw: `<< /Length ${content.length} >>` })
  streams.set(streamNum, content)
  setPageEntry(document, pageIndex, 'Contents', `${streamNum} 0 R`)
}

/** 页面的 /Resources 原文（直接字典或引用对象）。 */export function pageResources (document: PdfDocument, pageIndex: number): string {
  const page = document.pages[pageIndex]
  const raw = page ? document.objects.get(page.id)?.raw ?? '' : ''
  const value = dictGet(raw, 'Resources')
  if (value && 'ref' in value) return document.objects.get(value.ref)?.raw ?? '<< >>'
  if (value && 'other' in value) return value.other
  const inherited = inheritedValue(document, pageIndex, 'Resources')
  return inherited ?? '<< >>'
}

/** 改写页面字典的某个条目：存在就替换，不存在就插入到字典开头。 */
export function setPageEntry (document: PdfDocument, pageIndex: number, key: string, value: string): void {
  const page = document.pages[pageIndex]
  const object = page ? document.objects.get(page.id) : undefined
  if (!object) return
  object.raw = setDictEntry(object.raw, key, value)
}

/** 在字典原文里设置 /key 的值：已有则按值类型替换，没有则插入到 << 之后。 */
export function setDictEntry (raw: string, key: string, value: string): string {
  const keyMatch = new RegExp(`/${key}(?=[\\s/<\\[\\d.+-])`).exec(raw)
  if (!keyMatch) return raw.replace(/^<<\s*/, `<< /${key} ${value} `)
  // 从键后第一个非空白字符起，按值类型确定结束位置：数组/字典按括号配对，其余读到下一个键或字典尾。
  const start = keyMatch.index + keyMatch[0].length
  const rest = raw.slice(start)
  const lead = /^\s*/.exec(rest)?.[0]?.length ?? 0
  const from = start + lead
  const first = raw[from] ?? ''
  let end = from
  if (first === '[') end = balancedEnd(raw, from, '[', ']')
  else if (first === '<' && raw[from + 1] === '<') end = balancedEnd(raw, from, '<<', '>>')
  else {
    const token = /^[^\s/>\[\]<>]+/.exec(raw.slice(from))?.[0] ?? ''
    end = from + token.length
    // 「N 0 R」形式的引用要连同后面两个记号一起替换。
    if (/^\d+$/.test(token)) {
      const ref = /^\s+\d+\s+R/.exec(raw.slice(end))
      if (ref) end += ref[0].length
    }
  }
  return `${raw.slice(0, from)}${value}${raw.slice(end)}`
}

/** 从 start（指向开括号）起找配对的闭括号之后的位置。 */
function balancedEnd (value: string, start: number, open: string, close: string): number {
  let depth = 0
  for (let index = start; index < value.length; index += 1) {
    if (value.startsWith(open, index)) { depth += 1; index += open.length - 1; continue }
    if (value.startsWith(close, index)) {
      depth -= 1
      index += close.length - 1
      if (!depth) return index + 1
    }
  }
  return value.length
}

/** 从整份文档可达的对象集合（catalog、页树、页面及其引用），压缩与清理时据此丢弃孤儿对象。 */
export function reachableObjects (document: PdfDocument): Set<number> {
  const reached = new Set<number>()
  const visit = (num: number): void => {
    if (reached.has(num)) return
    reached.add(num)
    const object = document.objects.get(num)
    if (!object) return
    for (const match of object.raw.matchAll(/(\d+)\s+\d+\s+R\b/g)) visit(Number(match[1]))
  }
  if (document.root) visit(document.root)
  for (const page of document.pages) visit(page.id)
  const info = document.trailer.get('Info')
  if (info && 'ref' in info) visit(info.ref)
  return reached
}

/** 文档信息字典里的一个字段（/Title /Author /Subject /Keywords /Creator /Producer）。 */
export function infoValue (document: PdfDocument, key: string): string {
  const info = document.trailer.get('Info')
  const object = info && 'ref' in info ? document.objects.get(info.ref) : undefined
  if (!object) return ''
  const pattern = new RegExp(`/${key}\\s*(\\([^)]*\\)|<[0-9A-Fa-f\\s]*>)`)
  const match = pattern.exec(object.raw)
  if (!match) return ''
  const token = match[1] ?? ''
  if (token.startsWith('<')) {
    const hex = token.slice(1, -1).replace(/\s+/g, '')
    const bytes = Buffer.from(hex, 'hex')
    // 带 BOM 的是 UCS-2（大端）文本；否则按单字节文本处理。
    if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) return bytes.subarray(2).swap16().toString('utf16le')
    return bytes.toString('latin1')
  }
  return token.slice(1, -1).replace(/\\([\\()])/g, '$1')
}

/** 追加到页面内容末尾的流：按文档登记，组装器读取时并入。 */
export const appendedStreams = new WeakMap<PdfDocument, Map<number, Buffer>>()

/**
 * 在页面内容流末尾追加一段绘制代码（保留原内容），并确保页面资源里有指定字体。
 * 内容以数组形式挂到 /Contents，原流不动，追加流是独立对象。
 * @param fontName - 绘制代码里用的字体资源名（如 FStamp）。
 * @param fontDict - 字体字典原文；资源里已有同名条目时不重复添加。
 */
export function appendPageOverlay (document: PdfDocument, pageIndex: number, overlay: string, fontName = 'FStamp', fontDict = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'): void {
  const page = document.pages[pageIndex]
  const object = page ? document.objects.get(page.id) : undefined
  if (!object) return
  let streams = appendedStreams.get(document)
  if (!streams) { streams = new Map(); appendedStreams.set(document, streams) }
  const maxNum = Math.max(0, ...document.objects.keys(), ...streams.keys())
  const streamNum = maxNum + 1
  const bytes = Buffer.from(overlay, 'latin1')
  document.objects.set(streamNum, { num: streamNum, value: { other: '' }, raw: `<< /Length ${bytes.length} >>` })
  streams.set(streamNum, bytes)
  ensureFont(document, pageIndex, fontName, (() => {
    const fontNum = streamNum + 1
    document.objects.set(fontNum, { num: fontNum, value: { other: fontDict }, raw: fontDict })
    return fontNum
  })())
  const existing = /\/Contents\s+(\d+)\s+0\s+R/.exec(object.raw)
  const array = /\/Contents\s*\[([^\]]*)\]/.exec(object.raw)
  if (array) object.raw = object.raw.replace(/\/Contents\s*\[[^\]]*\]/, `/Contents [${(array[1] ?? '').trim()} ${streamNum} 0 R]`)
  else if (existing) object.raw = object.raw.replace(/\/Contents\s+\d+\s+0\s+R/, `/Contents [${existing[1]} 0 R ${streamNum} 0 R]`)
  else object.raw = object.raw.replace(/^<<\s*/, `<< /Contents ${streamNum} 0 R `)
}

/** 确保页面（或继承来的）资源字典里 /Font 下有 name → fontNum。 */
function ensureFont (document: PdfDocument, pageIndex: number, name: string, fontNum: number): void {
  addPageResource(document, pageIndex, 'Font', name, fontNum)
}

/** 要贴到页面上的图片：宽高、编码方式（jpeg 原样 / rgb 需 Flate 压缩）与数据。 */
export interface PdfImageOverlay {
  width: number
  height: number
  kind: 'jpeg' | 'rgb'
  data: Buffer
}

/**
 * 在页面指定矩形里画一张图片（签名、印章等），保留原内容。
 * 图片作为 Image XObject 登记到页面 /XObject 资源，内容流用 cm 定位后 Do 绘制。
 * @param rect - 目标矩形（pt，左下角原点）。
 */
export function drawImageOnPage (document: PdfDocument, pageIndex: number, image: PdfImageOverlay, rect: { x: number; y: number; width: number; height: number }): void {
  const page = document.pages[pageIndex]
  const object = page ? document.objects.get(page.id) : undefined
  if (!page || !object) throw new Error(`第 ${pageIndex + 1} 页不存在`)
  if (rect.width <= 0 || rect.height <= 0) throw new Error('签名区域不能为空：请给出 width 与 height')
  let streams = appendedStreams.get(document)
  if (!streams) { streams = new Map(); appendedStreams.set(document, streams) }
  const maxNum = Math.max(0, ...document.objects.keys(), ...streams.keys())
  const imageNum = maxNum + 1
  // 组装器把追加流视为「已解码」并去掉 /Filter，所以这里只能写未压缩的 RGB 像素。
  if (image.kind !== 'rgb') throw new Error('签名图片只支持 PNG：请上传 PNG 或手写生成')
  const imageData = image.data
  document.objects.set(imageNum, {
    num: imageNum, value: { other: '' },
    raw: `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${imageData.length} >>`,
  })
  streams.set(imageNum, imageData)
  addPageResource(document, pageIndex, 'XObject', 'SigImg', imageNum)
  const overlay = `q ${rect.width.toFixed(2)} 0 0 ${rect.height.toFixed(2)} ${rect.x.toFixed(2)} ${rect.y.toFixed(2)} cm /SigImg Do Q`
  const contentNum = imageNum + 1
  const content = Buffer.from(overlay, 'latin1')
  document.objects.set(contentNum, { num: contentNum, value: { other: '' }, raw: `<< /Length ${content.length} >>` })
  streams.set(contentNum, content)
  const existing = /\/Contents\s+(\d+)\s+0\s+R/.exec(object.raw)
  const array = /\/Contents\s*\[([^\]]*)\]/.exec(object.raw)
  if (array) object.raw = object.raw.replace(/\/Contents\s*\[[^\]]*\]/, `/Contents [${(array[1] ?? '').trim()} ${contentNum} 0 R]`)
  else if (existing) object.raw = object.raw.replace(/\/Contents\s+\d+\s+0\s+R/, `/Contents [${existing[1]} 0 R ${contentNum} 0 R]`)
  else object.raw = object.raw.replace(/^<<\s*/, `<< /Contents ${contentNum} 0 R `)
}

/** 注释类型：高亮、便签、删除线。 */
export type PdfAnnotationKind = 'highlight' | 'note' | 'strikeout'

/** 一条待写入的注释：页号（0 起）、矩形（pt，左下角原点）与文字。 */
export interface PdfAnnotationInput {
  page: number
  kind: PdfAnnotationKind
  x: number
  y: number
  width: number
  height: number
  text?: string
  author?: string
  color?: [number, number, number]
}

const ANNOTATION_KINDS: Record<PdfAnnotationKind, { subtype: string; label: string; defaultColor: [number, number, number] }> = {
  highlight: { subtype: 'Highlight', label: '高亮', defaultColor: [1, 0.9, 0.25] },
  note: { subtype: 'Text', label: '便签', defaultColor: [1, 0.8, 0.2] },
  strikeout: { subtype: 'StrikeOut', label: '删除线', defaultColor: [0.9, 0.2, 0.2] },
}

/** 注释可用的类型与中文名。 */
export function annotationKinds (): Array<{ kind: PdfAnnotationKind; label: string }> {
  return (Object.keys(ANNOTATION_KINDS) as PdfAnnotationKind[]).map(kind => ({ kind, label: ANNOTATION_KINDS[kind].label }))
}

/** PDF 字面字符串：非 ASCII 文本写成带 BOM 的 UTF-16BE 十六进制串。 */
function pdfTextString (value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return `(${value.replace(/[\\()]/g, '\\$&')})`
  const hex = Buffer.from(value, 'utf16le').swap16().toString('hex').toUpperCase()
  return `<FEFF${hex}>`
}

function formatDate (date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `D:${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/**
 * 把注释写成真正的 PDF 注释对象并挂到页面的 /Annots 上（高亮 / 便签 / 删除线）。
 * 注释外观由阅读器绘制，正文和文字不变；返回写入的条数。
 */
export function addAnnotations (document: PdfDocument, inputs: PdfAnnotationInput[]): number {
  const byPage = new Map<number, string[]>()
  for (const input of inputs) {
    if (input.page < 0 || input.page >= document.pages.length) throw new Error(`第 ${input.page + 1} 页不存在`)
    const spec = ANNOTATION_KINDS[input.kind]
    const x1 = Math.min(input.x, input.x + input.width)
    const y1 = Math.min(input.y, input.y + input.height)
    const x2 = Math.max(input.x, input.x + input.width)
    const y2 = Math.max(input.y, input.y + input.height)
    const [r, g, b] = input.color ?? spec.defaultColor
    const color = `${r} ${g} ${b}`
    const rect = `[${x1.toFixed(2)} ${y1.toFixed(2)} ${x2.toFixed(2)} ${y2.toFixed(2)}]`
    const contents = input.text?.trim() ? ` /Contents ${pdfTextString(input.text.trim().slice(0, 2000))}` : ''
    const author = input.author?.trim() ? ` /T ${pdfTextString(input.author.trim().slice(0, 100))}` : ''
    const date = ` /M (${formatDate(new Date())})`
    const common = ` /Type /Annot /Subtype /${spec.subtype} /Rect ${rect} /C [${color}]${contents}${author}${date} /F 4 /P PAGE_REF`
    // 高亮 / 删除线需要 QuadPoints（四角，固定顺序），便签只画图标。
    const quads = input.kind === 'note' ? '' : ` /QuadPoints [${x1.toFixed(2)} ${y2.toFixed(2)} ${x2.toFixed(2)} ${y2.toFixed(2)} ${x1.toFixed(2)} ${y1.toFixed(2)} ${x2.toFixed(2)} ${y1.toFixed(2)}]`
    const objectNum = Math.max(0, ...document.objects.keys()) + 1
    document.objects.set(objectNum, { num: objectNum, value: { other: '' }, raw: `<<${common}${quads} >>` })
    const list = byPage.get(input.page) ?? []
    list.push(`${objectNum} 0 R`)
    byPage.set(input.page, list)
  }
  for (const [pageIndex, refs] of byPage) {
    const page = document.pages[pageIndex]
    const object = page ? document.objects.get(page.id) : undefined
    if (!page || !object) continue
    for (const ref of refs) {
      const num = Number(ref.split(' ')[0])
      const annot = document.objects.get(num)
      if (annot) annot.raw = annot.raw.replace('PAGE_REF', `${page.id} 0 R`)
    }
    const existing = /\/Annots\s*\[([^\]]*)\]/.exec(object.raw)
    if (existing) object.raw = object.raw.replace(/\/Annots\s*\[[^\]]*\]/, `/Annots [${(existing[1] ?? '').trim()} ${refs.join(' ')}]`)
    else if (/\/Annots\s+\d+\s+\d+\s+R/.test(object.raw)) {
      const ref = /\/Annots\s+(\d+)\s+\d+\s+R/.exec(object.raw)?.[1] ?? ''
      object.raw = object.raw.replace(/\/Annots\s+\d+\s+\d+\s+R/, `/Annots [${ref} 0 R ${refs.join(' ')}]`)
    } else object.raw = object.raw.replace(/^<<\s*/, `<< /Annots [${refs.join(' ')}] `)
  }
  return inputs.length
}

/** 在页面的资源字典（含继承来的）里登记一个条目，例如 /ExtGState。 */
export function addPageResource (document: PdfDocument, pageIndex: number, category: string, name: string, num: number): void {
  mutatePageResources(document, pageIndex, resources => addResourceEntry(resources, category, name, num))
}

/** 改写页面资源字典：自有资源直接改，继承来的资源写回到页面上。 */
function mutatePageResources (document: PdfDocument, pageIndex: number, mutate: (resources: string) => string): void {
  const page = document.pages[pageIndex]
  const object = page ? document.objects.get(page.id) : undefined
  if (!object) return
  const resourcesValue = dictGet(object.raw, 'Resources')
  if (resourcesValue && 'ref' in resourcesValue) {
    const resources = document.objects.get(resourcesValue.ref)
    if (resources) resources.raw = mutate(resources.raw)
    return
  }
  if (resourcesValue && 'other' in resourcesValue) {
    // 从原文切出完整的资源字典（含嵌套子字典），不能用最短匹配，否则会截断在 /Font <<…>> 处。
    const start = object.raw.search(/\/Resources\s*<</)
    const end = start >= 0 ? balancedDictEnd(object.raw, object.raw.indexOf('<<', start)) : -1
    if (start >= 0 && end > 0) object.raw = `${object.raw.slice(0, start)}/Resources ${mutate(object.raw.slice(object.raw.indexOf('<<', start), end))}${object.raw.slice(end)}`
    return
  }
  const inherited = inheritedValue(document, pageIndex, 'Resources') ?? '<< >>'
  object.raw = object.raw.replace(/^<<\s*/, `<< /Resources ${mutate(inherited)} `)
}

/** 字典原文里从 start（指向 <<）开始的配对结束位置（'>>' 之后）。 */
function balancedDictEnd (value: string, start: number): number {
  let depth = 0
  for (let index = start; index < value.length - 1; index += 1) {
    const pair = value.slice(index, index + 2)
    if (pair === '<<') { depth += 1; index += 1 } else if (pair === '>>') {
      depth -= 1
      index += 1
      if (depth === 0) return index + 1
    }
  }
  return -1
}

/** 在资源字典原文的某个子字典（/Font /ExtGState …）下加一个条目。 */
export function addResourceEntry (resources: string, category: string, name: string, num: number): string {
  if (new RegExp(`/${name}\\b`).test(resources)) return resources
  const sub = new RegExp(`/${category}\\s*<<([\\s\\S]*?)>>`).exec(resources)
  if (sub) return resources.replace(new RegExp(`/${category}\\s*<<[\\s\\S]*?>>`), `/${category} <<${sub[1] ?? ''} /${name} ${num} 0 R >>`)
  return resources.replace(/^<<\s*/, `<< /${category} << /${name} ${num} 0 R >> `)
}

/** 文本绘制的转义与编码：ASCII 用字面量，其余写成 UCS-2 十六进制。 */
export function textShowing (text: string): string {
  if (/^[\x20-\x7e]*$/.test(text)) return `(${text.replace(/[\\()]/g, '\\$&')})`
  const hex = Buffer.from(text, 'utf16le').swap16().toString('hex').toUpperCase()
  return `<${hex}>`
}

/** 目录条目：标题、层级与（可选的）目标页（1 起）。 */
export interface Bookmark {
  title: string
  level: number
  page: number | null
}

/** catalog 里某个条目的对象号（/Outlines /Names /AcroForm …）。 */
export function catalogRef (document: PdfDocument, key: string): number {
  const catalog = document.objects.get(document.root)
  const value = catalog ? dictGet(catalog.raw, key) : null
  return value && 'ref' in value ? value.ref : 0
}

/** 从名字树（/Names /Kids）里收集 name → 对象号。 */
function nameTreeEntries (document: PdfDocument, nodeId: number, out: Map<string, number>, depth = 0): void {
  if (!nodeId || depth > 32) return
  const node = document.objects.get(nodeId)
  if (!node) return
  const names = dictGet(node.raw, 'Names')
  if (names && 'other' in names) {
    const tokens = [...names.other.matchAll(/\(((?:\\.|[^\\)])*)\)\s+(\d+)\s+\d+\s+R/g)]
    for (const token of tokens) out.set(decodePdfString(token[1] ?? ''), Number(token[2]))
  }
  const kids = dictGet(node.raw, 'Kids')
  if (kids && 'other' in kids) for (const kid of kids.other.match(/(\d+)\s+\d+\s+R/g) ?? []) nameTreeEntries(document, Number(kid.split(/\s+/)[0]), out, depth + 1)
}

/** 解码 PDF 字面量字符串（\n \r \t \\ \( \) 与八进制转义）。 */
export function decodePdfString(value: string): string {
  return value.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_whole, body: string) => {
    const simple: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' }
    if (simple[body] !== undefined) return simple[body]
    return String.fromCharCode(parseInt(body, 8))
  })
}

/** 文档目录（书签）：沿 /Outlines 第一条 /First 与 /Next 链，深度由嵌套决定。 */
export function readBookmarks (document: PdfDocument): Bookmark[] {
  const items: Bookmark[] = []
  const pageIndex = pageIndexById(document)
  const walk = (id: number, level: number, depth: number): void => {
    let current = id
    let guard = 0
    while (current && guard < 5000) {
      guard += 1
      const node = document.objects.get(current)
      if (!node) return
      const title = dictGet(node.raw, 'Title')
      // /Dest 有两种写法：[页对象号 /XYZ …] 或 [页序号 /XYZ …]，以及单独的页对象引用。
      const dest = /\/Dest\s*\[(\d+)/.exec(node.raw)
      const destRefMatch = /\/Dest\s+(\d+)\s+\d+\s+R/.exec(node.raw)
      const destRef = destRefMatch ? Number(destRefMatch[1]) : 0
      let destPage: number | undefined
      if (destRef) destPage = pageIndex.get(destRef)
      else if (dest) {
        const first = Number(dest[1])
        // 对象号存在时按对象号解释；否则当作页序号。
        destPage = pageIndex.has(first) ? pageIndex.get(first) : first
      }
      items.push({
        title: title && 'other' in title ? decodePdfString(stripStringToken(title.other)) : '',
        level,
        page: destPage !== undefined ? destPage + 1 : null,
      })
      const first = dictGet(node.raw, 'First')
      if (first && 'ref' in first && depth < 12) walk(first.ref, level + 1, depth + 1)
      const next = dictGet(node.raw, 'Next')
      if (!next || !('ref' in next)) return
      current = next.ref
    }
  }
  const outlines = catalogRef(document, 'Outlines')
  const root = outlines ? document.objects.get(outlines) : undefined
  const first = root ? dictGet(root.raw, 'First') : null
  if (first && 'ref' in first) walk(first.ref, 1, 0)
  return items
}

function stripStringToken(value: string): string {
  const trimmed = value.trim()
  if (trimmed.startsWith('(')) return trimmed.slice(1, -1)
  if (trimmed.startsWith('<')) {
    const bytes = Buffer.from(trimmed.slice(1, -1).replace(/\s+/g, ''), 'hex')
    if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) return bytes.subarray(2).swap16().toString('utf16le')
    return bytes.toString('latin1')
  }
  return trimmed
}

/** 页面对象号 → 页序号（0 起）。 */
function pageIndexById (document: PdfDocument): Map<number, number> {
  const map = new Map<number, number>()
  document.pages.forEach((page, index) => map.set(page.id, index))
  return map
}

/** 附件：名字 → 对象号（/Names /EmbeddedFiles）。 */
export function readAttachments (document: PdfDocument): Array<{ name: string; size: number }> {
  const names = catalogRef(document, 'Names')
  const entries = new Map<string, number>()
  if (names) {
    const node = document.objects.get(names)
    const files = node ? dictGet(node.raw, 'EmbeddedFiles') : null
    if (files && 'ref' in files) nameTreeEntries(document, files.ref, entries)
  }
  return [...entries.entries()].map(([name, specId]) => {
    const spec = document.objects.get(specId)
    const ef = spec ? dictGet(spec.raw, 'EF') : null
    const streamRef = ef && 'other' in ef ? Number(/\/F\s+(\d+)\s+\d+\s+R/.exec(ef.other)?.[1] ?? 0) : 0
    const stream = streamRef ? streamOf(document.text, streamRef) : null
    return { name, size: stream?.length ?? 0 }
  })
}

/** 表单字段：名字、类型与当前值。 */
export function readFormFields (document: PdfDocument): Array<{ name: string; type: string; value: string }> {
  return readFormFieldNodes(document).map(field => ({ name: field.name, type: field.type, value: field.value }))
}

/** 表单字段及其对象，供填写时直接改写 /V。 */
export function readFormFieldNodes (document: PdfDocument): Array<{ name: string; type: string; value: string; object: PdfObject }> {
  const acro = catalogRef(document, 'AcroForm')
  const root = acro ? document.objects.get(acro) : undefined
  const fields = root ? dictGet(root.raw, 'Fields') : null
  if (!fields || !('other' in fields)) return []
  const out: Array<{ name: string; type: string; value: string; object: PdfObject }> = []
  const visit = (id: number, prefix: string, depth: number): void => {
    const node = document.objects.get(id)
    if (!node || depth > 12) return
    const partial = dictGet(node.raw, 'T')
    const name = partial && 'other' in partial ? prefix + stripStringToken(partial.other) : prefix
    const fieldType = dictGet(node.raw, 'FT')
    const kids = dictGet(node.raw, 'Kids')
    if (fieldType && 'name' in fieldType) {
      const value = dictGet(node.raw, 'V')
      out.push({ name, type: fieldType.name, value: value && 'other' in value ? stripStringToken(value.other) : '', object: node })
    }
    if (kids && 'other' in kids) for (const kid of kids.other.match(/(\d+)\s+\d+\s+R/g) ?? []) visit(Number(kid.split(/\s+/)[0]), name + '.', depth + 1)
  }
  for (const field of fields.other.match(/(\d+)\s+\d+\s+R/g) ?? []) visit(Number(field.split(/\s+/)[0]), '', 0)
  return out
}

/** 表单控件的外观重绘结果。 */
export interface FormAppearanceResult {
  redrawn: number
  skipped: string[]
}

/**
 * 重绘表单控件外观：给每个带 /Rect 的字段生成统一的浅色边框与当前值文字（复选框画勾）。
 * 外观流登记到 appendedStreams，随组装器一并写出；无 /Rect 或非文本字段跳过。
 * @param document - 已打开的文档（原地修改）。
 * @param options.fontSize - 文字大小（pt，默认按控件高度自适应）。
 */
export function redrawFormAppearances (document: PdfDocument, options: { fontSize?: number } = {}): FormAppearanceResult {
  let streams = appendedStreams.get(document)
  if (!streams) { streams = new Map(); appendedStreams.set(document, streams) }
  const nodes = readFormFieldNodes(document)
  const skipped: string[] = []
  let redrawn = 0
  for (const node of nodes) {
    const rectValue = dictGet(node.object.raw, 'Rect')
    const rect = rectValue && 'other' in rectValue
      ? rectValue.other.match(/-?[\d.]+/g)?.map(Number) ?? []
      : []
    if (rect.length < 4) { skipped.push(node.name); continue }
    const [x1, y1, x2, y2] = rect as [number, number, number, number]
    const width = Math.abs(x2 - x1)
    const height = Math.abs(y2 - y1)
    if (width < 2 || height < 2) { skipped.push(node.name); continue }
    const fontSize = Math.max(4, Math.min(options.fontSize ?? Math.round(height * 0.6), height - 2))
    const value = node.value
    let inner = ''
    if (node.type === 'Btn') {
      const box = Math.min(width, height) - 4
      inner = value && value !== 'Off'
        ? `q 0.15 0.4 0.85 rg ${(width - box) / 2 + 2} ${(height - box) / 2 + 2} ${box} ${box} re f Q`
        : ''
    } else if (value) {
      // 单行显示：把换行压成空格，按宽度粗略截断，避免文字溢出控件。
      const line = value.replace(/\s+/g, ' ').trim()
      const maxChars = Math.max(1, Math.floor((width - 6) / (fontSize * 0.55)))
      const shown = line.length > maxChars ? `${line.slice(0, Math.max(1, maxChars - 1))}…` : line
      inner = `BT /Helv ${fontSize.toFixed(2)} Tf 0 0 0 rg 3 ${((height - fontSize) / 2 + fontSize * 0.22).toFixed(2)} Td ${pdfTextString(shown)} Tj ET`
    }
    const appearance = `q 1 1 1 rg 0 0 ${width.toFixed(2)} ${height.toFixed(2)} re f 0.6 0.6 0.62 RG 0.8 w 0.4 0.4 ${(width - 0.8).toFixed(2)} ${(height - 0.8).toFixed(2)} re S Q ${inner}`
    const streamNum = Math.max(0, ...document.objects.keys(), ...streams.keys()) + 1
    const bytes = Buffer.from(appearance, 'latin1')
    document.objects.set(streamNum, {
      num: streamNum, value: { other: '' },
      raw: `<< /Type /XObject /Subtype /Form /BBox [0 0 ${width.toFixed(2)} ${height.toFixed(2)}] /Resources << /Font << /Helv ${streamNum + 1} 0 R >> >> /Length ${bytes.length} >>`,
    })
    streams.set(streamNum, bytes)
    document.objects.set(streamNum + 1, { num: streamNum + 1, value: { other: '' }, raw: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>' })
    node.object.raw = setDictEntry(setDictEntry(node.object.raw, 'AP', `<< /N ${streamNum} 0 R >>`), 'DA', '(/Helv 0 Tf 0 g)')
    redrawn += 1
  }
  return { redrawn, skipped }
}

/** 清空表单字段的值（扁平化前去掉 /AcroForm）。 */
export function flattenForms (document: PdfDocument): number {
  const acro = catalogRef(document, 'AcroForm')
  if (!acro) return 0
  const count = readFormFields(document).length
  const catalog = document.objects.get(document.root)
  if (catalog) catalog.raw = catalog.raw.replace(/\/AcroForm\s+\d+\s+\d+\s+R/, '')
  document.pages.forEach((_, index) => {
    const page = document.pages[index]
    const object = page ? document.objects.get(page.id) : undefined
    if (object) object.raw = object.raw.replace(/\/Annots\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/, '')
  })
  return count
}

/** 去掉全部注释（链接、批注、表单控件都在 /Annots 里）；返回去掉的条数。 */
export function removeAnnotations (document: PdfDocument): number {
  let removed = 0
  document.pages.forEach((_, index) => {
    const page = document.pages[index]
    const object = page ? document.objects.get(page.id) : undefined
    if (!object) return
    const annots = /\/Annots\s*\[([^\]]*)\]/.exec(object.raw)
    if (annots) {
      removed += (annots[1] ?? '').match(/\d+\s+\d+\s+R/g)?.length ?? 0
      object.raw = object.raw.replace(/\/Annots\s*\[[^\]]*\]/, '')
    } else if (/\/Annots\s+\d+\s+\d+\s+R/.test(object.raw)) {
      removed += 1
      object.raw = object.raw.replace(/\/Annots\s+\d+\s+\d+\s+R/, '')
    }
  })
  return removed
}

/** 页面里引用的图片 XObject：对象号、宽高与过滤方式（是否可原样导出）。 */
export function pageImages (document: PdfDocument, pageIndex: number): Array<{ id: number; width: number; height: number; filter: string }> {
  const resources = pageResources(document, pageIndex)
  const xobjects = /\/XObject\s*<<([\s\S]*?)>>/.exec(resources)?.[1] ?? ''
  const images: Array<{ id: number; width: number; height: number; filter: string }> = []
  for (const entry of xobjects.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) {
    const id = Number(entry[2])
    const object = document.objects.get(id)
    if (!object || !/\/Subtype\s*\/Image\b/.test(object.raw)) continue
    const width = Number(/\/Width\s+(\d+)/.exec(object.raw)?.[1] ?? 0)
    const height = Number(/\/Height\s+(\d+)/.exec(object.raw)?.[1] ?? 0)
    const filter = /\/Filter\s*(\[[^\]]*\]|\/\w+)/.exec(object.raw)?.[1] ?? ''
    images.push({ id, width, height, filter })
  }
  return images
}
