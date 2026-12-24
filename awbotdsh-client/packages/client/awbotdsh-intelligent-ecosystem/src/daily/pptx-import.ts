import { posix } from 'node:path'
import { extractEntry, readCentralDirectory } from './xlsx-codec.ts'
import { PPT_STYLES } from './ppt-styles.ts'

const MAX_PPTX_BYTES = 48 * 1024 * 1024
const MAX_SLIDES = 80
const MAX_ELEMENTS = 400
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_TEXT = 20_000

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
}

const decoder = new TextDecoder('utf-8', { fatal: false })

export interface ImportedPptx {
  title: string
  slides: Array<Record<string, unknown>>
}

function decodeXml(text: string): string {
  return text.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|lt|gt|amp|quot|apos);/g, (match, hex: string | undefined, dec: string | undefined) => {
    if (hex) return String.fromCodePoint(Number.parseInt(hex, 16))
    if (dec) return String.fromCodePoint(Number.parseInt(dec, 10))
    const named: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&apos;': "'" }
    return named[match] ?? match
  })
}

function attr(tag: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = tag.match(new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*"([^"]*)"`))
  return match?.[1] === undefined ? null : decodeXml(match[1])
}

function numberAttr(tag: string, name: string, fallback: number): number {
  const raw = attr(tag, name)
  if (raw === null || raw.trim() === '') return fallback
  const value = Number(raw)
  return Number.isFinite(value) ? value : fallback
}

function colorOf(raw: string | null): string | undefined {
  return raw && /^[0-9a-fA-F]{6}$/.test(raw.trim()) ? `#${raw.trim().toUpperCase()}` : undefined
}

function textContent(xml: string): string {
  let out = ''
  for (const match of xml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)) out += decodeXml(match[1] ?? '')
  return out
}

function relsPathOf(partPath: string): string {
  return posix.join(posix.dirname(partPath), '_rels', `${posix.basename(partPath)}.rels`)
}

function parseRels(xml: string | undefined): Map<string, { target: string; type: string }> {
  const out = new Map<string, { target: string; type: string }>()
  if (!xml) return out
  for (const match of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = match[0]
    const id = attr(tag, 'Id')
    const target = attr(tag, 'Target')
    if (id && target) out.set(id, { target, type: attr(tag, 'Type') ?? '' })
  }
  return out
}

function resolveTarget(partPath: string, target: string): string {
  if (target.startsWith('/')) return target.replace(/^\/+/, '')
  return posix.normalize(posix.join(posix.dirname(partPath), target))
}

function xfrmOf(xml: string): { x: number; y: number; w: number; h: number; rotation: number } | null {
  const block = xml.match(/<(?:a|p):xfrm\b[^>]*>([\s\S]*?)<\/(?:a|p):xfrm>/)
  const open = xml.match(/<(?:a|p):xfrm\b[^>]*>/)?.[0] ?? ''
  if (!block) return null
  const off = block[1]?.match(/<a:off\b[^>]*>/)?.[0] ?? ''
  const ext = block[1]?.match(/<a:ext\b[^>]*>/)?.[0] ?? ''
  if (!off || !ext) return null
  return {
    x: numberAttr(off, 'x', 0),
    y: numberAttr(off, 'y', 0),
    w: Math.max(1, numberAttr(ext, 'cx', 1)),
    h: Math.max(1, numberAttr(ext, 'cy', 1)),
    rotation: numberAttr(open, 'rot', 0) / 60_000,
  }
}

function parseZips(bytes: Uint8Array): Map<string, Uint8Array> {
  if (!bytes.length) throw new Error('请选择要导入的 .pptx 文件')
  if (bytes.length > MAX_PPTX_BYTES) throw new Error(`文件超过 ${Math.floor(MAX_PPTX_BYTES / 1024 / 1024)} MB 上限`)
  let entries
  try {
    entries = readCentralDirectory(bytes)
  } catch (error) {
    throw new Error(`不是有效的 PPTX：${error instanceof Error ? error.message : String(error)}`)
  }
  if (entries.length > 2048) throw new Error('PPTX 部件数量过多，已拒绝导入')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const parts = new Map<string, Uint8Array>()
  for (const entry of entries) {
    try {
      parts.set(entry.name, extractEntry(bytes, view, entry))
    } catch (error) {
      throw new Error(`PPTX 部件 ${entry.name} 读取失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return parts
}

function textOfPart(parts: Map<string, Uint8Array>, name: string): string | undefined {
  const data = parts.get(name)
  return data ? decoder.decode(data) : undefined
}

function parseTable(block: string, index: number, scaleX: number, scaleY: number): Record<string, unknown> | null {
  const box = xfrmOf(block)
  if (!box) return null
  const rows: string[][] = []
  for (const rowMatch of block.matchAll(/<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/g)) {
    const cells: string[] = []
    for (const cellMatch of (rowMatch[1] ?? '').matchAll(/<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/g)) {
      const paragraphs = [...(cellMatch[1] ?? '').matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)]
        .map(match => textContent(match[1] ?? '').trim())
      cells.push(paragraphs.join('\n').slice(0, 500))
    }
    if (cells.length) rows.push(cells)
  }
  if (!rows.length) return null
  const columns = Math.max(1, ...rows.map(row => row.length))
  const cNvPr = block.match(/<p:cNvPr\b[^>]*>/)?.[0] ?? ''
  const rawId = attr(cNvPr, 'id')
  const rPr = block.match(/<a:rPr\b[^>]*>/)?.[0] ?? ''
  const color = colorOf(block.match(/<a:rPr\b[^>]*>[\s\S]*?<a:srgbClr\b[^>]*val="([0-9a-fA-F]{6})"/)?.[1] ?? null)
  return {
    id: `el-${rawId || index + 1}-${index + 1}`,
    type: 'table',
    x: Math.round(box.x * scaleX * 100) / 100,
    y: Math.round(box.y * scaleY * 100) / 100,
    w: Math.round(box.w * scaleX * 100) / 100,
    h: Math.round(box.h * scaleY * 100) / 100,
    rotation: Math.round(box.rotation * 100) / 100,
    z: index + 1,
    rows: rows.map(row => Array.from({ length: columns }, (_, columnIndex) => row[columnIndex] ?? '')),
    style: {
      fontSize: Math.max(6, Math.min(96, numberAttr(rPr, 'sz', 1400) / 100)),
      ...(color ? { color } : {}),
      headerRow: /<a:tblPr\b[^>]*firstRow="1"/.test(block) || /<a:tblPr\b[^>]*firstRow="true"/.test(block),
    },
  }
}

function parseShape(block: string, index: number, scaleX: number, scaleY: number): Record<string, unknown> | null {
  const box = xfrmOf(block)
  if (!box) return null
  const x = Math.round(box.x * scaleX * 100) / 100
  const y = Math.round(box.y * scaleY * 100) / 100
  const w = Math.round(box.w * scaleX * 100) / 100
  const h = Math.round(box.h * scaleY * 100) / 100
  const rotation = Math.round(box.rotation * 100) / 100
  const cNvPr = block.match(/<p:cNvPr\b[^>]*>/)?.[0] ?? ''
  const rawId = attr(cNvPr, 'id')
  const id = `el-${rawId || index + 1}-${index + 1}`
  const body = block.match(/<p:txBody\b[^>]*>([\s\S]*?)<\/p:txBody>/)?.[1] ?? ''
  if (body && textContent(body).trim()) {
    const paragraphs = [...body.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)]
      .map(match => textContent(match[1] ?? ''))
    while (paragraphs.length && !paragraphs[paragraphs.length - 1]?.trim()) paragraphs.pop()
    const text = paragraphs.join('\n').slice(0, MAX_TEXT)
    const rPr = body.match(/<a:rPr\b[^>]*>/)?.[0] ?? body.match(/<a:defRPr\b[^>]*>/)?.[0] ?? ''
    const sz = numberAttr(rPr, 'sz', 1800) / 100
    const color = colorOf(body.match(/<a:rPr\b[^>]*>[\s\S]*?<a:srgbClr\b[^>]*val="([0-9a-fA-F]{6})"/)?.[1] ?? null)
    const alignRaw = attr(body.match(/<a:pPr\b[^>]*>/)?.[0] ?? '', 'algn')
    const align = alignRaw === 'ctr' ? 'center' : alignRaw === 'r' ? 'right' : 'left'
    const fontFamily = body.match(/<a:latin\b[^>]*typeface="([^"]*)"/)?.[1]
    const spPr = block.match(/<p:spPr\b[^>]*>([\s\S]*?)<\/p:spPr>/)?.[1] ?? ''
    const fill = colorOf(spPr.match(/<a:solidFill>\s*<a:srgbClr\b[^>]*val="([0-9a-fA-F]{6})"/)?.[1] ?? null)
    return {
      id, type: 'text', x, y, w, h, rotation, z: index + 1, text,
      style: {
        ...(fontFamily ? { fontFamily: decodeXml(fontFamily) } : {}),
        fontSize: Math.max(6, Math.min(200, sz || 18)),
        bold: attr(rPr, 'b') === '1' || attr(rPr, 'b') === 'true',
        italic: attr(rPr, 'i') === '1' || attr(rPr, 'i') === 'true',
        underline: Boolean(attr(rPr, 'u')) && attr(rPr, 'u') !== 'none',
        align,
        color: color ?? '#1A1A1A',
        ...(fill ? { fill } : {}),
      },
    }
  }
  const geometry = block.match(/<a:prstGeom\b[^>]*prst="([^"]*)"/)?.[1] ?? ''
  const shape = /ellipse|oval/i.test(geometry)
    ? 'ellipse'
    : /line|connector/i.test(geometry) || /<p:cxnSp\b/.test(block) ? 'line'
      : /roundRect/i.test(geometry) ? 'roundRect'
        : /triangle/i.test(geometry) ? 'triangle'
          : /diamond/i.test(geometry) ? 'diamond'
            : /hexagon/i.test(geometry) ? 'hexagon'
              : /pentagon/i.test(geometry) ? 'pentagon'
                : /star/i.test(geometry) ? 'star'
                  : /arrow/i.test(geometry) ? 'arrow'
                    : /chevron/i.test(geometry) ? 'chevron'
                      : /cloud/i.test(geometry) ? 'cloud'
                        : /parallelogram/i.test(geometry) ? 'parallelogram'
                          : /trapezoid/i.test(geometry) ? 'trapezoid' : 'rect'
  const spPr = block.match(/<p:spPr\b[^>]*>([\s\S]*?)<\/p:spPr>/)?.[1] ?? ''
  const fillTag = spPr.match(/<a:solidFill>\s*<a:srgbClr\b[^>]*val="([0-9a-fA-F]{6})"/)?.[1] ?? null
  const ln = spPr.match(/<a:ln\b[^>]*>([\s\S]*?)<\/a:ln>/)?.[0] ?? ''
  const stroke = colorOf(ln.match(/<a:srgbClr\b[^>]*val="([0-9a-fA-F]{6})"/)?.[1] ?? null)
  return {
    id, type: 'shape', shape, x, y, w, h, rotation, z: index + 1,
    fill: shape === 'line' ? '#333333' : (colorOf(fillTag) ?? '#DDDDDD'),
    stroke: stroke ?? '#333333',
    strokeWidth: Math.max(0, Math.min(40, numberAttr(ln.match(/<a:ln\b[^>]*>/)?.[0] ?? '', 'w', 12700) / 12700)),
  }
}

function parsePicture(
  block: string,
  index: number,
  scaleX: number,
  scaleY: number,
  parts: Map<string, Uint8Array>,
  slidePath: string,
  rels: Map<string, { target: string; type: string }>,
): Record<string, unknown> | null {
  const box = xfrmOf(block)
  if (!box) return null
  const blip = block.match(/<a:blip\b[^>]*>/)?.[0] ?? ''
  const embed = attr(blip, 'r:embed')
  if (!embed) return null
  const rel = rels.get(embed)
  if (!rel) return null
  const mediaPath = resolveTarget(slidePath, rel.target)
  const data = parts.get(mediaPath)
  if (!data || data.length > MAX_IMAGE_BYTES) return null
  const ext = posix.extname(mediaPath).replace('.', '').toLowerCase()
  const mime = MIME_BY_EXT[ext]
  if (!mime) return null
  const cNvPr = block.match(/<p:cNvPr\b[^>]*>/)?.[0] ?? ''
  const rawId = attr(cNvPr, 'id')
  return {
    id: `el-${rawId || index + 1}-${index + 1}`,
    type: 'image',
    x: Math.round(box.x * scaleX * 100) / 100,
    y: Math.round(box.y * scaleY * 100) / 100,
    w: Math.round(box.w * scaleX * 100) / 100,
    h: Math.round(box.h * scaleY * 100) / 100,
    rotation: Math.round(box.rotation * 100) / 100,
    z: index + 1,
    mime,
    base64: Buffer.from(data).toString('base64'),
  }
}

function notesOf(
  parts: Map<string, Uint8Array>,
  slidePath: string,
  rels: Map<string, { target: string; type: string }>,
): string {
  for (const rel of rels.values()) {
    if (!/\/notesSlide$/.test(rel.type)) continue
    const xml = textOfPart(parts, resolveTarget(slidePath, rel.target)) ?? ''
    const lines = [...xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)]
      .map(match => textContent(match[1] ?? '').trim())
      .filter(Boolean)
    return lines.join('\n').slice(0, 20_000)
  }
  return ''
}

/**
 * 解析真实 .pptx 为画布模型：读取 presentation.xml 中的页顺序与画布尺寸，
 * 逐页提取文本框、形状、图片、背景与备注；不支持的母版占位继承按画布比例收敛。
 */
export function importPptx(bytes: Uint8Array): ImportedPptx {
  const parts = parseZips(bytes)
  const presentation = textOfPart(parts, 'ppt/presentation.xml')
  if (!presentation) throw new Error('不是有效的 PPTX：缺少 ppt/presentation.xml')
  const presRels = parseRels(textOfPart(parts, 'ppt/_rels/presentation.xml.rels'))
  const sldSz = presentation.match(/<p:sldSz\b[^>]*>/)?.[0] ?? ''
  const cx = Math.max(1, numberAttr(sldSz, 'cx', 12_192_000))
  const cy = Math.max(1, numberAttr(sldSz, 'cy', 6_858_000))
  const scaleX = 960 / cx
  const scaleY = 540 / cy

  let slidePaths: string[] = []
  for (const match of presentation.matchAll(/<p:sldId\b[^>]*>/g)) {
    const rid = attr(match[0], 'r:id')
    const rel = rid ? presRels.get(rid) : undefined
    if (rel) slidePaths.push(resolveTarget('ppt/presentation.xml', rel.target))
  }
  if (!slidePaths.length) {
    slidePaths = [...parts.keys()]
      .filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .sort((a, b) => Number(a.match(/slide(\d+)/)?.[1] ?? 0) - Number(b.match(/slide(\d+)/)?.[1] ?? 0))
  }
  slidePaths = slidePaths.filter(path => parts.has(path)).slice(0, MAX_SLIDES)
  if (!slidePaths.length) throw new Error('PPTX 里没有可读取的幻灯片')

  const slides: Array<Record<string, unknown>> = []
  slidePaths.forEach((slidePath, slideIndex) => {
    const xml = textOfPart(parts, slidePath) ?? ''
    const rels = parseRels(textOfPart(parts, relsPathOf(slidePath)))
    const background = colorOf(xml.match(/<p:bg\b[^>]*>[\s\S]*?<a:srgbClr\b[^>]*val="([0-9a-fA-F]{6})"/)?.[1] ?? null) ?? ''
    const transition = /<p:transition\b[^>]*>[\s\S]*?<p:fade\b/.test(xml)
      ? 'fade'
      : /<p:transition\b[^>]*>[\s\S]*?<p:push\b/.test(xml)
        ? 'push'
        : /<p:transition\b[^>]*>[\s\S]*?<p:wipe\b/.test(xml) ? 'wipe' : ''
    const elements: Array<Record<string, unknown>> = []
    let order = 0
    for (const match of xml.matchAll(/<p:(sp|pic|cxnSp|graphicFrame)\b[\s\S]*?<\/p:\1>/g)) {
      if (elements.length >= MAX_ELEMENTS) break
      const kind = match[1]
      const block = match[0]
      const element = kind === 'pic'
        ? parsePicture(block, order, scaleX, scaleY, parts, slidePath, rels)
        : kind === 'graphicFrame'
          ? parseTable(block, order, scaleX, scaleY)
          : parseShape(block, order, scaleX, scaleY)
      if (!element) continue
      order += 1
      elements.push(element)
    }
    slides.push({
      id: `slide-${slideIndex + 1}`,
      kind: slideIndex === 0 ? 'cover' : 'content',
      background,
      ...(transition ? { transition } : {}),
      speakerNotes: notesOf(parts, slidePath, rels),
      elements,
    })
  })

  const core = textOfPart(parts, 'docProps/core.xml') ?? ''
  const title = decodeXml(core.match(/<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/)?.[1] ?? '').trim()
  return { title: title.slice(0, 200), slides }
}

/** 从 PPTX 里提取出的主题（配色与字体），用来生成自定义风格。 */
export interface ExtractedPptxTheme {
  title: string
  colors: { primary: string; secondary: string; background: string; text: string; accent: string }
  fonts: { heading: string; body: string }
  /** 找到的主题色数（缺项用默认补全，用来提示质量）。 */
  found: number
}

/** 主题色表里取某个 scheme 槽位的颜色：srgbClr 或 sysClr 的 lastClr。 */
function schemeColor(themeXml: string, names: string[]): string | undefined {
  for (const name of names) {
    const block = new RegExp(`<a:${name}\\b[^>]*>([\\s\\S]*?)<\\/a:${name}>`).exec(themeXml)?.[1]
    if (!block) continue
    const srgb = /<a:srgbClr\b[^>]*val="([0-9a-fA-F]{6})"/.exec(block)?.[1]
    if (srgb) return `#${srgb.toUpperCase()}`
    const sys = /<a:sysClr\b[^>]*(?:lastClr="([0-9a-fA-F]{6})"|val="([0-9a-fA-F]{6})")/.exec(block)
    const hex = sys?.[1] ?? sys?.[2]
    if (hex) return `#${hex.toUpperCase()}`
  }
  return undefined
}

/** 主题字体：majorFont / minorFont 的 latin typeface，找不到时退到 ea 字体。 */
function schemeFont(fontXml: string, name: 'majorFont' | 'minorFont'): string | undefined {
  const block = new RegExp(`<a:${name}>([\\s\\S]*?)<\\/a:${name}>`).exec(fontXml)?.[1]
  if (!block) return undefined
  const latin = /<a:latin\b[^>]*typeface="([^"]*)"/.exec(block)?.[1]?.trim()
  if (latin) return latin
  const ea = /<a:ea\b[^>]*typeface="([^"]*)"/.exec(block)?.[1]?.trim()
  return ea || undefined
}

/**
 * 从 PPTX 提取主题（配色 + 字体）并给出推荐的风格配色。
 * 只读主题与首张幻灯片背景，不改动任何文档。
 */
export function extractPptxTheme(bytes: Uint8Array): ExtractedPptxTheme {
  const parts = parseZips(bytes)
  const themeXml = textOfPart(parts, 'ppt/theme/theme1.xml') ?? [...parts.keys()]
    .filter(name => /^ppt\/theme\/theme\d+\.xml$/.test(name))
    .map(name => textOfPart(parts, name) ?? '')[0] ?? ''
  const fontScheme = /<a:fontScheme\b[^>]*>([\s\S]*?)<\/a:fontScheme>/.exec(themeXml)?.[1] ?? ''
  const background = schemeColor(themeXml, ['bg1', 'lt1'])
  const text = schemeColor(themeXml, ['tx1', 'dk1'])
  const primary = schemeColor(themeXml, ['accent1', 'dk1'])
  const secondary = schemeColor(themeXml, ['accent2', 'tx2', 'dk2'])
  const accent = schemeColor(themeXml, ['accent3', 'accent1'])
  const heading = schemeFont(fontScheme, 'majorFont')
  const body = schemeFont(fontScheme, 'minorFont')
  const found = [background, text, primary, secondary, accent, heading, body].filter(Boolean).length
  // 首张幻灯片各自带背景色时，以它为风格背景更贴近观感。
  let slideBackground: string | undefined
  const presentation = textOfPart(parts, 'ppt/presentation.xml') ?? ''
  const presRels = parseRels(textOfPart(parts, 'ppt/_rels/presentation.xml.rels'))
  const firstSlideRel = presentation.match(/<p:sldId\b[^>]*r:id="([^"]+)"/)
  const firstSlidePath = firstSlideRel ? resolveTarget('ppt/presentation.xml', presRels.get(firstSlideRel[1] ?? '')?.target ?? '') : ''
  if (firstSlidePath && parts.has(firstSlidePath)) {
    const xml = textOfPart(parts, firstSlidePath) ?? ''
    slideBackground = colorOf(xml.match(/<p:bg\b[^>]*>[\s\S]*?<a:srgbClr\b[^>]*val="([0-9a-fA-F]{6})"/)?.[1] ?? null)
  }
  const core = textOfPart(parts, 'docProps/core.xml') ?? ''
  const title = decodeXml(core.match(/<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/)?.[1] ?? '').trim()
  const base = PPT_STYLES[0] as { colors: ExtractedPptxTheme['colors']; fonts: ExtractedPptxTheme['fonts'] }
  return {
    title: title.slice(0, 200),
    colors: {
      primary: primary ?? base.colors.primary,
      secondary: secondary ?? base.colors.secondary,
      background: slideBackground ?? background ?? base.colors.background,
      text: text ?? base.colors.text,
      accent: accent ?? base.colors.accent,
    },
    fonts: {
      heading: heading || base.fonts.heading,
      body: body || base.fonts.body,
    },
    found,
  }
}
