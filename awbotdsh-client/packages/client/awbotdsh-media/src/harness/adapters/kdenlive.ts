/**
 * KDEnlive 适配器：`.kdenlive` 项目（MLT XML）的读写模型与 agent 工具。
 *
 * Kdenlive 的项目文件就是 MLT XML：`profile`（分辨率/帧率）、`producer`/`chain`
 * （素材）、`playlist`（轨道上的片段序列）、`tractor`（时间线/合成）与
 * `transition`（转场）。编辑只需要读写这份 XML；真正出片由 Kdenlive 或 `melt`
 * 渲染器完成。能力划分参考 CLI-Anything（Apache-2.0，HKUDS）的 kdenlive harness，
 * 按真实 MLT 格式用 TS 重写：
 * - 无第三方依赖：自带一个最小 XML 解析器与序列化器（元素、属性、文本、注释、
 *   内置实体；拒绝 DOCTYPE，防 XXE），未知元素原样保留；
 * - 修改类操作直接改解析后的文档树，找不到的对象抛 `HarnessError('not-found')`，
 *   参数非法抛 `invalid-input`；
 * - 保存是原子写（临时文件 + 改名），并把上一份文件留成 `.bak`；
 * - 渲染走 `melt` 的参数数组（不经 shell），`melt` 缺失时给出可读的安装提示。
 *
 * @module harness/adapters/kdenlive
 */
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { runProcess } from '../../reverse/process.js'
import { HarnessError, boundedText } from '../output.js'
import { finiteNumber, insideRoot, jsonObject, nonEmptyString, oneOf } from '../validate.js'

// ── XML 文档模型 ──────────────────────────────────────────────

/** XML 元素的属性：保序的键值对，序列化时按原顺序写回。 */
export interface XmlAttribute {
  name: string
  value: string
}

/** 元素节点。 */
export interface XmlElement {
  readonly kind: 'element'
  name: string
  attributes: XmlAttribute[]
  children: XmlNode[]
}

/** 文本节点（CDATA 也解成文本）。 */
export interface XmlText {
  readonly kind: 'text'
  value: string
}

/** 注释节点：原样保留，序列化时写回。 */
export interface XmlComment {
  readonly kind: 'comment'
  value: string
}

/** 文档树里的一个节点。 */
export type XmlNode = XmlElement | XmlText | XmlComment

/** 一份 XML 文档：可选的声明行与唯一的根元素。 */
export interface XmlDocument {
  /** 原始声明文本（含 `<?xml … ?>`），序列化时原样写回。 */
  declaration?: string
  root: XmlElement
}

/** 解析游标：待解析文本与当前位置。 */
interface Cursor {
  text: string
  pos: number
}

const NAME_PATTERN = /^[A-Za-z_:][\w.:-]*/
const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

/** 解析失败：一律是 `invalid-input`，消息里带位置。 */
function fail (message: string): never {
  throw new HarnessError('invalid-input', `MLT XML 解析失败：${message} / invalid XML`)
}

/** 读入的 XML 文本上限（字符）：项目文件远超这个量级说明传错了文件。 */
const MAX_XML_CHARS = 8 * 1024 * 1024

function expect (cursor: Cursor, token: string): void {
  if (!cursor.text.startsWith(token, cursor.pos)) {
    fail(`期望 ${JSON.stringify(token)}（第 ${String(cursor.pos)} 个字符）`)
  }
  cursor.pos += token.length
}

function skipSpace (cursor: Cursor): void {
  cursor.pos += /^\s*/.exec(cursor.text.slice(cursor.pos))?.[0].length ?? 0
}

function readName (cursor: Cursor): string {
  const match = NAME_PATTERN.exec(cursor.text.slice(cursor.pos))
  if (match === null) fail(`第 ${String(cursor.pos)} 个字符处缺少合法名字`)
  cursor.pos += match[0].length
  return match[0]
}

/** 把字符引用解成字符串；越界码点报可读错误。 */
function codePoint (value: number, raw: string): string {
  if (!Number.isInteger(value) || value < 0 || value > 0x10ffff) fail(`非法的字符引用 ${raw}`)
  return String.fromCodePoint(value)
}

/** 解码内置实体与字符引用（无 DTD 的 XML 不定义其他实体）。 */
function decodeEntities (raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z][\w.-]*);/g, (whole, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) return codePoint(Number.parseInt(body.slice(2), 16), whole)
    if (body.startsWith('#')) return codePoint(Number.parseInt(body.slice(1), 10), whole)
    const known = ENTITIES[body]
    if (known === undefined) fail(`未知实体 ${whole}（没有 DTD 时只支持内置实体）`)
    return known
  })
}

function parseComment (cursor: Cursor): XmlComment {
  expect(cursor, '<!--')
  const end = cursor.text.indexOf('-->', cursor.pos)
  if (end < 0) fail('注释没有闭合')
  const value = cursor.text.slice(cursor.pos, end)
  cursor.pos = end + 3
  return { kind: 'comment', value }
}

function parseCdata (cursor: Cursor): XmlText {
  expect(cursor, '<![CDATA[')
  const end = cursor.text.indexOf(']]>', cursor.pos)
  if (end < 0) fail('CDATA 没有闭合')
  const value = cursor.text.slice(cursor.pos, end)
  cursor.pos = end + 3
  return { kind: 'text', value }
}

/** 跳过处理指令（`<?…?>`），例如根元素之后出现的 `<?xml-stylesheet?>`。 */
function skipInstruction (cursor: Cursor): void {
  const end = cursor.text.indexOf('?>', cursor.pos + 2)
  if (end < 0) fail('处理指令没有闭合')
  cursor.pos = end + 2
}

function parseElement (cursor: Cursor): XmlElement {
  expect(cursor, '<')
  const name = readName(cursor)
  const attributes: XmlAttribute[] = []
  for (;;) {
    skipSpace(cursor)
    const rest = cursor.text.slice(cursor.pos)
    if (rest.startsWith('/>')) {
      cursor.pos += 2
      return { kind: 'element', name, attributes, children: [] }
    }
    if (rest.startsWith('>')) {
      cursor.pos += 1
      break
    }
    const attributeName = readName(cursor)
    skipSpace(cursor)
    expect(cursor, '=')
    skipSpace(cursor)
    const quote = cursor.text[cursor.pos]
    if (quote !== '"' && quote !== "'") fail(`属性 ${attributeName} 的值必须加引号`)
    cursor.pos += 1
    const end = cursor.text.indexOf(quote, cursor.pos)
    if (end < 0) fail(`属性 ${attributeName} 的引号没有闭合`)
    const raw = cursor.text.slice(cursor.pos, end)
    cursor.pos = end + 1
    if (attributes.some(attribute => attribute.name === attributeName)) fail(`元素 ${name} 的属性 ${attributeName} 重复`)
    attributes.push({ name: attributeName, value: decodeEntities(raw) })
  }
  const children: XmlNode[] = []
  for (;;) {
    const rest = cursor.text.slice(cursor.pos)
    if (rest === '') fail(`元素 ${name} 没有闭合`)
    if (rest.startsWith('</')) {
      cursor.pos += 2
      const closing = readName(cursor)
      if (closing !== name) fail(`结束标签 </${closing}> 与开始标签 <${name}> 不匹配`)
      skipSpace(cursor)
      expect(cursor, '>')
      return { kind: 'element', name, attributes, children }
    }
    if (rest.startsWith('<!--')) {
      children.push(parseComment(cursor))
      continue
    }
    if (rest.startsWith('<![CDATA[')) {
      children.push(parseCdata(cursor))
      continue
    }
    if (rest.startsWith('<!')) fail('不支持 DOCTYPE 或其他标记声明（防止外部实体注入）')
    if (rest.startsWith('<?')) {
      skipInstruction(cursor)
      continue
    }
    if (rest.startsWith('<')) {
      children.push(parseElement(cursor))
      continue
    }
    const next = rest.indexOf('<')
    const text = next < 0 ? rest : rest.slice(0, next)
    cursor.pos += text.length
    children.push({ kind: 'text', value: decodeEntities(text) })
  }
}

/**
 * 解析 MLT/Kdenlive XML 文本。
 *
 * 只支持良构 XML 的常用子集：元素、属性、文本、CDATA、注释与内置实体。拒绝
 * DOCTYPE，因此不存在外部实体（XXE）的解析路径。
 * @param text - XML 文本（可带 BOM 与声明行）。
 * @returns 声明行与根元素。
 */
export function parseXml (text: string): XmlDocument {
  if (text.length > MAX_XML_CHARS) {
    throw new HarnessError('invalid-input', `XML 过大：${String(text.length)} 字符超过上限 ${String(MAX_XML_CHARS)}`)
  }
  const cursor: Cursor = { text: text.replace(/^\uFEFF/, ''), pos: 0 }
  let declaration: string | undefined
  let root: XmlElement | undefined
  while (cursor.pos < cursor.text.length) {
    const rest = cursor.text.slice(cursor.pos)
    if (/^\s/.test(rest)) {
      skipSpace(cursor)
      continue
    }
    if (rest.startsWith('<?xml') && !rest.startsWith('<?xml-')) {
      const end = rest.indexOf('?>')
      if (end < 0) fail('XML 声明没有闭合')
      if (root !== undefined) fail('XML 声明只能出现在文档开头')
      if (declaration !== undefined) fail('XML 声明重复')
      declaration = rest.slice(0, end + 2)
      cursor.pos += end + 2
      continue
    }
    if (rest.startsWith('<!--')) {
      parseComment(cursor)
      continue
    }
    if (rest.startsWith('<!')) fail('不支持 DOCTYPE 或其他标记声明（防止外部实体注入）')
    if (rest.startsWith('<?')) {
      skipInstruction(cursor)
      continue
    }
    if (rest.startsWith('<')) {
      if (root !== undefined) fail('XML 只能有一个根元素')
      root = parseElement(cursor)
      continue
    }
    fail(`根元素之外出现文本：${JSON.stringify(rest.slice(0, 40))}`)
  }
  if (root === undefined) fail('文档没有根元素')
  return { ...declaration === undefined ? {} : { declaration }, root }
}

function escapeText (value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeAttribute (value: string): string {
  return escapeText(value).replace(/"/g, '&quot;')
}

function indent (depth: number): string {
  return '  '.repeat(depth)
}

function writeElement (element: XmlElement, depth: number, lines: string[]): void {
  const open = `<${element.name}${element.attributes.map(attribute => ` ${attribute.name}="${escapeAttribute(attribute.value)}"`).join('')}`
  if (element.children.length === 0) {
    lines.push(`${indent(depth)}${open} />`)
    return
  }
  if (element.children.every(child => child.kind === 'text')) {
    const inline = element.children.map(child => (child.kind === 'text' ? escapeText(child.value) : '')).join('')
    lines.push(`${indent(depth)}${open}>${inline}</${element.name}>`)
    return
  }
  lines.push(`${indent(depth)}${open}>`)
  for (const child of element.children) {
    if (child.kind === 'element') {
      writeElement(child, depth + 1, lines)
    } else if (child.kind === 'comment') {
      lines.push(`${indent(depth + 1)}<!--${child.value}-->`)
    } else {
      const text = child.value.trim()
      if (text !== '') lines.push(`${indent(depth + 1)}${escapeText(text)}`)
    }
  }
  lines.push(`${indent(depth)}</${element.name}>`)
}

/**
 * 序列化文档树：未知元素、注释与属性顺序都原样保留。
 * @param doc - 要写出的文档。
 * @returns 带缩进的 XML 文本（以换行结尾）。
 */
export function serializeXml (doc: XmlDocument): string {
  const lines: string[] = []
  if (doc.declaration !== undefined) lines.push(doc.declaration)
  writeElement(doc.root, 0, lines)
  return `${lines.join('\n')}\n`
}

// ── 文档访问helpers ─────────────────────────────────────────

/** 直接子元素（按名字过滤，省略名字时取全部元素子节点）。 */
function children (element: XmlElement, name?: string): XmlElement[] {
  return element.children.filter((child): child is XmlElement => child.kind === 'element' && (name === undefined || child.name === name))
}

/** 按文档顺序递归收集某类元素。 */
function findAll (element: XmlElement, name: string): XmlElement[] {
  const found: XmlElement[] = []
  const walk = (node: XmlElement): void => {
    for (const child of children(node)) {
      if (child.name === name) found.push(child)
      walk(child)
    }
  }
  walk(element)
  return found
}

/** 读属性（不存在时为 undefined）。 */
function attribute (element: XmlElement, name: string): string | undefined {
  return element.attributes.find(entry => entry.name === name)?.value
}

/** 写属性：已存在就改值（保持位置），否则追加在末尾。 */
function setAttribute (element: XmlElement, name: string, value: string): void {
  const existing = element.attributes.find(entry => entry.name === name)
  if (existing === undefined) element.attributes.push({ name, value })
  else existing.value = value
}

/** 属性里的整数帧号（缺失或非数字时报可读错误）。 */
function frameAttribute (element: XmlElement, name: string, fallback: number): number {
  const raw = attribute(element, name)
  if (raw === undefined || raw.trim() === '') return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 0) {
    throw new HarnessError('invalid-input', `${element.name}[@${name}] 必须是非负整数帧号，收到 ${JSON.stringify(raw)}`)
  }
  return value
}

/** 元素的 `property` 子元素（同名取第一个）。 */
function propertyElement (element: XmlElement, name: string): XmlElement | undefined {
  return children(element, 'property').find(property => attribute(property, 'name') === name)
}

/** 读 `property name=…` 的文本值。 */
function propertyValue (element: XmlElement, name: string): string | undefined {
  const property = propertyElement(element, name)
  if (property === undefined) return undefined
  return property.children.map(child => (child.kind === 'text' ? child.value : '')).join('')
}

/** 写 `property name=…`：已有则替换文本，没有则追加。 */
function setProperty (element: XmlElement, name: string, value: string): void {
  const existing = propertyElement(element, name)
  if (existing !== undefined) {
    existing.children = [{ kind: 'text', value }]
    return
  }
  element.children.push({
    kind: 'element',
    name: 'property',
    attributes: [{ name: 'name', value: name }],
    children: [{ kind: 'text', value }],
  })
}

// ── 项目模型 ─────────────────────────────────────────────────

/** 项目视频规格（`<profile>`）。 */
export interface KdenliveProfile {
  /** 规格名，例如 `HD 1080p 30 fps`。 */
  readonly name: string
  readonly width: number
  readonly height: number
  /** 有效帧率（frame_rate_num / frame_rate_den）。 */
  readonly fps: number
  readonly fpsNum: number
  readonly fpsDen: number
  readonly progressive: boolean
}

/** 素材（`producer` 或 `chain`）：可被轨道引用的媒体。 */
export interface KdenliveProducer {
  /** MLT id（轨道 `entry@producer` 引用的就是它）。 */
  readonly id: string
  /** `producer` 或 `chain`。 */
  readonly kind: 'producer' | 'chain'
  /** `resource` 属性（媒体路径、`color:#ff0000`、`black` …）。 */
  readonly resource: string
  readonly mltService: string
  readonly in: number
  readonly out: number
  /** 时长（帧）。 */
  readonly duration: number
}

/** 轨道上的一个片段（`playlist` 的 `entry`）。 */
export interface KdenliveClip {
  /** 在轨道 playlist 里的序号（从 0 开始，只数 entry）。 */
  readonly index: number
  /** 引用的素材 id。 */
  readonly producer: string
  readonly in: number
  readonly out: number
  /** 在时间线上的起点（帧）。 */
  readonly position: number
}

/** 一条轨道（`playlist`），配上包裹它的 `tractor`（名字/静音/隐藏）。 */
export interface KdenliveTrack {
  /** 轨道序号（0 起）。 */
  readonly index: number
  readonly playlistId: string
  /** 包裹该 playlist 的 tractor id（没有时为 undefined）。 */
  readonly tractorId: string | undefined
  readonly name: string
  /** `audio` / `video`（由 `kdenlive:audio_track` 推断）。 */
  readonly kind: 'audio' | 'video'
  readonly muted: boolean
  readonly hidden: boolean
  readonly clips: readonly KdenliveClip[]
  /** 轨道总时长（帧）：最后一个片段的结束位置。 */
  readonly duration: number
}

/** 一个转场（`transition`）。 */
export interface KdenliveTransition {
  readonly id: string
  readonly mltService: string
  readonly aTrack: number
  readonly bTrack: number
  readonly in: number
  readonly out: number
}

/** 读出的项目概况。 */
export interface KdenliveProject {
  readonly profile: KdenliveProfile
  readonly producers: readonly KdenliveProducer[]
  readonly tracks: readonly KdenliveTrack[]
  readonly transitions: readonly KdenliveTransition[]
  /** 时间线总时长（帧）：各轨道时长的最大值。 */
  readonly duration: number
}

/** 是否是我们当作轨道处理的 playlist（排除素材箱 `main_bin`）。 */
function isTrackPlaylist (element: XmlElement): boolean {
  const id = attribute(element, 'id') ?? ''
  return element.name === 'playlist' && id !== 'main_bin' && !id.startsWith('main_bin')
}

/** 包裹 playlist 的 tractor（找第一个引用它的 `track`）。 */
function wrappingTractor (root: XmlElement, playlistId: string): XmlElement | undefined {
  for (const tractor of findAll(root, 'tractor')) {
    if (children(tractor, 'track').some(track => attribute(track, 'producer') === playlistId)) return tractor
  }
  return undefined
}

/** playlist 上的片段：entry 的起点由前面的 blank 与 entry 累加得出。 */
function playlistClips (playlist: XmlElement): KdenliveClip[] {
  const clips: KdenliveClip[] = []
  let position = 0
  let index = 0
  for (const child of children(playlist)) {
    if (child.name === 'blank') {
      position += frameAttribute(child, 'length', 0)
      continue
    }
    if (child.name !== 'entry') continue
    const producer = attribute(child, 'producer')
    if (producer === undefined) continue
    const clipIn = frameAttribute(child, 'in', 0)
    const clipOut = frameAttribute(child, 'out', clipIn)
    clips.push({ index, producer, in: clipIn, out: clipOut, position })
    position += clipOut - clipIn + 1
    index += 1
  }
  return clips
}

/** 从 tractors 里读静音/隐藏：`track@hide` 为 `audio`/`video`/`both`。 */
function trackState (tractor: XmlElement | undefined): { muted: boolean; hidden: boolean } {
  if (tractor === undefined) return { muted: false, hidden: false }
  const hides = children(tractor, 'track').map(track => attribute(track, 'hide') ?? '')
  return {
    muted: hides.some(hide => hide === 'audio' || hide === 'both'),
    hidden: hides.some(hide => hide === 'video' || hide === 'both'),
  }
}

/** 读 profile：宽高与帧率，缺失字段按 1080p30 补。 */
function readProfile (root: XmlElement): KdenliveProfile {
  const element = children(root, 'profile')[0]
  if (element === undefined) {
    return { name: 'custom', width: 1920, height: 1080, fps: 30, fpsNum: 30, fpsDen: 1, progressive: true }
  }
  const number = (name: string, fallback: number): number => {
    const value = Number(attribute(element, name))
    return Number.isFinite(value) && value > 0 ? value : fallback
  }
  const fpsNum = number('frame_rate_num', 30)
  const fpsDen = number('frame_rate_den', 1)
  return {
    name: attribute(element, 'description') ?? 'custom',
    width: number('width', 1920),
    height: number('height', 1080),
    fps: Math.round((fpsNum / fpsDen) * 1000) / 1000,
    fpsNum,
    fpsDen,
    progressive: (attribute(element, 'progressive') ?? '1') !== '0',
  }
}

/** 读素材：顶层与 tractor 内的 producer/chain（不含 `black` 之外的内部元素也照收）。 */
function readProducers (root: XmlElement): KdenliveProducer[] {
  return findAll(root, 'producer').concat(findAll(root, 'chain')).map((element) => {
    const start = frameAttribute(element, 'in', 0)
    const end = frameAttribute(element, 'out', start)
    return {
      id: attribute(element, 'id') ?? '',
      kind: element.name === 'chain' ? 'chain' : 'producer',
      resource: propertyValue(element, 'resource') ?? '',
      mltService: propertyValue(element, 'mlt_service') ?? '',
      in: start,
      out: end,
      duration: Math.max(end - start + 1, 0),
    }
  })
}

/** 读转场（只要顶层序列里的，递归也能覆盖嵌套情况）。 */
function readTransitions (root: XmlElement): KdenliveTransition[] {
  return findAll(root, 'transition').map((element) => {
    const trackNumber = (name: string): number => {
      const value = Number(propertyValue(element, name) ?? attribute(element, name) ?? '0')
      return Number.isFinite(value) ? value : 0
    }
    return {
      id: attribute(element, 'id') ?? '',
      mltService: propertyValue(element, 'mlt_service') ?? attribute(element, 'mlt_service') ?? '',
      aTrack: trackNumber('a_track'),
      bTrack: trackNumber('b_track'),
      in: frameAttribute(element, 'in', 0),
      out: frameAttribute(element, 'out', 0),
    }
  })
}

/**
 * 读一份 Kdenlive 项目：规格、素材、轨道（playlist）、转场与总时长。
 * @param xml - `.kdenlive` 文件内容（或已解析的文档）。
 * @returns 结构化的项目概况；轨道按文档顺序编号。
 */
export function readProject (xml: string | XmlDocument): KdenliveProject {
  const doc = typeof xml === 'string' ? parseXml(xml) : xml
  const root = doc.root
  if (root.name !== 'mlt') {
    throw new HarnessError('invalid-input', `不是 MLT 项目：根元素是 <${root.name}>，期望 <mlt>`, {
      hint: '.kdenlive 文件的根元素应为 <mlt> / expected an <mlt> root',
    })
  }
  const tracks = findAll(root, 'playlist').filter(isTrackPlaylist).map((playlist, index): KdenliveTrack => {
    const playlistId = attribute(playlist, 'id') ?? `playlist${String(index)}`
    const tractor = wrappingTractor(root, playlistId)
    const clips = playlistClips(playlist)
    const isAudio = propertyValue(playlist, 'kdenlive:audio_track') === '1' ||
      (tractor !== undefined && propertyValue(tractor, 'kdenlive:audio_track') === '1')
    const state = trackState(tractor)
    return {
      index,
      playlistId,
      tractorId: tractor === undefined ? undefined : attribute(tractor, 'id'),
      name: (tractor === undefined ? undefined : propertyValue(tractor, 'kdenlive:track_name')) ?? `Track ${String(index + 1)}`,
      kind: isAudio ? 'audio' : 'video',
      ...state,
      clips,
      duration: clips.reduce((max, clip) => Math.max(max, clip.position + clip.out - clip.in + 1), 0),
    }
  })
  return {
    profile: readProfile(root),
    producers: readProducers(root),
    tracks,
    transitions: readTransitions(root),
    duration: tracks.reduce((max, track) => Math.max(max, track.duration), 0),
  }
}

// ── 编辑操作 ─────────────────────────────────────────────────

/** 轨道 playlist 里一个 entry 的位置信息（元素本身保留，含滤镜等子元素）。 */
interface TrackEntry {
  element: XmlElement
  in: number
  out: number
  position: number
}

/** 轨道序号不合法。 */
function trackNotFound (doc: XmlDocument, index: number): never {
  const count = findAll(doc.root, 'playlist').filter(isTrackPlaylist).length
  throw new HarnessError('not-found', `没有第 ${String(index)} 条轨道 / track ${String(index)} not found`, {
    hint: count === 0 ? '项目里还没有轨道 / the project has no tracks' : `可用轨道序号：0-${String(count - 1)} / valid track indexes`,
  })
}

/** 素材 id 不存在。 */
function producerNotFound (doc: XmlDocument, id: string): never {
  const ids = findAll(doc.root, 'producer').concat(findAll(doc.root, 'chain'))
    .map(element => attribute(element, 'id') ?? '')
    .filter(value => value !== '')
    .slice(0, 8)
  throw new HarnessError('not-found', `没有素材「${id}」 / producer not found`, {
    hint: ids.length === 0 ? '项目里还没有素材 / no producers' : `可用素材 id：${ids.join('、')} / available ids`,
  })
}

/** 第 index 条轨道 playlist（不存在时抛 not-found）。 */
function trackPlaylist (doc: XmlDocument, index: number): XmlElement {
  const playlist = findAll(doc.root, 'playlist').filter(isTrackPlaylist)[index]
  if (playlist === undefined) trackNotFound(doc, index)
  return playlist
}

/** 素材元素（producer 或 chain）。 */
function producerElement (doc: XmlDocument, id: string): XmlElement {
  const element = findAll(doc.root, 'producer').concat(findAll(doc.root, 'chain')).find(candidate => attribute(candidate, 'id') === id)
  if (element === undefined) producerNotFound(doc, id)
  return element
}

/** 读出轨道上的 entry（位置由 blank/entry 顺序累加）。 */
function readEntries (playlist: XmlElement): TrackEntry[] {
  const entries: TrackEntry[] = []
  let position = 0
  for (const child of children(playlist)) {
    if (child.name === 'blank') {
      position += frameAttribute(child, 'length', 0)
      continue
    }
    if (child.name !== 'entry') continue
    const start = frameAttribute(child, 'in', 0)
    const end = frameAttribute(child, 'out', start)
    entries.push({ element: child, in: start, out: end, position })
    position += end - start + 1
  }
  return entries
}

/**
 * 按位置重写轨道：property 等非序列子元素原地保留，blank 与 entry 按位置重新生成。
 * entry 元素本身（含滤镜等子元素）复用，只更新 in/out。
 */
function writeEntries (playlist: XmlElement, entries: TrackEntry[]): void {
  const ordered = [...entries].sort((left, right) => left.position - right.position)
  const sequence: XmlElement[] = []
  let cursor = 0
  for (const entry of ordered) {
    if (entry.position > cursor) {
      sequence.push({ kind: 'element', name: 'blank', attributes: [{ name: 'length', value: String(entry.position - cursor) }], children: [] })
    }
    setAttribute(entry.element, 'in', String(entry.in))
    setAttribute(entry.element, 'out', String(entry.out))
    sequence.push(entry.element)
    cursor = entry.position + entry.out - entry.in + 1
  }
  // 插在第一个原来的 entry/blank 位置（通常是 property 之后），没有则追加到末尾。
  const slot = playlist.children.findIndex(child => child.kind === 'element' && (child.name === 'entry' || child.name === 'blank'))
  const kept = playlist.children.filter(child => child.kind !== 'element' || (child.name !== 'entry' && child.name !== 'blank'))
  kept.splice(slot < 0 ? kept.length : slot, 0, ...sequence)
  playlist.children = kept
}

/** 下一个可用 id：`<prefix><n>`。 */
function nextId (doc: XmlDocument, prefix: string): string {
  const used = new Set(findAll(doc.root, 'producer').concat(findAll(doc.root, 'chain'), findAll(doc.root, 'transition'), findAll(doc.root, 'playlist'), findAll(doc.root, 'tractor'))
    .map(element => attribute(element, 'id') ?? ''))
  let counter = 0
  while (used.has(`${prefix}${String(counter)}`)) counter += 1
  return `${prefix}${String(counter)}`
}

/** 添加素材的参数。 */
export interface AddProducerInput {
  /** 媒体路径（或 `color:#rrggbb` 之类的 MLT 资源）。 */
  readonly resource: string
  /** MLT 服务，默认 `avformat-novalidate`。 */
  readonly mltService?: string
  /** 入点（帧），默认 0。 */
  readonly in?: number
  /** 出点（帧），默认等于入点 + 1。 */
  readonly out?: number
}

/**
 * 往项目里加一个素材（`producer`）。
 * @param doc - 文档（就地修改）。
 * @param input - 资源路径与可选的 in/out。
 * @returns 新素材的 id。
 */
export function addProducer (doc: XmlDocument, input: AddProducerInput): string {
  const resource = nonEmptyString(input.resource, 'resource', { maxLength: 4_000 })
  const start = input.in === undefined ? 0 : finiteNumber(input.in, 'in', { min: 0 })
  const end = input.out === undefined ? start + 1 : finiteNumber(input.out, 'out', { min: 0 })
  if (!Number.isInteger(start) || !Number.isInteger(end)) {
    throw new HarnessError('invalid-input', 'in/out 必须是整数帧号 / in and out must be integer frames')
  }
  if (end <= start) {
    throw new HarnessError('invalid-input', `out（${String(end)}）必须大于 in（${String(start)}） / out must exceed in`)
  }
  const id = nextId(doc, 'producer')
  const element: XmlElement = {
    kind: 'element',
    name: 'producer',
    attributes: [{ name: 'id', value: id }, { name: 'in', value: String(start) }, { name: 'out', value: String(end) }],
    children: [],
  }
  setProperty(element, 'resource', resource)
  setProperty(element, 'mlt_service', input.mltService === undefined ? 'avformat-novalidate' : nonEmptyString(input.mltService, 'mltService'))
  doc.root.children.push(element)
  return id
}

/** 往轨道上放一个片段的参数。 */
export interface AppendToTrackInput {
  /** 入点（帧），默认 0。 */
  readonly in?: number
  /** 出点（帧），默认取素材的出点。 */
  readonly out?: number
  /** 时间线起点（帧），默认接在该轨道末尾。 */
  readonly position?: number
}

/**
 * 把素材追加到轨道上（`playlist` 的 `entry`）。
 * @param doc - 文档（就地修改）。
 * @param trackIndex - 轨道序号。
 * @param producerId - 素材 id。
 * @param input - in/out 与可选的位置。
 * @returns 新片段的序号、位置与时长。
 */
export function appendToTrack (doc: XmlDocument, trackIndex: number, producerId: string, input: AppendToTrackInput = {}): KdenliveClip {
  const playlist = trackPlaylist(doc, trackIndex)
  const producer = producerElement(doc, nonEmptyString(producerId, 'producerId'))
  const entries = readEntries(playlist)
  const start = input.in === undefined ? 0 : finiteNumber(input.in, 'in', { min: 0 })
  const producerOut = frameAttribute(producer, 'out', start)
  const end = input.out === undefined ? Math.max(producerOut, start + 1) : finiteNumber(input.out, 'out', { min: 0 })
  if (!Number.isInteger(start) || !Number.isInteger(end)) {
    throw new HarnessError('invalid-input', 'in/out 必须是整数帧号 / in and out must be integer frames')
  }
  if (end <= start) {
    throw new HarnessError('invalid-input', `out（${String(end)}）必须大于 in（${String(start)}） / out must exceed in`)
  }
  const trackEnd = entries.reduce((max, entry) => Math.max(max, entry.position + entry.out - entry.in + 1), 0)
  const position = input.position === undefined ? trackEnd : finiteNumber(input.position, 'position', { min: 0 })
  if (!Number.isInteger(position)) {
    throw new HarnessError('invalid-input', 'position 必须是整数帧号 / position must be an integer frame')
  }
  const element: XmlElement = {
    kind: 'element',
    name: 'entry',
    attributes: [{ name: 'producer', value: producerId }, { name: 'in', value: String(start) }, { name: 'out', value: String(end) }],
    children: [],
  }
  entries.push({ element, in: start, out: end, position })
  writeEntries(playlist, entries)
  const sorted = readEntries(playlist)
  const index = sorted.findIndex(entry => entry.element === element)
  return { index, producer: producerId, in: start, out: end, position }
}

/**
 * 从轨道上删除一个片段。
 * @param doc - 文档（就地修改）。
 * @param trackIndex - 轨道序号。
 * @param clipIndex - 片段序号（见 {@link listTracks} 的 `clips[].index`）。
 * @returns 被删片段的描述。
 */
export function removeFromTrack (doc: XmlDocument, trackIndex: number, clipIndex: number): KdenliveClip {
  const playlist = trackPlaylist(doc, trackIndex)
  const entries = readEntries(playlist)
  const target = entries[clipIndex]
  if (target === undefined) {
    throw new HarnessError('not-found', `轨道 ${String(trackIndex)} 上没有第 ${String(clipIndex)} 个片段 / clip not found`, {
      hint: entries.length === 0 ? '该轨道是空的 / the track is empty' : `可用片段序号：0-${String(entries.length - 1)} / valid clip indexes`,
    })
  }
  writeEntries(playlist, entries.filter(entry => entry !== target))
  return {
    index: clipIndex,
    producer: attribute(target.element, 'producer') ?? '',
    in: target.in,
    out: target.out,
    position: target.position,
  }
}

/**
 * 在时间线某一帧处切开一个片段，后半段从该帧开始。
 * @param doc - 文档（就地修改）。
 * @param trackIndex - 轨道序号。
 * @param frame - 时间线上的切点（帧，必须落在某个片段内部）。
 * @returns 切开后的两段。
 */
export function splitAt (doc: XmlDocument, trackIndex: number, frame: number): [KdenliveClip, KdenliveClip] {
  const playlist = trackPlaylist(doc, trackIndex)
  const at = finiteNumber(frame, 'frame', { min: 0 })
  if (!Number.isInteger(at)) throw new HarnessError('invalid-input', 'frame 必须是整数帧号 / frame must be an integer')
  const entries = readEntries(playlist)
  const target = entries.find(entry => at > entry.position && at < entry.position + entry.out - entry.in + 1)
  if (target === undefined) {
    throw new HarnessError('not-found', `第 ${String(at)} 帧不在任何片段内部 / no clip spans frame ${String(at)}`, {
      hint: '切点必须在片段的起点之后、终点之前 / the split point must be strictly inside a clip',
    })
  }
  const offset = at - target.position
  const second: TrackEntry = {
    element: {
      kind: 'element',
      name: 'entry',
      attributes: [...target.element.attributes.filter(entry => entry.name !== 'in' && entry.name !== 'out')],
      children: structuredClone(target.element.children),
    },
    in: target.in + offset,
    out: target.out,
    position: at,
  }
  target.out = target.in + offset - 1
  entries.push(second)
  writeEntries(playlist, entries)
  const producer = attribute(target.element, 'producer') ?? ''
  const sorted = readEntries(playlist)
  const indexOf = (element: XmlElement): number => sorted.findIndex(entry => entry.element === element)
  return [
    { index: indexOf(target.element), producer, in: target.in, out: target.out, position: target.position },
    { index: indexOf(second.element), producer, in: second.in, out: second.out, position: second.position },
  ]
}

/** 时间线容器：包住最多轨道的 tractor（Kdenlive 的序列），没有则退回根元素。 */
function sequenceContainer (root: XmlElement): XmlElement {
  let best: XmlElement | undefined
  let bestCount = -1
  for (const tractor of findAll(root, 'tractor')) {
    const count = children(tractor, 'track').length
    const isProject = propertyValue(tractor, 'kdenlive:projectTractor') === '1'
    const score = isProject ? count - 1 : count
    if (score > bestCount) {
      best = tractor
      bestCount = score
    }
  }
  return best ?? root
}

/** 添加转场的参数。 */
export interface AddTransitionInput {
  /** MLT 服务名，例如 `mix`（音频混合）、`qtblend`（合成）、`luma`（叠化）。 */
  readonly mltService: string
  /** 下层轨道号（0 = 背景黑轨）。 */
  readonly aTrack: number
  /** 上层轨道号。 */
  readonly bTrack: number
  /** 起点（帧），默认 0。 */
  readonly in?: number
  /** 终点（帧），默认起点 + 25。 */
  readonly out?: number
  /** Kdenlive 里的转场名（写进 `kdenlive_id`），默认同服务名。 */
  readonly kdenliveId?: string
}

/**
 * 往序列里加一个转场（`transition`）。
 * @param doc - 文档（就地修改）。
 * @param input - 服务名、轨道对与 in/out。
 * @returns 新转场的 id。
 */
export function addTransition (doc: XmlDocument, input: AddTransitionInput): string {
  const service = nonEmptyString(input.mltService, 'mltService')
  const aTrack = finiteNumber(input.aTrack, 'aTrack', { min: 0 })
  const bTrack = finiteNumber(input.bTrack, 'bTrack', { min: 0 })
  if (!Number.isInteger(aTrack) || !Number.isInteger(bTrack)) {
    throw new HarnessError('invalid-input', 'aTrack/bTrack 必须是整数轨道号 / track numbers must be integers')
  }
  if (aTrack === bTrack) {
    throw new HarnessError('invalid-input', '转场必须在两条不同的轨道之间 / a transition needs two different tracks')
  }
  const start = input.in === undefined ? 0 : finiteNumber(input.in, 'in', { min: 0 })
  const end = input.out === undefined ? start + 25 : finiteNumber(input.out, 'out', { min: 0 })
  if (end < start) {
    throw new HarnessError('invalid-input', `out（${String(end)}）不得小于 in（${String(start)}） / out must not precede in`)
  }
  const id = nextId(doc, 'transition')
  // in/out 是元素属性（MLT 读这里），其余参数是 property 子元素。
  const element: XmlElement = {
    kind: 'element',
    name: 'transition',
    attributes: [{ name: 'id', value: id }, { name: 'in', value: String(start) }, { name: 'out', value: String(end) }],
    children: [],
  }
  setProperty(element, 'a_track', String(aTrack))
  setProperty(element, 'b_track', String(bTrack))
  setProperty(element, 'mlt_service', service)
  setProperty(element, 'kdenlive_id', input.kdenliveId === undefined ? service : nonEmptyString(input.kdenliveId, 'kdenliveId'))
  sequenceContainer(doc.root).children.push(element)
  return id
}

/**
 * 设置轨道的静音/隐藏状态（写 `tractor@track@hide`）。
 * @param doc - 文档（就地修改）。
 * @param trackIndex - 轨道序号。
 * @param state - 静音与隐藏；省略的字段保持不变。
 * @returns 轨道的新状态摘要。
 */
export function setTrackState (doc: XmlDocument, trackIndex: number, state: { mute?: boolean; hide?: boolean }): { name: string; muted: boolean; hidden: boolean } {
  const playlist = trackPlaylist(doc, trackIndex)
  const playlistId = attribute(playlist, 'id') ?? ''
  const tractor = wrappingTractor(doc.root, playlistId)
  if (tractor === undefined) {
    throw new HarnessError('not-found', `轨道 ${String(trackIndex)}（${playlistId}）没有包裹它的 tractor，无法设置静音/隐藏 / track has no wrapping tractor`, {
      hint: '在 Kdenlive 里保存一次项目即可补全 track tractor / save once in Kdenlive to normalize the project',
    })
  }
  const current = trackState(tractor)
  const muted = state.mute ?? current.muted
  const hidden = state.hide ?? current.hidden
  const hide = muted && hidden ? 'both' : muted ? 'audio' : hidden ? 'video' : undefined
  for (const track of children(tractor, 'track')) {
    if (hide === undefined) {
      track.attributes = track.attributes.filter(entry => entry.name !== 'hide')
    } else {
      setAttribute(track, 'hide', hide)
    }
  }
  return {
    name: propertyValue(tractor, 'kdenlive:track_name') ?? `Track ${String(trackIndex + 1)}`,
    muted,
    hidden,
  }
}

/**
 * 设置项目视频规格（`<profile>` 的宽高与帧率）。
 * @param doc - 文档（就地修改）。
 * @param spec - 新的宽、高与帧率。
 * @returns 更新后的规格。
 */
export function setProjectProfile (doc: XmlDocument, spec: { width: number; height: number; fps: number }): KdenliveProfile {
  const width = Math.round(finiteNumber(spec.width, 'width', { min: 1, max: 16_384 }))
  const height = Math.round(finiteNumber(spec.height, 'height', { min: 1, max: 16_384 }))
  const fps = finiteNumber(spec.fps, 'fps', { min: 1, max: 1_000 })
  let element = children(doc.root, 'profile')[0]
  if (element === undefined) {
    element = { kind: 'element', name: 'profile', attributes: [], children: [] }
    doc.root.children.unshift(element)
  }
  const gcd = (left: number, right: number): number => (right === 0 ? left : gcd(right, left % right))
  const scaled = Math.round(fps * 1000)
  const divisor = gcd(scaled, 1000)
  setAttribute(element, 'width', String(width))
  setAttribute(element, 'height', String(height))
  setAttribute(element, 'frame_rate_num', String(scaled / divisor))
  setAttribute(element, 'frame_rate_den', String(1000 / divisor))
  setAttribute(element, 'description', `${String(width)}x${String(height)} ${String(fps)} fps`)
  return readProfile(doc.root)
}

/**
 * 列出轨道摘要（序号、名字、类型、静音/隐藏与片段数）。
 * @param doc - 文档。
 */
export function listTracks (doc: XmlDocument): KdenliveTrack[] {
  return [...readProject(doc).tracks]
}

// ── 后端探测、保存与工具 ─────────────────────────────────────

/** 可执行文件探测结果。 */
export interface KdenliveBackend {
  /** `melt` 渲染器是否可用（出片需要它，编辑不需要）。 */
  readonly melt: boolean
  /** Kdenlive 主程序是否可用（可在 GUI 里打开项目）。 */
  readonly kdenlive: boolean
  /** 人读提示：缺什么、怎么装。 */
  readonly hint: string
}

/** 探测选项：测试注入进程执行。 */
export interface DetectBackendOptions {
  readonly run?: typeof runProcess
  readonly timeoutMs?: number
}

/** 渲染器与编辑器的安装建议。 */
const MELT_HINT = '渲染需要 MLT 的 melt：Linux 执行 apt install melt（或 kdenlive 自带），Windows/macOS 安装 Shotcut 或 Kdenlive 后把 melt 所在目录加入 PATH / rendering needs melt from MLT; install Kdenlive or Shotcut and put melt on PATH'

/** 一个可执行文件是否存在：`<exe> --version` 能跑起来即算。 */
async function executablePresent (run: typeof runProcess, executable: string, timeoutMs: number): Promise<boolean> {
  try {
    const result = await run(executable, ['--version'], { timeoutMs })
    return result.code === 0
  } catch {
    // 未找到或无法启动：都算不可用（探测不该抛错）。
    return false
  }
}

/**
 * 探测本机的渲染与编辑后端：`melt`（出片）与 `kdenlive`（主程序）。
 * @param options - 可注入的进程执行与超时。
 * @returns 两个可用性标志与安装提示。
 */
export async function detectBackend (options: DetectBackendOptions = {}): Promise<KdenliveBackend> {
  const run = options.run ?? runProcess
  const timeoutMs = options.timeoutMs ?? 8_000
  const [melt, kdenlive] = await Promise.all([
    executablePresent(run, 'melt', timeoutMs),
    executablePresent(run, 'kdenlive', timeoutMs),
  ])
  const hint = melt
    ? (kdenlive ? 'melt 与 kdenlive 都可用 / melt and kdenlive found' : 'melt 可用，未找到 kdenlive 主程序（仍可渲染）/ melt found; kdenlive not on PATH')
    : MELT_HINT
  return { melt, kdenlive, hint }
}

/** 根目录选项：所有文件操作都被限制在一个目录内。 */
export interface KdenliveToolOptions {
  /** 允许读写的根目录（绝对路径）。 */
  readonly root: string
  /** 注入的后端探测（测试用）；缺省探测本机。 */
  readonly detect?: () => Promise<KdenliveBackend>
  /** 注入的进程执行（测试用）；缺省 {@link runProcess}。 */
  readonly run?: typeof runProcess
  /** 渲染超时（毫秒），默认 10 分钟。 */
  readonly renderTimeoutMs?: number
}

/**
 * 原子保存 XML：先写临时文件再改名，上一份文件留成 `.bak`。
 * @param path - 目标文件。
 * @param text - 完整的 XML 文本。
 */
export async function saveProjectAtomic (path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${String(process.pid)}.tmp`
  await writeFile(temporary, text, 'utf8')
  try {
    await copyFile(path, `${path}.bak`)
  } catch (error) {
    // 目标还不存在：第一次保存没有可备份的旧文件。
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  await rename(temporary, path)
}

const stringOutput = {
  schema: { type: 'string' },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
} as const

/** 把结果渲染成有界的 JSON 文本。 */
function renderJson (value: unknown): string {
  return boundedText(JSON.stringify(value, null, 2) ?? String(value))
}

/** 一个编辑动作：动作名 + 参数。 */
export type KdenliveEditAction =
  | { readonly action: 'add-producer'; readonly resource: string; readonly mltService?: string; readonly in?: number; readonly out?: number }
  | { readonly action: 'append'; readonly track: number; readonly producerId: string; readonly in?: number; readonly out?: number; readonly position?: number }
  | { readonly action: 'remove'; readonly track: number; readonly clip: number }
  | { readonly action: 'split'; readonly track: number; readonly frame: number }
  | { readonly action: 'add-transition'; readonly mltService: string; readonly aTrack: number; readonly bTrack: number; readonly in?: number; readonly out?: number; readonly kdenliveId?: string }
  | { readonly action: 'set-track'; readonly track: number; readonly mute?: boolean; readonly hide?: boolean }
  | { readonly action: 'set-profile'; readonly width: number; readonly height: number; readonly fps: number }

/** 编辑动作名。 */
const EDIT_ACTIONS = ['add-producer', 'append', 'remove', 'split', 'add-transition', 'set-track', 'set-profile'] as const

/** 整数帧号参数（JSON 可能是数字或数字字符串）。 */
function frameArg (args: Record<string, unknown>, field: string, bounds: { min?: number } = {}): number {
  const value = finiteNumber(args[field], field, bounds)
  if (!Number.isInteger(value)) throw new HarnessError('invalid-input', `${field} 必须是整数帧号 / ${field} must be an integer frame`)
  return value
}

/** 可选整数帧号。 */
function optionalFrame (args: Record<string, unknown>, field: string): number | undefined {
  return args[field] === undefined || args[field] === null || args[field] === '' ? undefined : frameArg(args, field, { min: 0 })
}

/** 布尔参数（接受布尔或 true/false 字符串）。 */
function booleanArg (value: unknown, field: string): boolean {
  if (typeof value === 'boolean') return value
  if (value === 'true' || value === 1 || value === '1') return true
  if (value === 'false' || value === 0 || value === '0') return false
  throw new HarnessError('invalid-input', `${field}: 必须是布尔值，收到 ${JSON.stringify(value)}`)
}

/** 把工具参数收窄成一个编辑动作。 */
function parseEditAction (args: Record<string, unknown>): KdenliveEditAction {
  const action = oneOf(args.action, EDIT_ACTIONS, 'action')
  switch (action) {
    case 'add-producer':
      return {
        action,
        resource: nonEmptyString(args.resource, 'resource', { maxLength: 4_000 }),
        ...args.mltService === undefined ? {} : { mltService: nonEmptyString(args.mltService, 'mltService') },
        ...optionalFrame(args, 'in') === undefined ? {} : { in: frameArg(args, 'in', { min: 0 }) },
        ...optionalFrame(args, 'out') === undefined ? {} : { out: frameArg(args, 'out', { min: 0 }) },
      }
    case 'append':
      return {
        action,
        track: frameArg(args, 'track', { min: 0 }),
        producerId: nonEmptyString(args.producerId, 'producerId'),
        ...optionalFrame(args, 'in') === undefined ? {} : { in: frameArg(args, 'in', { min: 0 }) },
        ...optionalFrame(args, 'out') === undefined ? {} : { out: frameArg(args, 'out', { min: 0 }) },
        ...optionalFrame(args, 'position') === undefined ? {} : { position: frameArg(args, 'position', { min: 0 }) },
      }
    case 'remove':
      return { action, track: frameArg(args, 'track', { min: 0 }), clip: frameArg(args, 'clip', { min: 0 }) }
    case 'split':
      return { action, track: frameArg(args, 'track', { min: 0 }), frame: frameArg(args, 'frame', { min: 0 }) }
    case 'add-transition':
      return {
        action,
        mltService: nonEmptyString(args.mltService, 'mltService'),
        aTrack: frameArg(args, 'aTrack', { min: 0 }),
        bTrack: frameArg(args, 'bTrack', { min: 0 }),
        ...optionalFrame(args, 'in') === undefined ? {} : { in: frameArg(args, 'in', { min: 0 }) },
        ...optionalFrame(args, 'out') === undefined ? {} : { out: frameArg(args, 'out', { min: 0 }) },
        ...args.kdenliveId === undefined ? {} : { kdenliveId: nonEmptyString(args.kdenliveId, 'kdenliveId') },
      }
    case 'set-track':
      return {
        action,
        track: frameArg(args, 'track', { min: 0 }),
        ...args.mute === undefined ? {} : { mute: booleanArg(args.mute, 'mute') },
        ...args.hide === undefined ? {} : { hide: booleanArg(args.hide, 'hide') },
      }
    case 'set-profile':
      return {
        action,
        width: frameArg(args, 'width', { min: 1 }),
        height: frameArg(args, 'height', { min: 1 }),
        fps: finiteNumber(args.fps, 'fps', { min: 1, max: 1_000 }),
      }
  }
}

/** 执行一个编辑动作，返回人读的结果。 */
function applyEdit (doc: XmlDocument, edit: KdenliveEditAction): unknown {
  switch (edit.action) {
    case 'add-producer': {
      const id = addProducer(doc, {
        resource: edit.resource,
        ...edit.mltService === undefined ? {} : { mltService: edit.mltService },
        ...edit.in === undefined ? {} : { in: edit.in },
        ...edit.out === undefined ? {} : { out: edit.out },
      })
      return { added: 'producer', id }
    }
    case 'append': {
      const clip = appendToTrack(doc, edit.track, edit.producerId, {
        ...edit.in === undefined ? {} : { in: edit.in },
        ...edit.out === undefined ? {} : { out: edit.out },
        ...edit.position === undefined ? {} : { position: edit.position },
      })
      return { appended: clip, track: edit.track }
    }
    case 'remove':
      return { removed: removeFromTrack(doc, edit.track, edit.clip), track: edit.track }
    case 'split': {
      const [first, second] = splitAt(doc, edit.track, edit.frame)
      return { split: [first, second], track: edit.track }
    }
    case 'add-transition': {
      const id = addTransition(doc, {
        mltService: edit.mltService,
        aTrack: edit.aTrack,
        bTrack: edit.bTrack,
        ...edit.in === undefined ? {} : { in: edit.in },
        ...edit.out === undefined ? {} : { out: edit.out },
        ...edit.kdenliveId === undefined ? {} : { kdenliveId: edit.kdenliveId },
      })
      return { added: 'transition', id }
    }
    case 'set-track':
      return { track: edit.track, ...setTrackState(doc, edit.track, {
        ...edit.mute === undefined ? {} : { mute: edit.mute },
        ...edit.hide === undefined ? {} : { hide: edit.hide },
      }) }
    case 'set-profile':
      return { profile: setProjectProfile(doc, { width: edit.width, height: edit.height, fps: edit.fps }) }
  }
}

/** 允许的渲染视频编码器（agent 给的参数不可信，只放行已知能出片的）。 */
const RENDER_VCODECS = ['libx264', 'libx265', 'libvpx-vp9', 'mpeg4', 'prores_ks', 'ffv1', 'gif'] as const

/** 允许的渲染音频编码器。 */
const RENDER_ACODECS = ['aac', 'libmp3lame', 'libvorbis', 'libopus', 'pcm_s16le', 'flac', 'ac3'] as const

interface KdenToolOptions {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute: (args: Record<string, unknown>, exec: { signal: AbortSignal }) => Promise<string> | string
}

// defineTool 在运行时校验 schema；这个薄封装让每个调用点不必重复写泛型参数。
const tool = defineTool as unknown as (options: KdenToolOptions & { output: typeof stringOutput }) => ToolDefinition

/**
 * 构造 KDEnlive 工具：读项目、改项目（原子保存 + `.bak`）、渲染。
 *
 * 所有文件操作都限制在 `options.root` 内；渲染工具在探测不到 `melt` 时
 * 返回可读的 `app-missing` 错误与安装提示，而不是启动一个注定失败的进程。
 * @param options - 根目录、可注入的探测/进程执行与渲染超时。
 * @returns 可直接 `ctx.tools.register` 的工具定义。
 */
export function kdenliveTools (options: KdenliveToolOptions): ToolDefinition[] {
  const root = options.root
  const detect = options.detect ?? (() => detectBackend(options.run === undefined ? {} : { run: options.run }))
  const run = options.run ?? runProcess
  const renderTimeoutMs = options.renderTimeoutMs ?? 10 * 60_000
  return [
    tool({
      name: 'kdenlive_project',
      description: '读取一个 .kdenlive 项目（MLT XML）：视频规格、素材、轨道（含片段）、转场与总时长。只读，不修改文件。'
        + ' Read a .kdenlive project (MLT XML): profile, producers, tracks with clips, transitions and duration. Read-only.',
      parameters: {
        file: { type: 'string', required: true, description: '项目文件相对路径（在配置的根目录内）/ project file path relative to the configured root' },
      },
      output: stringOutput,
      async execute (args: Record<string, unknown>) {
        const file = insideRoot(args.file, root, 'file')
        const text = await readFile(file, 'utf8')
        const project = readProject(text)
        return renderJson({
          file,
          profile: project.profile,
          duration: project.duration,
          producers: project.producers,
          tracks: project.tracks,
          transitions: project.transitions,
        })
      },
    }),
    tool({
      name: 'kdenlive_edit',
      description: '对 .kdenlive 项目做一个编辑：加素材、往轨道放片段、删片段、按帧切开、加转场、设轨道静音/隐藏、改规格。'
        + ' 保存是原子的，并保留上一份文件为 .bak。action 决定其余参数：'
        + ' add-producer(resource[,mltService,in,out]) / append(track,producerId[,in,out,position]) / remove(track,clip) / split(track,frame) /'
        + ' add-transition(mltService,aTrack,bTrack[,in,out,kdenliveId]) / set-track(track[,mute,hide]) / set-profile(width,height,fps)。'
        + ' Apply one edit to a .kdenlive project; saves atomically and keeps the previous file as .bak.',
      parameters: {
        file: { type: 'string', required: true, description: '项目文件相对路径 / project file path relative to the root' },
        action: { type: 'string', enum: [...EDIT_ACTIONS], required: true, description: '编辑动作 / edit action' },
        patch: { type: 'json', description: '动作参数的 JSON 对象（见描述）/ action arguments as a JSON object' },
      },
      output: stringOutput,
      async execute (args: Record<string, unknown>) {
        const file = insideRoot(args.file, root, 'file')
        const patch = jsonObject(args.patch, 'patch')
        const edit = parseEditAction({ action: args.action, ...patch })
        const text = await readFile(file, 'utf8')
        const doc = parseXml(text)
        const result = applyEdit(doc, edit)
        await saveProjectAtomic(file, serializeXml(doc))
        return renderJson({ file, action: edit.action, result })
      },
    }),
    tool({
      name: 'kdenlive_render',
      description: '用 melt 把 .kdenlive 项目渲染成视频文件（需要安装 MLT 的 melt）。参数是数组传参、不经 shell。'
        + ' Render a .kdenlive project with melt (requires MLT). Arguments are passed as an array, never through a shell.',
      parameters: {
        file: { type: 'string', required: true, description: '项目文件相对路径 / project file relative to the root' },
        output: { type: 'string', required: true, description: '输出文件相对路径（例如 out/final.mp4）/ output file relative to the root' },
        vcodec: { type: 'string', enum: [...RENDER_VCODECS], description: '视频编码器，默认 libx264 / video codec' },
        acodec: { type: 'string', enum: [...RENDER_ACODECS], description: '音频编码器，默认 aac / audio codec' },
      },
      output: stringOutput,
      async execute (args: Record<string, unknown>, exec) {
        const file = insideRoot(args.file, root, 'file')
        const output = insideRoot(args.output, root, 'output')
        const vcodec = args.vcodec === undefined ? 'libx264' : oneOf(args.vcodec, RENDER_VCODECS, 'vcodec')
        const acodec = args.acodec === undefined ? 'aac' : oneOf(args.acodec, RENDER_ACODECS, 'acodec')
        const backend = await detect()
        if (!backend.melt) {
          throw new HarnessError('app-missing', '找不到 melt，无法渲染项目 / melt not found, cannot render', { hint: backend.hint })
        }
        // 只为确认项目存在且可读；melt 自己再解析一次。
        await readFile(file, 'utf8')
        await mkdir(dirname(output), { recursive: true })
        const result = await run('melt', [file, '-consumer', `avformat:${output}`, `vcodec=${vcodec}`, `acodec=${acodec}`], {
          signal: exec.signal,
          timeoutMs: renderTimeoutMs,
        })
        if (result.code !== 0) {
          const detail = boundedText((result.stderr || result.stdout).trim(), 1_200)
          throw new HarnessError('backend-failed', `melt 渲染失败（退出码 ${String(result.code)}）/ melt failed with exit code ${String(result.code)}: ${detail}`, {
            hint: '先用 kdenlive_project 检查项目里的素材路径是否存在 / check that the project\'s media paths exist',
          })
        }
        return renderJson({ file, output, vcodec, acodec, log: boundedText(result.stderr.trim(), 600) })
      },
    }),
  ]
}
