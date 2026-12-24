import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { CUSTOM_STYLE_PREFIX, PPT_STYLES, customStyleOf, pptStyleOf } from '../../src/daily/ppt-styles.ts'
import { PptService } from '../../src/daily/ppt-service.ts'
import { extractPptxTheme } from '../../src/daily/pptx-import.ts'
import { zipStore } from '../../src/daily/docx.ts'
import { extractEntry, readCentralDirectory } from '../../src/daily/xlsx-codec.ts'

let dir = ''

function makeLlm(): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: vi.fn(async () => ''),
    json: vi.fn(async () => ({})),
  }
}

function makeService(file: string): PptService {
  return new PptService({
    llm: makeLlm(),
    knowledge: () => '',
    skill: async () => '',
  }, file)
}

function unzip(bytes: Uint8Array): Map<string, string> {
  const decoder = new TextDecoder()
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const parts = new Map<string, string>()
  for (const entry of readCentralDirectory(bytes)) parts.set(entry.name, decoder.decode(extractEntry(bytes, view, entry)))
  return parts
}

const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

/** 最小可用的 PPTX：主题配色与字体、presentation、首张幻灯片、可选 docProps/core.xml 标题。 */
function buildThemePptx(options: { title?: string; slideBackground?: string } = {}): Uint8Array {
  const encoder = new TextEncoder()
  const theme = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="${NS_A}" name="Imported">
<a:themeElements>
<a:clrScheme name="Imported">
<a:dk1><a:srgbClr val="112233"/></a:dk1>
<a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
<a:dk2><a:srgbClr val="223344"/></a:dk2>
<a:lt2><a:srgbClr val="EEEEEE"/></a:lt2>
<a:accent1><a:srgbClr val="AA0000"/></a:accent1>
<a:accent2><a:srgbClr val="00AA00"/></a:accent2>
<a:accent3><a:srgbClr val="0000AA"/></a:accent3>
<a:accent4><a:srgbClr val="AAAA00"/></a:accent4>
<a:accent5><a:srgbClr val="00AAAA"/></a:accent5>
<a:accent6><a:srgbClr val="AA00AA"/></a:accent6>
<a:hlink><a:srgbClr val="0000FF"/></a:hlink>
<a:folHlink><a:srgbClr val="800080"/></a:folHlink>
</a:clrScheme>
<a:fontScheme name="Imported">
<a:majorFont><a:latin typeface="Georgia"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
<a:minorFont><a:latin typeface="Microsoft YaHei"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
</a:fontScheme>
<a:fmtScheme name="Imported">
<a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
<a:lnStyleLst><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
</a:fmtScheme>
</a:themeElements>
</a:theme>`
  const presentation = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">
<p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>
<p:sldSz cx="12192000" cy="6858000" type="screen16x9"/>
<p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`
  const presentationRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/theme" Target="theme/theme1.xml"/>
<Relationship Id="rId2" Type="${REL}/slide" Target="slides/slide1.xml"/>
</Relationships>`
  const slide = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld>
${options.slideBackground ? `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${options.slideBackground}"/></a:solidFill></p:bgPr></p:bg>` : ''}
<p:spTree>
<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
<p:spPr><a:xfrm><a:off x="635000" y="406400"/><a:ext cx="8001000" cy="762000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN"/><a:t>导入主题课件</a:t></a:r></a:p></p:txBody></p:sp>
</p:spTree></p:cSld></p:sld>`
  const entries: Array<{ name: string; data: Uint8Array }> = [
    {
      name: '[Content_Types].xml',
      data: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
${options.title ? '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' : ''}
</Types>`),
    },
    { name: 'ppt/presentation.xml', data: encoder.encode(presentation) },
    { name: 'ppt/_rels/presentation.xml.rels', data: encoder.encode(presentationRels) },
    { name: 'ppt/slides/slide1.xml', data: encoder.encode(slide) },
    { name: 'ppt/theme/theme1.xml', data: encoder.encode(theme) },
  ]
  if (options.title) {
    entries.push({
      name: 'docProps/core.xml',
      data: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${options.title}</dc:title></cp:coreProperties>`),
    }, {
      name: '_rels/.rels',
      data: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`),
    })
  } else {
    entries.push({
      name: '_rels/.rels',
      data: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`),
    })
  }
  return zipStore(entries)
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daily-ppt-style-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('customStyleOf normalization', () => {
  it('rejects ids that are not custom- prefixed or contain invalid characters', () => {
    expect(customStyleOf(null)).toBeNull()
    expect(customStyleOf('custom-x')).toBeNull()
    expect(customStyleOf([])).toBeNull()
    expect(customStyleOf({ id: '' })).toBeNull()
    expect(customStyleOf({ id: 'custom-' })).toBeNull()
    expect(customStyleOf({ id: 'swiss-minimal' })).toBeNull()
    expect(customStyleOf({ id: 'custom-Bad_Chars' })).toBeNull()
    expect(customStyleOf({ id: 'custom-has space' })).toBeNull()
    expect(customStyleOf({ id: 'custom-' + 'a'.repeat(61) })).toBeNull()
    expect(customStyleOf({ id: 'custom-ok' })).not.toBeNull()
    expect(customStyleOf({ id: 'custom-' + 'a'.repeat(60) })).not.toBeNull()
  })

  it('normalizes colors to uppercase and fills defaults from the first built-in style', () => {
    const base = PPT_STYLES[0]!
    const style = customStyleOf({
      id: '  CUSTOM-My-Theme-1  ',
      name: '  我的主题  ',
      desc: '  描述  ',
      colors: { primary: '#aabbcc', secondary: '#112233', background: 'not-a-color', text: '#ff00ff' },
      fonts: { heading: '  Georgia  ', body: '   ' },
      character: '  简洁  ',
    })
    expect(style).not.toBeNull()
    expect(style!.id).toBe('custom-my-theme-1')
    expect(style!.name).toBe('我的主题')
    expect(style!.desc).toBe('描述')
    expect(style!.colors).toEqual({
      primary: '#AABBCC',
      secondary: '#112233',
      background: base.colors.background,
      text: '#FF00FF',
      accent: base.colors.accent,
    })
    expect(style!.fonts).toEqual({ heading: 'Georgia', body: base.fonts.body })
    expect(style!.character).toBe('简洁')
  })

  it('fills whole-object defaults when colors, fonts and name are missing', () => {
    const base = PPT_STYLES[0]!
    const style = customStyleOf({ id: 'custom-defaults' })
    expect(style).toEqual({
      id: 'custom-defaults',
      name: '自定义风格',
      desc: '',
      colors: { ...base.colors },
      fonts: { ...base.fonts },
      character: '',
    })
  })

  it('pptStyleOf resolves custom styles before built-ins and falls back to the default style', () => {
    const custom = customStyleOf({ id: 'custom-first', name: '导入' })!
    expect(pptStyleOf('custom-first', [custom]).name).toBe('导入')
    expect(pptStyleOf('editorial').id).toBe('editorial')
    expect(pptStyleOf('custom-unknown', [custom]).id).toBe(PPT_STYLES[0]!.id)
    expect(pptStyleOf(undefined).id).toBe(PPT_STYLES[0]!.id)
    expect(CUSTOM_STYLE_PREFIX).toBe('custom-')
    expect(PPT_STYLES.every(item => !item.id.startsWith(CUSTOM_STYLE_PREFIX))).toBe(true)
  })
})

describe('PptService custom styles', () => {
  it('persists imported styles across instances and lists custom styles before built-ins', async () => {
    const file = join(dir, 'ppt-projects.json')
    const service = makeService(file)
    await service.init()
    const saved = await service.importStyle({
      id: 'custom-theme-b',
      name: '主题 B',
      colors: { primary: '#aa0000' },
      fonts: { heading: 'Georgia' },
    })
    expect(saved.id).toBe('custom-theme-b')
    expect(saved.colors.primary).toBe('#AA0000')
    await service.importStyle({ id: 'custom-theme-a', name: '主题 A' })
    // 同 id 覆盖（upsert）。
    const updated = await service.importStyle({ id: 'custom-theme-a', name: '主题 A2' })
    expect(updated.name).toBe('主题 A2')

    const reloaded = makeService(file)
    await reloaded.init()
    const styles = reloaded.styles()
    expect(styles.slice(0, 2).map(item => item.id)).toEqual(['custom-theme-a', 'custom-theme-b'])
    expect(styles.slice(2).map(item => item.id)).toEqual(PPT_STYLES.map(item => item.id))
    expect(styles[0]?.name).toBe('主题 A2')
    expect(styles[1]?.colors.primary).toBe('#AA0000')
    expect(styles[1]?.fonts.heading).toBe('Georgia')
  })

  it('creates, updates and exports decks with a custom style and keeps the custom style id after reload', async () => {
    const file = join(dir, 'ppt-projects.json')
    const service = makeService(file)
    await service.init()
    const style = await service.importStyle({
      id: 'custom-deck-style',
      name: '自定义演示风格',
      colors: { primary: '#aa0000', secondary: '#00aa00', background: '#f0f0f0', text: '#112233', accent: '#0000aa' },
      fonts: { heading: 'Georgia', body: 'Microsoft YaHei' },
    })
    const deck = await service.create({ title: '自定义风格演示', styleId: style.id })
    expect(deck.styleId).toBe('custom-deck-style')
    // 封面强调色来自自定义风格（accent #0000AA）。
    const accent = deck.slides[0]?.elements.find(element => element.type === 'shape')
    expect(accent?.type === 'shape' ? accent.fill : '').toBe('#0000AA')
    expect(service.list()[0]?.styleName).toBe('自定义演示风格')
    expect(service.get(deck.id).styleId).toBe('custom-deck-style')

    // 用内置风格新建再更新为自定义风格。
    const second = await service.create({ title: '切换风格', styleId: 'editorial' })
    expect(second.styleId).toBe('editorial')
    const switched = await service.update(second.id, { styleId: 'custom-deck-style' })
    expect(switched.styleId).toBe('custom-deck-style')

    // 导出 PPTX：主题写入自定义配色与字体。
    const exported = service.export(deck.id, 'pptx').body as Uint8Array
    const theme = unzip(exported).get('ppt/theme/theme1.xml') ?? ''
    expect(theme).toContain('AA0000')
    expect(theme).toContain('Georgia')
    expect(theme).toContain('Microsoft YaHei')

    // 新实例重载：deck 保持自定义 styleId，不被归一化成默认风格。
    const reloaded = makeService(file)
    await reloaded.init()
    expect(reloaded.get(deck.id).styleId).toBe('custom-deck-style')
    expect(reloaded.get(second.id).styleId).toBe('custom-deck-style')
    expect(reloaded.list().find(item => item.id === deck.id)?.styleName).toBe('自定义演示风格')
    // 重载后添加页面仍能解析到自定义风格。
    const withSlide = await reloaded.addSlide(deck.id)
    expect(withSlide.slides).toHaveLength(2)
    expect(withSlide.styleId).toBe('custom-deck-style')
  })

  it('keeps a custom styleId when importing an exported JSON deck', async () => {
    const service = makeService(join(dir, 'ppt-projects.json'))
    await service.init()
    await service.importStyle({ id: 'custom-json-style', name: 'JSON 风格', colors: { primary: '#aa0000' } })
    const deck = await service.create({ title: 'JSON 导入', styleId: 'custom-json-style' })
    const json = service.export(deck.id, 'json').body as string
    const imported = await service.importJson(json)
    expect(imported.styleId).toBe('custom-json-style')
    expect(service.list().find(item => item.id === imported.id)?.styleName).toBe('JSON 风格')
  })

  it('rejects removing built-in ids and unknown ids, and falls back decks to the default style after removal', async () => {
    const file = join(dir, 'ppt-projects.json')
    const service = makeService(file)
    await service.init()
    await service.importStyle({ id: 'custom-temp', name: '临时风格', colors: { accent: '#123456' } })
    const deck = await service.create({ title: '将被回退', styleId: 'custom-temp' })
    expect(deck.styleId).toBe('custom-temp')

    await expect(service.removeStyle(PPT_STYLES[0]!.id)).rejects.toThrow('只能删除导入的自定义风格')
    await expect(service.removeStyle('editorial')).rejects.toThrow('只能删除导入的自定义风格')
    await expect(service.removeStyle('')).rejects.toThrow('只能删除导入的自定义风格')
    await expect(service.removeStyle('custom-missing')).rejects.toThrow('不存在')
    // 失败的删除不影响已有风格与演示。
    expect(service.styles()[0]?.id).toBe('custom-temp')
    expect(service.get(deck.id).styleId).toBe('custom-temp')

    await service.removeStyle('custom-temp')
    expect(service.styles().some(item => item.id === 'custom-temp')).toBe(false)
    // 内存中 deck 仍记录旧 styleId；重新加载时 deckOf 归一化回退到默认风格。
    const reloaded = makeService(file)
    await reloaded.init()
    expect(reloaded.styles().some(item => item.id === 'custom-temp')).toBe(false)
    expect(reloaded.get(deck.id).styleId).toBe(PPT_STYLES[0]!.id)
    expect(reloaded.list()[0]?.styleName).toBe(PPT_STYLES[0]!.name)
  })
})

describe('extractPptxTheme + importStyleFromPptx', () => {
  it('extracts clrScheme colors and fontScheme fonts from theme1.xml', () => {
    const bytes = buildThemePptx({ title: '主题课件' })
    const theme = extractPptxTheme(bytes)
    expect(theme.title).toBe('主题课件')
    expect(theme.colors).toEqual({
      primary: '#AA0000',
      secondary: '#00AA00',
      background: '#FFFFFF',
      text: '#112233',
      accent: '#0000AA',
    })
    expect(theme.fonts).toEqual({ heading: 'Georgia', body: 'Microsoft YaHei' })
    expect(theme.found).toBe(7)
  })

  it('prefers the first slide background and falls back to built-in defaults for missing theme parts', () => {
    const base = PPT_STYLES[0]!
    const withBackground = extractPptxTheme(buildThemePptx({ title: '背景课件', slideBackground: 'abcdef' }))
    expect(withBackground.colors.background).toBe('#ABCDEF')

    // 没有 theme / presentation / slide：全部回退到默认风格。
    const minimal = zipStore([{ name: 'ppt/theme/theme1.xml', data: new TextEncoder().encode('<?xml version="1.0"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"/>') }])
    const empty = extractPptxTheme(minimal)
    expect(empty.title).toBe('')
    expect(empty.colors).toEqual({ ...base.colors })
    expect(empty.fonts).toEqual({ ...base.fonts })
    expect(empty.found).toBe(0)
  })

  it('imports a PPTX theme as a saved custom style named after the PPTX title', async () => {
    const service = makeService(join(dir, 'ppt-projects.json'))
    await service.init()
    const bytes = buildThemePptx({ title: '品牌课件' })
    const result = await service.importStyleFromPptx({ bytes, filename: 'fallback-name.pptx' })
    expect(result.extracted.title).toBe('品牌课件')
    expect(result.style.id).toMatch(/^custom-[a-z0-9-]{1,60}$/)
    expect(result.style.name).toBe('品牌课件')
    expect(result.style.colors).toEqual({
      primary: '#AA0000',
      secondary: '#00AA00',
      background: '#FFFFFF',
      text: '#112233',
      accent: '#0000AA',
    })
    expect(result.style.fonts).toEqual({ heading: 'Georgia', body: 'Microsoft YaHei' })
    expect(result.style.desc).toContain('#AA0000')
    expect(result.style.desc).toContain('#0000AA')
    expect(service.styles()[0]).toMatchObject({ id: result.style.id, name: '品牌课件' })
  })

  it('falls back to the filename stem and then an explicit name when the PPTX has no title', async () => {
    const service = makeService(join(dir, 'ppt-projects.json'))
    await service.init()
    const bytes = buildThemePptx()
    const fromFilename = await service.importStyleFromPptx({ bytes, filename: '季度汇报模板.pptx' })
    expect(fromFilename.extracted.title).toBe('')
    expect(fromFilename.style.name).toBe('季度汇报模板')

    const explicit = await service.importStyleFromPptx({ bytes, name: '显式名称', filename: '季度汇报模板.pptx' })
    expect(explicit.style.name).toBe('显式名称')

    const unknown = await service.importStyleFromPptx({ bytes })
    expect(unknown.style.name).toBe('导入风格')
  })

  it('rejects empty bytes and legacy .ppt without the desktop Office engine', async () => {
    const service = makeService(join(dir, 'ppt-projects.json'))
    await service.init()
    await expect(service.importStyleFromPptx({ bytes: new Uint8Array() })).rejects.toThrow('请选择要提取风格的 .pptx 文件')
    await expect(service.importStyleFromPptx({ bytes: new TextEncoder().encode('legacy'), filename: 'legacy.ppt' }))
      .rejects.toThrow('不支持旧版 .ppt')
  })

  it('rejects invalid style input on importStyle', async () => {
    const service = makeService(join(dir, 'ppt-projects.json'))
    await service.init()
    await expect(service.importStyle({ id: 'not-custom' })).rejects.toThrow('自定义风格无效')
    expect(service.styles().some(item => item.id.startsWith('custom-'))).toBe(false)
    expect(service.styles()).toHaveLength(PPT_STYLES.length)
  })
})
