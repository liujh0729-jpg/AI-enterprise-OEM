/**
 * 无依赖的 PPTX 导出：ZIP（store）+ PresentationML。
 *
 * 输入是画布元素模型（文本框 / 矩形 / 椭圆 / 直线 / 图片，坐标是 960×540 画布上的像素），
 * 每个元素转成一个绝对定位的形状，逐页可选背景色与演讲者备注；文字保持原生可编辑。
 * 生成的包结构：presentation、master / layouts / theme、逐页 slide、
 * 需要备注时的 notesMaster 与 notesSlide、图片走 ppt/media。
 */
import { escapeXml } from '../shared/xml.ts'
import type { PptStyle } from './ppt-styles.ts'
import { zipStore } from './docx.ts'

const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

/** 16:9 画布，单位 EMU（1 英寸 = 914400）。 */
export const SLIDE_W = 12192000
export const SLIDE_H = 6858000
/** 元素坐标是 960×540 画布像素：1px = 9525 EMU。 */
const EMU_PER_PX = 9525

export type SlideKind = 'cover' | 'section' | 'content' | 'blank'

export type TextAlign = 'left' | 'center' | 'right'

/** 文本样式：归一化后除字体族与底色外都有确定值。 */
export interface TextStyle {
  fontFamily?: string
  /** 字号，单位 pt。 */
  fontSize: number
  bold: boolean
  italic: boolean
  underline: boolean
  align: TextAlign
  color: string
  /** 文本框底色；省略时不填充。 */
  fill?: string
}

export interface TextElement {
  id: string
  type: 'text'
  x: number
  y: number
  w: number
  h: number
  rotation: number
  z: number
  text: string
  style: TextStyle
}

export interface ShapeElement {
  id: string
  type: 'shape'
  shape: 'rect' | 'ellipse' | 'line'
  x: number
  y: number
  w: number
  h: number
  rotation: number
  z: number
  fill: string
  stroke: string
  strokeWidth: number
}

export interface ImageElement {
  id: string
  type: 'image'
  x: number
  y: number
  w: number
  h: number
  rotation: number
  z: number
  mime: string
  /** 不含 data: 前缀的 base64 图片数据。 */
  base64: string
}

export type PptSlideElement = TextElement | ShapeElement | ImageElement

/** 导出用的一页：元素已按画布坐标定位，背景与备注可选。 */
export interface PptExportSlide {
  kind: SlideKind
  /** 页面背景色（#RRGGBB）；省略时用演示风格背景。 */
  background?: string
  speakerNotes?: string
  elements: PptSlideElement[]
}

/** 版式顺序即 slideLayoutId 的索引 + 1（1 标题、2 章节、3 内容、4 空白）。 */
const LAYOUTS: Array<{ name: string; type: string }> = [
  { name: 'Title Slide', type: 'title' },
  { name: 'Section Header', type: 'secHead' },
  { name: 'Title and Content', type: 'obj' },
  { name: 'Blank', type: 'blank' },
]

function layoutIndex(kind: SlideKind): number {
  return kind === 'cover' ? 1 : kind === 'section' ? 2 : kind === 'blank' ? 4 : 3
}

/** 去掉模型偶尔带回的 Markdown 标记，保留文字本身。 */
export function plainText(value: string): string {
  return value
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/, '')
    .trim()
}

function colorHex(value: string | undefined, fallback = '1A1A1A'): string {
  const clean = (value ?? '').replace('#', '').toUpperCase()
  return /^[0-9A-F]{6}$/.test(clean) ? clean : fallback
}

function emu(px: number): number {
  return Math.round(px * EMU_PER_PX)
}

function rotationAttr(rotation: number): string {
  const degrees = Math.round(Math.max(-360, Math.min(360, rotation)))
  return degrees ? ` rot="${degrees * 60000}"` : ''
}

function xfrm(element: { x: number; y: number; w: number; h: number; rotation: number }): string {
  return `<a:xfrm${rotationAttr(element.rotation)}><a:off x="${emu(element.x)}" y="${emu(element.y)}"/>`
    + `<a:ext cx="${Math.max(0, emu(element.w))}" cy="${Math.max(0, emu(element.h))}"/></a:xfrm>`
}

function alignAttr(align: TextAlign | undefined): string {
  return align === 'center' ? ' algn="ctr"' : align === 'right' ? ' algn="r"' : ''
}

function runProperties(style: TextStyle, fallbackFont: string, fallbackSize: number, fallbackColor: string): string {
  const size = Math.round((style.fontSize || fallbackSize) * 100)
  const font = style.fontFamily || fallbackFont
  const flags = [
    style.bold ? ' b="1"' : '',
    style.italic ? ' i="1"' : '',
    style.underline ? ' u="sng"' : '',
  ].join('')
  return `<a:rPr lang="zh-CN" altLang="en-US" sz="${size}" dirty="0"${flags}>`
    + `<a:solidFill><a:srgbClr val="${colorHex(style.color, fallbackColor)}"/></a:solidFill>`
    + `<a:latin typeface="${escapeXml(font)}"/><a:ea typeface="${escapeXml(font)}"/>`
    + '</a:rPr>'
}

/** 文本按换行拆成段落；空文本输出一个空段落，保证 txBody 至少一段。 */
function textParagraphs(text: string, style: TextStyle, fallbackFont: string, fallbackSize: number, fallbackColor: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const rPr = runProperties(style, fallbackFont, fallbackSize, fallbackColor)
  const pPr = `<a:pPr${alignAttr(style.align)}><a:buNone/></a:pPr>`
  return lines.map(line => `<a:p>${pPr}<a:r>${rPr}<a:t>${escapeXml(line)}</a:t></a:r></a:p>`).join('')
}

function textShapeXml(element: TextElement, shapeId: number, fallbackFont: string): string {
  const fill = element.style.fill
    ? `<a:solidFill><a:srgbClr val="${colorHex(element.style.fill, 'FFFFFF')}"/></a:solidFill>`
    : '<a:noFill/>'
  return `<p:sp><p:nvSpPr><p:cNvPr id="${shapeId}" name="${escapeXml(`Text ${shapeId}`)}"/>`
    + '<p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'
    + `<p:spPr>${xfrm(element)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}</p:spPr>`
    + '<p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="t"><a:normAutofit/></a:bodyPr>'
    + `<a:lstStyle/>${textParagraphs(element.text, element.style, fallbackFont, 18, '1A1A1A')}</p:txBody></p:sp>`
}

function shapePrXml(element: ShapeElement): string {
  const geometry = element.shape === 'ellipse' ? 'ellipse' : 'rect'
  const width = Math.max(0, Math.round(element.strokeWidth * EMU_PER_PX))
  const line = element.stroke && width > 0
    ? `<a:ln w="${width}"><a:solidFill><a:srgbClr val="${colorHex(element.stroke, '333333')}"/></a:solidFill></a:ln>`
    : ''
  const fill = element.shape === 'line' || !element.fill
    ? '<a:noFill/>'
    : `<a:solidFill><a:srgbClr val="${colorHex(element.fill, 'DDDDDD')}"/></a:solidFill>`
  return `<p:spPr>${xfrm(element)}<a:prstGeom prst="${geometry}"><a:avLst/></a:prstGeom>${fill}${line}</p:spPr>`
}

function shapeXml(element: ShapeElement, shapeId: number): string {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${shapeId}" name="${escapeXml(`Shape ${shapeId}`)}"/>`
    + '<p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
    + `${shapePrXml(element)}<p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody></p:sp>`
}

function imageXml(element: ImageElement, shapeId: number, relId: string): string {
  return `<p:pic><p:nvPicPr><p:cNvPr id="${shapeId}" name="${escapeXml(`Image ${shapeId}`)}"/>`
    + '<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>'
    + `<p:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>`
    + `<p:spPr>${xfrm(element)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`
}

function backgroundXml(color: string | undefined, fallback: string): string {
  const value = color ? colorHex(color, fallback) : colorHex(fallback)
  return `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${value}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`
}

/** 元素按 z 升序绘制；z 相同时保持数组顺序（稳定排序）。 */
function orderedElements(elements: PptSlideElement[]): PptSlideElement[] {
  return elements
    .map((element, index) => ({ element, index }))
    .sort((a, b) => a.element.z - b.element.z || a.index - b.index)
    .map(item => item.element)
}

/** 可嵌入的图片类型：扩展名与 content type 一一对应；其它类型不写进包，避免伪造。 */
const IMAGE_TYPES: Record<string, { ext: string; contentType: string }> = {
  'image/png': { ext: 'png', contentType: 'image/png' },
  'image/jpeg': { ext: 'jpeg', contentType: 'image/jpeg' },
  'image/gif': { ext: 'gif', contentType: 'image/gif' },
  'image/webp': { ext: 'webp', contentType: 'image/webp' },
  'image/svg+xml': { ext: 'svg', contentType: 'image/svg+xml' },
}

interface MediaPlan {
  /** 元素 id → media 目录里的文件名。 */
  names: Map<string, string>
  /** 实际写出的扩展名集合（决定 [Content_Types].xml 的 Default 项）。 */
  extensions: Set<string>
}

/** 为可嵌入的图片分配 media 文件名；同一 id 只分配一次。 */
function planMedia(slides: PptExportSlide[]): MediaPlan {
  const names = new Map<string, string>()
  const extensions = new Set<string>()
  for (const slide of slides) {
    for (const element of slide.elements) {
      if (element.type !== 'image' || names.has(element.id)) continue
      const type = IMAGE_TYPES[element.mime]
      if (!type) continue
      const base = element.id.replace(/[^A-Za-z0-9-]/g, '').slice(0, 40) || 'x'
      const taken = new Set(names.values())
      let name = `image-${base}.${type.ext}`
      for (let suffix = 2; taken.has(name); suffix += 1) name = `image-${base}-${suffix}.${type.ext}`
      names.set(element.id, name)
      extensions.add(type.ext)
    }
  }
  return { names, extensions }
}

interface SlidePart {
  xml: string
  rels: string
}

/**
 * 单页 XML：背景 + 按 z 排序的元素。
 * @param slideNumber 1 起的页序号，备注页关系据此指向同序号的 notesSlide。
 * @param media 图片文件名表；未列出的图片元素不输出。
 */
function slidePart(
  slide: PptExportSlide,
  slideNumber: number,
  style: PptStyle,
  media: MediaPlan,
): SlidePart {
  const imageRelIds = new Map<string, string>()
  let nextRel = 2
  for (const element of slide.elements) {
    if (element.type !== 'image' || !media.names.has(element.id) || imageRelIds.has(element.id)) continue
    imageRelIds.set(element.id, `rId${nextRel}`)
    nextRel += 1
  }
  const hasNotes = Boolean(slide.speakerNotes?.trim())
  const notesRelId = hasNotes ? `rId${nextRel}` : undefined
  const shapes: string[] = []
  let shapeId = 2
  for (const element of orderedElements(slide.elements)) {
    shapeId += 1
    if (element.type === 'text') shapes.push(textShapeXml(element, shapeId, style.fonts.body))
    else if (element.type === 'shape') shapes.push(shapeXml(element, shapeId))
    else {
      const relId = imageRelIds.get(element.id)
      if (relId) shapes.push(imageXml(element, shapeId, relId))
    }
  }
  const notes = notesRelId ? `<p:notes r:id="${notesRelId}"/>` : ''
  return {
    xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld>${backgroundXml(slide.background, style.colors.background)}<p:spTree>
<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
${shapes.join('\n')}
</p:spTree></p:cSld>
${notes}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
    rels: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout${layoutIndex(slide.kind)}.xml"/>
${[...imageRelIds.entries()].map(([elementId, relId]) => `<Relationship Id="${relId}" Type="${REL}/image" Target="../media/${media.names.get(elementId) ?? ''}"/>`).join('\n')}
${notesRelId ? `<Relationship Id="${notesRelId}" Type="${REL}/notesSlide" Target="../notesSlides/notesSlide${slideNumber}.xml"/>` : ''}
</Relationships>`,
  }
}

function emptyTreeXml(): string {
  return '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
    + '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree>'
}

function masterXml(style: PptStyle): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
<p:cSld>${backgroundXml(undefined, style.colors.background)}${emptyTreeXml()}</p:cSld>
<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
<p:sldLayoutIdLst>${LAYOUTS.map((_layout, index) => `<p:sldLayoutId id="${2147483649 + index}" r:id="rId${index + 2}"/>`).join('')}</p:sldLayoutIdLst>
<p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles>
</p:sldMaster>`
}

function layoutXml(name: string, type: string, style: PptStyle): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" type="${type}" preserve="1">
<p:cSld name="${escapeXml(name)}">${backgroundXml(undefined, style.colors.background)}${emptyTreeXml()}</p:cSld>
<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`
}

function themeXml(style: PptStyle): string {
  const c = style.colors
  const clr = (name: string, value: string): string => `<a:${name}><a:srgbClr val="${colorHex(value)}"/></a:${name}>`
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="${NS_A}" name="AWBot ${escapeXml(style.name)}">
<a:themeElements>
<a:clrScheme name="${escapeXml(style.name)}">
${clr('dk1', c.text)}${clr('lt1', c.background)}${clr('dk2', c.secondary)}${clr('lt2', c.background)}
${clr('accent1', c.primary)}${clr('accent2', c.accent)}${clr('accent3', c.secondary)}${clr('accent4', c.accent)}${clr('accent5', c.primary)}${clr('accent6', c.secondary)}
${clr('hlink', c.primary)}${clr('folHlink', c.secondary)}
</a:clrScheme>
<a:fontScheme name="AWBot"><a:majorFont><a:latin typeface="${escapeXml(style.fonts.heading)}"/><a:ea typeface="${escapeXml(style.fonts.heading)}"/><a:cs typeface=""/></a:majorFont>
<a:minorFont><a:latin typeface="${escapeXml(style.fonts.body)}"/><a:ea typeface="${escapeXml(style.fonts.body)}"/><a:cs typeface=""/></a:minorFont></a:fontScheme>
<a:fmtScheme name="AWBot">
<a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
<a:lnStyleLst><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
</a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`
}

const CLR_MAP = 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"'

function notesMasterXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notesMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
<p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>
<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1" sz="quarter" hasCustomPrompt="1"/></p:nvPr></p:nvSpPr>
<p:spPr><a:xfrm><a:off x="685800" y="1143000"/><a:ext cx="5486400" cy="4572000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>备注文本</a:t></a:r></a:p></p:txBody></p:sp>
</p:spTree></p:cSld>
<p:clrMap ${CLR_MAP}/>
<p:notesStyle><a:lvl1pPr marL="0" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:defRPr sz="1200" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:notesStyle>
</p:notesMaster>`
}

function notesSlideXml(notes: string): string {
  const paragraphs = notes.replace(/\r\n/g, '\n').split('\n')
    .map(line => `<a:p><a:r><a:rPr lang="zh-CN" dirty="0"/><a:t>${escapeXml(line)}</a:t></a:r></a:p>`)
    .join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
<p:cSld><p:spTree>
<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs}<a:p/></p:txBody></p:sp>
</p:spTree></p:cSld>
<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`
}

function notesSlideRelsXml(slideNumber: number): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/notesMaster" Target="../notesMasters/notesMaster1.xml"/>
<Relationship Id="rId2" Type="${REL}/slide" Target="../slides/slide${slideNumber}.xml"/>
</Relationships>`
}

/**
 * 组装完整 PPTX 字节。
 * @param slides 逐页元素模型；空列表时补一页空白。
 * @param style 演示风格：背景、字体与主题配色。
 */
export function buildPptx(slides: PptExportSlide[], style: PptStyle): Uint8Array {
  const encoder = new TextEncoder()
  const list = slides.length ? slides : [{ kind: 'blank' as const, elements: [] }]
  const count = list.length
  const hasNotes = list.some(slide => Boolean(slide.speakerNotes?.trim()))
  const media = planMedia(list)
  const slideParts = list.map((slide, index) => slidePart(slide, index + 1, style, media))

  const presentation = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" saveSubsetFonts="1">
<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
${hasNotes ? '<p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst>' : ''}
<p:sldIdLst>${list.map((_slide, index) => `<p:sldId id="${256 + index}" r:id="rId${(hasNotes ? 3 : 2) + index}"/>`).join('')}</p:sldIdLst>
<p:sldSz cx="${SLIDE_W}" cy="${SLIDE_H}" type="screen16x9"/>
<p:notesSz cx="6858000" cy="9144000"/>
<p:defaultTextStyle/></p:presentation>`

  const firstSlideRel = hasNotes ? 3 : 2
  const presentationRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/slideMaster" Target="slideMasters/slideMaster1.xml"/>
${hasNotes ? `<Relationship Id="rId2" Type="${REL}/notesMaster" Target="notesMasters/notesMaster1.xml"/>` : ''}
${list.map((_slide, index) => `<Relationship Id="rId${firstSlideRel + index}" Type="${REL}/slide" Target="slides/slide${index + 1}.xml"/>`).join('\n')}
<Relationship Id="rId${firstSlideRel + count}" Type="${REL}/theme" Target="theme/theme1.xml"/>
<Relationship Id="rId${firstSlideRel + count + 1}" Type="${REL}/presProps" Target="presProps.xml"/>
<Relationship Id="rId${firstSlideRel + count + 2}" Type="${REL}/viewProps" Target="viewProps.xml"/>
<Relationship Id="rId${firstSlideRel + count + 3}" Type="${REL}/tableStyles" Target="tableStyles.xml"/>
</Relationships>`

  const masterRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/theme" Target="../theme/theme1.xml"/>
${LAYOUTS.map((_layout, index) => `<Relationship Id="rId${index + 2}" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout${index + 1}.xml"/>`).join('\n')}
</Relationships>`

  const layoutRel = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`

  const notesMasterRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/theme" Target="../theme/theme1.xml"/>
</Relationships>`

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
${[...media.extensions].sort().map(ext => `<Default Extension="${ext}" ContentType="${Object.values(IMAGE_TYPES).find(item => item.ext === ext)?.contentType ?? 'application/octet-stream'}"/>`).join('\n')}
<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
${LAYOUTS.map((_layout, index) => `<Override PartName="/ppt/slideLayouts/slideLayout${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>`).join('\n')}
${list.map((_slide, index) => `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('\n')}
${hasNotes ? '<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"/>' : ''}
${hasNotes ? list.map((slide, index) => (slide.speakerNotes?.trim() ? `<Override PartName="/ppt/notesSlides/notesSlide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>` : '')).filter(Boolean).join('\n') : ''}
<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
<Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>
<Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>
<Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>
</Types>`

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`

  const presProps = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentationPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"/>`
  const viewProps = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:viewPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:slideViewPr><p:cSldViewPr snapToGrid="0" snapToObjects="1"><p:cViewPr varScale="1"><p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale><p:origin x="0" y="0"/></p:cViewPr><p:guideLst/></p:cSldViewPr></p:slideViewPr><p:notesTextViewPr><p:cViewPr><p:scale><a:sx n="1" d="1"/><a:sy n="1" d="1"/></p:scale><p:origin x="0" y="0"/></p:cViewPr></p:notesTextViewPr><p:gridSpacing cx="72008" cy="72008"/></p:viewPr>`
  const tableStyles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:tblStyleLst xmlns:a="${NS_A}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`

  const entries: Array<{ name: string; data: Uint8Array }> = [
    { name: '[Content_Types].xml', data: encoder.encode(contentTypes) },
    { name: '_rels/.rels', data: encoder.encode(rootRels) },
    { name: 'ppt/presentation.xml', data: encoder.encode(presentation) },
    { name: 'ppt/_rels/presentation.xml.rels', data: encoder.encode(presentationRels) },
    { name: 'ppt/slideMasters/slideMaster1.xml', data: encoder.encode(masterXml(style)) },
    { name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', data: encoder.encode(masterRels) },
    ...LAYOUTS.map((layout, index) => ({ name: `ppt/slideLayouts/slideLayout${index + 1}.xml`, data: encoder.encode(layoutXml(layout.name, layout.type, style)) })),
    ...LAYOUTS.map((_layout, index) => ({ name: `ppt/slideLayouts/_rels/slideLayout${index + 1}.xml.rels`, data: encoder.encode(layoutRel) })),
    { name: 'ppt/theme/theme1.xml', data: encoder.encode(themeXml(style)) },
    { name: 'ppt/presProps.xml', data: encoder.encode(presProps) },
    { name: 'ppt/viewProps.xml', data: encoder.encode(viewProps) },
    { name: 'ppt/tableStyles.xml', data: encoder.encode(tableStyles) },
    ...slideParts.map((part, index) => ({ name: `ppt/slides/slide${index + 1}.xml`, data: encoder.encode(part.xml) })),
    ...slideParts.map((part, index) => ({ name: `ppt/slides/_rels/slide${index + 1}.xml.rels`, data: encoder.encode(part.rels) })),
  ]

  if (hasNotes) {
    entries.push(
      { name: 'ppt/notesMasters/notesMaster1.xml', data: encoder.encode(notesMasterXml()) },
      { name: 'ppt/notesMasters/_rels/notesMaster1.xml.rels', data: encoder.encode(notesMasterRels) },
    )
    list.forEach((slide, index) => {
      if (!slide.speakerNotes?.trim()) return
      entries.push(
        { name: `ppt/notesSlides/notesSlide${index + 1}.xml`, data: encoder.encode(notesSlideXml(slide.speakerNotes)) },
        { name: `ppt/notesSlides/_rels/notesSlide${index + 1}.xml.rels`, data: encoder.encode(notesSlideRelsXml(index + 1)) },
      )
    })
  }

  // 图片：只写可嵌入的类型；文件名由 planMedia 分配，跨页按元素 id 去重。
  const written = new Set<string>()
  for (const slide of list) {
    for (const element of slide.elements) {
      if (element.type !== 'image' || written.has(element.id)) continue
      const name = media.names.get(element.id)
      if (!name) continue
      written.add(element.id)
      entries.push({ name: `ppt/media/${name}`, data: new Uint8Array(Buffer.from(element.base64, 'base64')) })
    }
  }
  return zipStore(entries)
}
