/**
 * 无依赖的最小 PPTX 生成：ZIP + PresentationML，四套版式（标题 / 章节 / 内容 / 两栏），
 * 文字为原生可编辑文本框；背景色与配色取自演示风格。
 * 生成的包结构：presentation、三份母版级部件（master/layouts/theme）、逐页 slide。
 */
import type { PptStyle } from './ppt-styles.ts'
import { zipStore } from './docx.ts'

const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

/** 16:9 画布，单位 EMU（1 英寸 = 914400）。 */
export const SLIDE_W = 12192000
export const SLIDE_H = 6858000

export type SlideKind = 'cover' | 'section' | 'content' | 'two-column'

export interface SlideContent {
  kind?: SlideKind
  title: string
  subtitle?: string
  bullets?: string[]
  left?: { heading?: string; bullets?: string[] }
  right?: { heading?: string; bullets?: string[] }
}

/** 版式顺序即 slideLayoutId 的索引 + 1（1 标题、2 章节、3 内容、4 两栏）。 */
const LAYOUTS: Array<{ name: string; type: string }> = [
  { name: 'Title Slide', type: 'title' },
  { name: 'Section Header', type: 'secHead' },
  { name: 'Title and Content', type: 'obj' },
  { name: 'Two Content', type: 'twoObj' },
]

export function kindOf(slide: SlideContent): SlideKind {
  if (slide.kind === 'cover' || slide.kind === 'section' || slide.kind === 'two-column' || slide.kind === 'content') return slide.kind
  if (slide.left || slide.right) return 'two-column'
  return slide.bullets?.length ? 'content' : 'cover'
}

function layoutIndex(kind: SlideKind): number {
  return kind === 'cover' ? 1 : kind === 'section' ? 2 : kind === 'two-column' ? 4 : 3
}

function escapeXml(value: string): string {
  return value.replace(/[<>&"']/g, char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[char] ?? char)
}

/** 去掉模型偶尔带回的 Markdown 标记，保留文字本身。 */
export function plainText(value: string): string {
  return value
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/, '')
    .trim()
}

function colorHex(value: string): string {
  const clean = value.replace('#', '').toUpperCase()
  return /^[0-9A-F]{6}$/.test(clean) ? clean : '1A1A1A'
}

interface ParagraphSpec {
  text: string
  size: number
  bold?: boolean
  color: string
  bullet?: boolean
  level?: number
}

function paragraphXml(spec: ParagraphSpec, font: string): string {
  const bullet = spec.bullet
    ? '<a:buChar char="•"/><a:buFont typeface="Arial"/>'
    : '<a:buNone/>'
  const indent = spec.level ? ` marL="${457200 * spec.level}" indent="-228600"` : ''
  return `<a:p><a:pPr${indent}>${bullet}<a:spcBef><a:spcPts val="600"/></a:spcBef></a:pPr>`
    + `<a:r><a:rPr lang="zh-CN" altLang="en-US" sz="${spec.size}" dirty="0"${spec.bold ? ' b="1"' : ''}>`
    + `<a:solidFill><a:srgbClr val="${colorHex(spec.color)}"/></a:solidFill>`
    + `<a:latin typeface="${escapeXml(font)}"/><a:ea typeface="${escapeXml(font)}"/>`
    + `</a:rPr><a:t>${escapeXml(spec.text)}</a:t></a:r></a:p>`
}

function textBoxXml(input: {
  id: number
  name: string
  x: number
  y: number
  w: number
  h: number
  anchor?: 't' | 'ctr' | 'b'
  align?: 'l' | 'ctr' | 'r'
  paragraphs: ParagraphSpec[]
  font: string
}): string {
  const paragraphs = input.paragraphs.length ? input.paragraphs : [{ text: '', size: 1400, color: '000000' }]
  return `<p:sp><p:nvSpPr><p:cNvPr id="${input.id}" name="${escapeXml(input.name)}"/>`
    + '<p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'
    + `<p:spPr><a:xfrm><a:off x="${input.x}" y="${input.y}"/><a:ext cx="${input.w}" cy="${input.h}"/></a:xfrm>`
    + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>'
    + `<p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="${input.anchor ?? 't'}"><a:normAutofit/></a:bodyPr>`
    + `<a:lstStyle/>${paragraphs.map(paragraph => paragraphXml(paragraph, input.font)).join('')}</p:txBody></p:sp>`
}

/** 单页 XML：背景填充 + 若干文本框；版式只决定排布，不依赖 layout 占位符。 */
export function slideXml(slide: SlideContent, style: PptStyle): string {
  const kind = kindOf(slide)
  const heading = style.fonts.heading
  const body = style.fonts.body
  const shapes: string[] = []
  const margin = 720000
  const width = SLIDE_W - margin * 2
  const title = plainText(slide.title || '')
  if (kind === 'cover' || kind === 'section') {
    const center = kind === 'cover'
    shapes.push(textBoxXml({
      id: 2, name: 'Title', x: margin, y: center ? 2286000 : 2011680, w: width, h: 1600200,
      anchor: 'b', paragraphs: [{ text: title, size: kind === 'cover' ? 4400 : 3600, bold: true, color: style.colors.text }], font: heading,
    }))
    const subtitle = plainText(slide.subtitle ?? (slide.bullets ?? []).join(' · '))
    if (subtitle) {
      shapes.push(textBoxXml({
        id: 3, name: 'Subtitle', x: margin, y: center ? 3962400 : 3688080, w: width, h: 1200000,
        paragraphs: [{ text: subtitle, size: 1800, color: style.colors.secondary }], font: body,
      }))
    }
    shapes.push('<p:sp><p:nvSpPr><p:cNvPr id="4" name="Accent"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
      + `<p:spPr><a:xfrm><a:off x="${margin}" y="${center ? 2103120 : 1836000}"/><a:ext cx="1097280" cy="45720"/></a:xfrm>`
      + `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${colorHex(style.colors.accent)}"/></a:solidFill></p:spPr></p:sp>`)
  } else {
    shapes.push(textBoxXml({
      id: 2, name: 'Title', x: margin, y: 457200, w: width, h: 1097280,
      anchor: 'b', paragraphs: [{ text: title, size: 3000, bold: true, color: style.colors.text }], font: heading,
    }))
    shapes.push('<p:sp><p:nvSpPr><p:cNvPr id="3" name="Rule"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
      + `<p:spPr><a:xfrm><a:off x="${margin}" y="1548384"/><a:ext cx="${width}" cy="22860"/></a:xfrm>`
      + `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${colorHex(style.colors.accent)}"/></a:solidFill></p:spPr></p:sp>`)
    const top = 1737360
    const height = SLIDE_H - top - 640080
    const bullets = (slide.bullets ?? []).map(plainText).filter(Boolean)
    if (kind === 'two-column') {
      const columnWidth = (width - 360000) / 2
      const columns = [slide.left, slide.right]
      columns.forEach((column, index) => {
        const x = margin + index * (columnWidth + 360000)
        const paragraphs: ParagraphSpec[] = []
        if (column?.heading) paragraphs.push({ text: plainText(column.heading), size: 2000, bold: true, color: style.colors.primary })
        for (const item of column?.bullets ?? []) {
          paragraphs.push({ text: plainText(item), size: 1600, color: style.colors.text, bullet: true })
        }
        shapes.push(textBoxXml({ id: 4 + index, name: `Column ${index + 1}`, x, y: top, w: columnWidth, h: height, paragraphs, font: body }))
      })
    } else {
      shapes.push(textBoxXml({
        id: 4, name: 'Body', x: margin, y: top, w: width, h: height,
        paragraphs: bullets.map(item => ({ text: item, size: 1800, color: style.colors.text, bullet: true })), font: body,
      }))
    }
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:spTree>
<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
${shapes.join('\n')}
</p:spTree></p:cSld>
<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`
}

function slideBackgroundXml(style: PptStyle): string {
  return `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${colorHex(style.colors.background)}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`
}

function emptyTreeXml(): string {
  return '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
    + '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree>'
}

function masterXml(style: PptStyle): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
<p:cSld>${slideBackgroundXml(style)}${emptyTreeXml()}</p:cSld>
<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
<p:sldLayoutIdLst>${LAYOUTS.map((_layout, index) => `<p:sldLayoutId id="${2147483649 + index}" r:id="rId${index + 2}"/>`).join('')}</p:sldLayoutIdLst>
<p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles>
</p:sldMaster>`
}

function layoutXml(name: string, type: string, style: PptStyle): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" type="${type}" preserve="1">
<p:cSld name="${escapeXml(name)}">${slideBackgroundXml(style)}${emptyTreeXml()}</p:cSld>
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

/** 组装完整 PPTX 字节；slides 至少一页，空列表时补一页封面。 */
export function buildPptx(slides: SlideContent[], style: PptStyle): Uint8Array {
  const encoder = new TextEncoder()
  const list = slides.length ? slides : [{ kind: 'cover' as const, title: '演示文稿' }]
  const count = list.length

  const presentation = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" saveSubsetFonts="1">
<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
<p:sldIdLst>${list.map((_slide, index) => `<p:sldId id="${256 + index}" r:id="rId${2 + index}"/>`).join('')}</p:sldIdLst>
<p:sldSz cx="${SLIDE_W}" cy="${SLIDE_H}" type="screen16x9"/>
<p:notesSz cx="6858000" cy="9144000"/>
<p:defaultTextStyle/></p:presentation>`

  const presentationRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/slideMaster" Target="slideMasters/slideMaster1.xml"/>
${list.map((_slide, index) => `<Relationship Id="rId${2 + index}" Type="${REL}/slide" Target="slides/slide${index + 1}.xml"/>`).join('\n')}
<Relationship Id="rId${2 + count}" Type="${REL}/theme" Target="theme/theme1.xml"/>
<Relationship Id="rId${3 + count}" Type="${REL}/presProps" Target="presProps.xml"/>
<Relationship Id="rId${4 + count}" Type="${REL}/viewProps" Target="viewProps.xml"/>
<Relationship Id="rId${5 + count}" Type="${REL}/tableStyles" Target="tableStyles.xml"/>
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

  const slideEntries = list.map((slide) => {
    const layout = layoutIndex(kindOf(slide))
    return {
      xml: slideXml(slide, style),
      rels: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout${layout}.xml"/>
</Relationships>`,
    }
  })

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
${LAYOUTS.map((_layout, index) => `<Override PartName="/ppt/slideLayouts/slideLayout${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>`).join('\n')}
${list.map((_slide, index) => `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('\n')}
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
    ...slideEntries.map((entry, index) => ({ name: `ppt/slides/slide${index + 1}.xml`, data: encoder.encode(entry.xml) })),
    ...slideEntries.map((entry, index) => ({ name: `ppt/slides/_rels/slide${index + 1}.xml.rels`, data: encoder.encode(entry.rels) })),
  ]
  return zipStore(entries)
}

/** 幻灯片合并成 Markdown（每页一个小节），供导出与预览。 */
export function slidesToMarkdown(slides: SlideContent[], title: string): string {
  const parts: string[] = [`# ${title}`]
  slides.forEach((slide, index) => {
    parts.push(`\n---\n\n## ${index + 1}. ${slide.title}`)
    if (slide.subtitle) parts.push('', slide.subtitle)
    for (const bullet of slide.bullets ?? []) parts.push(`- ${bullet}`)
    for (const column of [slide.left, slide.right]) {
      if (!column) continue
      if (column.heading) parts.push('', `**${column.heading}**`)
      for (const bullet of column.bullets ?? []) parts.push(`- ${bullet}`)
    }
  })
  return parts.join('\n') + '\n'
}
