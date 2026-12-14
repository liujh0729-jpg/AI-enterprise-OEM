/** Axure `.rp` → 规范原型文档。只读导入，不回写 .rp。 */
import { createHash, randomUUID } from 'node:crypto'
import { basename, extname } from 'node:path'
import { readRp } from './rp/vendor/rp-read.js'

import {
  PROTOTYPE_LIMITS,
  PrototypeError,
  type ImportIssue,
  type ImportReport,
  type PrototypeAction,
  type PrototypeDoc,
  type PrototypeInteraction,
  type PrototypeNode,
  type PrototypePage,
  type PrototypeVariable,
} from './types.ts'
import { nowIso } from './validate.ts'

export interface RpAssetBytes {
  sha256: string
  ext: 'png' | 'jpg'
  bytes: Uint8Array
}

export interface RpImportResult {
  doc: PrototypeDoc
  assets: Map<string, RpAssetBytes>
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPG = [0xff, 0xd8, 0xff]
const SEP = '\u0000'
const TEXT_ALIGNS = ['left', 'center', 'right', 'justify'] as const
const TEXT_VERTICAL_ALIGNS = ['top', 'middle', 'bottom'] as const

// vendor 的 .rp 解析器没有随包发布类型声明，只保证「是个对象」；这里按使用面逐层收窄到 string/number/数组。
type RpRecord = Record<string, unknown>

function asRecord(value: unknown): RpRecord {
  return typeof value === 'object' && value !== null ? value as RpRecord : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value as unknown[] : []
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** 数字/字符串这类标量直接转文本；其它值不参与 id 拼接。 */
function scalarOf(value: unknown): string {
  return typeof value === 'number' || typeof value === 'string' ? String(value) : ''
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  if (typeof value !== 'string') return undefined
  for (const item of allowed) if (item === value) return item
  return undefined
}

function idOf(value: unknown, fallback: string): string {
  const text = typeof value === 'string' ? value : ''
  const clean = text.replace(/[^a-zA-Z0-9_-]/gu, '').slice(0, 80)
  return clean || fallback
}

function color(value: unknown): string | undefined {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/u.test(value) ? value : undefined
}

function isPng(bytes: Uint8Array): boolean {
  return bytes.length > PNG.length && PNG.every((byte, index) => bytes[index] === byte)
}

function isJpg(bytes: Uint8Array): boolean {
  return bytes.length > JPG.length && JPG.every((byte, index) => bytes[index] === byte)
}

class AssetCollector {
  readonly assets = new Map<string, RpAssetBytes>()
  private readonly base64: RpRecord

  constructor(base64: unknown) {
    this.base64 = asRecord(base64)
  }

  add(key: unknown): { id?: string; error?: string } {
    if (typeof key !== 'string' || !key) return { error: '图片数据缺失' }
    const encoded = this.base64[key]
    if (!encoded) return { error: `资源包中找不到图片 ${key}` }
    if (typeof encoded !== 'string') return { error: `图片 ${key} 不是合法 base64` }
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(Buffer.from(encoded, 'base64'))
    } catch {
      return { error: `图片 ${key} 不是合法 base64` }
    }
    if (bytes.byteLength > PROTOTYPE_LIMITS.assetBytes) return { error: `图片 ${key} 超过 24MB` }
    const ext = isPng(bytes) ? 'png' : isJpg(bytes) ? 'jpg' : undefined
    if (!ext) return { error: `图片 ${key} 不是 PNG/JPEG` }
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const id = `${sha256}.${ext}`
    if (!this.assets.has(id)) this.assets.set(id, { sha256, ext, bytes })
    return { id }
  }
}

interface ImportContext {
  pageName: string
  report: ImportReport
  collector: AssetCollector
  childrenAt(prefix: string[]): RpRecord[]
  seen: Set<string>
}

function issue(ctx: ImportContext, kind: string, detail?: string, nodeId?: string): void {
  const key = `${ctx.pageName}|${nodeId ?? ''}|${kind}|${detail ?? ''}`
  if (ctx.seen.has(key)) return
  ctx.seen.add(key)
  const entry: ImportIssue = { page: ctx.pageName, kind, ...(nodeId ? { nodeId } : {}), ...(detail ? { detail } : {}) }
  ctx.report.unsupported.push(entry)
}

function eventName(value: string): string {
  const stripped = value.replace(/^On/u, '')
  const map: Record<string, string> = {
    Click: 'click',
    Load: 'load',
    Change: 'change',
    MouseEnter: 'mouseenter',
    MouseLeave: 'mouseleave',
    MouseDown: 'mousedown',
    MouseUp: 'mouseup',
    DoubleClick: 'dblclick',
    KeyDown: 'keydown',
    KeyUp: 'keyup',
    Focus: 'focus',
    Blur: 'blur',
    TextChange: 'input',
    SelectChange: 'change',
    PanelStateChange: 'panelstatechange',
  }
  return map[stripped] ?? stripped.toLowerCase()
}

function urlFrom(rp1: Record<string, unknown>, human: string): string | undefined {
  for (const key of ['url', 'href', 'link', 'target']) {
    const value = rp1[key]
    if (typeof value === 'string' && /^(https?:|mailto:)/u.test(value)) return value
  }
  const found = human.match(/(?:https?:\/\/|mailto:)[^\s（）()]+/u)
  return found?.[0]
}

function mapAction(action: RpRecord): PrototypeAction {
  const rp1 = asRecord(action.rp1)
  const human = textOf(action.human)
  const type = textOf(action.type)
  const className = textOf(action.className)
  if (type === 'set-panel-state') {
    const target = textOf(rp1.target)
    const mode = textOf(rp1.mode) || textOf(rp1.state) || 'next'
    if (target) return { type: 'setPanelState', panelId: target, stateId: mode }
    return { type: 'unknown', nativeType: 'set-panel-state', detail: human }
  }
  if (type === 'link' || className.includes('LinkWindow')) {
    const url = urlFrom(rp1, human)
    if (url) {
      const target = human.includes('新窗口') || rp1.target === 'new' ? '_blank' as const : undefined
      return { type: 'openLink', url, ...(target ? { target } : {}) }
    }
    const page = human.match(/打开页面「([^」]+)」/u) ?? human.match(/Open page\s+"([^"]+)"/u)
    if (page?.[1]) return { type: 'navigate', pageId: page[1].replace(/\.html$/iu, '').trim() }
    return { type: 'unknown', nativeType: className || 'link', detail: human }
  }
  if (/^(show|hide|toggle)$/u.test(type) || /(ShowHide|Toggle|ShowWidget|HideWidget)/u.test(className)) {
    const target = textOf(rp1.target)
    if (target) {
      const kind = type === 'hide' ? 'hide' : type === 'toggle' ? 'toggle' : 'show'
      return { type: kind, targetIds: [target] }
    }
    return { type: 'unknown', nativeType: className || type, detail: human }
  }
  return { type: 'unknown', nativeType: className || type || 'action', detail: human.slice(0, 200) }
}

function mapInteractions(list: unknown): PrototypeInteraction[] | undefined {
  const interactions = asArray(list)
  if (!interactions.length) return undefined
  const out: PrototypeInteraction[] = []
  for (const raw of interactions) {
    const interaction = asRecord(raw)
    const event = interaction.event
    if (typeof event !== 'string') continue
    const cases = asArray(interaction.cases).map((rawCase) => {
      const entry = asRecord(rawCase)
      return {
        id: randomUUID(),
        ...(entry.hasCondition ? { condition: typeof entry.conditionHash === 'string' ? entry.conditionHash : '条件' } : {}),
        actions: asArray(entry.actions).map(item => mapAction(asRecord(item))),
      }
    })
    if (!cases.length) continue
    out.push({ id: randomUUID(), event: eventName(event), cases })
  }
  return out.length ? out : undefined
}

function firstNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function widgetType(widget: RpRecord): string {
  return textOf(widget.type) || textOf(widget.className).replace(/^Axure:(DiagramObject:)?/u, '')
}

function panelOf(widget: RpRecord, prefix: string[], ctx: ImportContext): Pick<PrototypeNode, 'states' | 'activeStateId'> {
  const declared = asArray(widget.panel)
  const owner = textOf(widget.name) || `#${scalarOf(widget.id)}`
  const seen = new Set<string>()
  const states = (declared.length ? declared : [{ name: 'State 1' }]).map((rawState, index) => {
    const state = asRecord(rawState)
    const name = textOf(state.name) || `状态 ${index + 1}`
    let id = idOf(state.guid, randomUUID())
    while (seen.has(id)) id = randomUUID()
    seen.add(id)
    const childPrefix = [...prefix, `${owner}(${name})`]
    const nodes = ctx.childrenAt(childPrefix)
      .map(child => widgetNode(child, childPrefix, ctx))
      .filter((node): node is PrototypeNode => Boolean(node))
    return { id, name, nodes }
  })
  return { states, activeStateId: states[0]?.id ?? randomUUID() }
}

function widgetNode(widget: RpRecord, prefix: string[], ctx: ImportContext): PrototypeNode | null {
  const type = widgetType(widget)
  const className = textOf(widget.className)
  if (type === 'Layer' || className.endsWith(':Layer')) {
    issue(ctx, 'group-flattened', '分组已扁平化，子控件保持原坐标')
    return null
  }
  const layout = asRecord(widget.nativeLayout)
  const x = firstNumber(layout.x, widget.x, 0) ?? 0
  const y = firstNumber(layout.y, widget.y, 0) ?? 0
  const w = Math.max(1, firstNumber(layout.w, widget.w, 10) ?? 10)
  const h = Math.max(1, firstNumber(layout.h, widget.h, 10) ?? 10)
  const node: PrototypeNode = {
    id: idOf(widget.guid, `node-${scalarOf(widget.id)}-${randomUUID().slice(0, 8)}`),
    type: 'rect',
    x,
    y,
    w,
    h,
    native: { axureType: type, className: widget.className },
  }
  const nodeName = textOf(widget.name)
  if (nodeName) node.name = nodeName.slice(0, 200)
  const fill = color(layout.fill)
  const stroke = color(layout.stroke)
  const style: PrototypeNode['style'] = {}
  if (fill) style.fill = fill
  if (stroke) style.stroke = stroke
  const strokeWidth = firstNumber(layout.strokeWidth)
  if (strokeWidth !== undefined) style.strokeWidth = Math.max(0, Math.min(100, strokeWidth))
  const radius = firstNumber(layout.radius)
  if (radius !== undefined && radius > 0) style.radius = Math.min(1_000, radius)
  for (const side of ['borderTop', 'borderRight', 'borderBottom', 'borderLeft'] as const) {
    if (layout[side] === true) style[side] = true
  }
  if (Object.keys(style).length) node.style = style
  const opacity = firstNumber(layout.opacity)
  if (opacity !== undefined) node.opacity = Math.max(0, Math.min(1, opacity > 1 ? opacity / 100 : opacity))
  const rotation = firstNumber(layout.rotation)
  if (rotation !== undefined && rotation !== 0) node.rotation = rotation
  if (layout.visible === false) node.hidden = true
  const textStyle: PrototypeNode['textStyle'] = {}
  const fontFamily = textOf(layout.fontFamily)
  if (fontFamily) textStyle.fontFamily = fontFamily.slice(0, 120)
  const fontSize = firstNumber(layout.fontSize)
  if (fontSize !== undefined && fontSize > 0) textStyle.fontSize = Math.min(400, fontSize)
  const fontWeight = firstNumber(layout.fontWeight)
  if (fontWeight !== undefined && fontWeight > 0) textStyle.fontWeight = Math.max(100, Math.min(900, Math.round(fontWeight)))
  if (layout.italic === true) textStyle.italic = true
  if (layout.underline === true) textStyle.underline = true
  if (layout.strikethrough === true) textStyle.strikethrough = true
  const textColor = color(layout.color)
  if (textColor) textStyle.color = textColor
  const align = oneOf(layout.textAlign, TEXT_ALIGNS)
  if (align) textStyle.align = align
  const verticalAlign = oneOf(layout.textVerticalAlign, TEXT_VERTICAL_ALIGNS)
  if (verticalAlign) textStyle.verticalAlign = verticalAlign
  if (Object.keys(textStyle).length) node.textStyle = textStyle
  const text = textOf(typeof layout.text === 'string' ? layout.text : widget.text)
  if (text) node.text = text.slice(0, PROTOTYPE_LIMITS.text)
  for (const limit of asArray(layout.limits)) {
    if (typeof limit === 'string') issue(ctx, 'limit', limit, node.id)
  }
  if (className.endsWith(':ImageBox') || type === 'ImageBox') {
    node.type = 'image'
    const asset = ctx.collector.add(layout.image)
    if (asset.id) node.assetId = asset.id
    else issue(ctx, 'image-missing', asset.error ?? '图片未能导出', node.id)
  } else if (className.endsWith(':DynamicPanel') || type === 'DynamicPanel') {
    node.type = 'panel'
    node.clip = true
    Object.assign(node, panelOf(widget, prefix, ctx))
  } else if (className.endsWith(':TextBox') || type === 'TextBox') {
    node.type = 'input'
    node.inputType = 'text'
    if (typeof node.text === 'string') {
      node.value = node.text
      delete node.text
    }
  } else if (className.endsWith(':TextArea') || type === 'TextArea') {
    node.type = 'input'
    node.inputType = 'textarea'
    if (typeof node.text === 'string') {
      node.value = node.text
      delete node.text
    }
  } else if (className.endsWith(':ComboBox') || type === 'ComboBox' || className.endsWith(':ListBox') || type === 'ListBox') {
    node.type = 'input'
    node.inputType = 'select'
    node.options = asArray(layout.options).map((rawOption) => {
      const option = asRecord(rawOption)
      const label = textOf(option.text)
      return {
        label,
        value: label,
        ...(option.selected ? { selected: true } : {}),
      }
    })
    if (layout.multiple === true) node.multiple = true
  } else if (className.endsWith(':Checkbox') || type === 'Checkbox') {
    node.type = 'input'
    node.inputType = 'checkbox'
    node.checked = false
  } else if (className.endsWith(':RadioButton') || type === 'RadioButton') {
    node.type = 'input'
    node.inputType = 'radio'
    node.checked = false
  } else if (className.endsWith(':Connector') || type === 'Connector') {
    node.type = 'line'
    node.x1 = x
    node.y1 = y
    node.x2 = x + w
    node.y2 = y + h
    issue(ctx, 'connector-approximated', '连接线按外接框对角线近似', node.id)
  } else if (type === 'Table' || className.endsWith(':Table')) {
    node.type = 'table'
    node.rows = [[{ text }]]
    issue(ctx, 'table-simplified', '表格按单格简化，行列与合并信息未导入', node.id)
  } else if (type === 'InlineFrame' || className.endsWith(':InlineFrame')) {
    node.type = 'frame'
    issue(ctx, 'inline-frame', '内嵌框架保留占位，不加载远程页面', node.id)
  } else if (type === 'Repeater' || className === 'Axure:Repeater') {
    node.type = 'rect'
    node.name = node.name ?? '中继器'
    issue(ctx, 'repeater-flattened', '中继器未展开，仅保留占位', node.id)
  } else if (type === 'ReferenceDiagramObject' || className.endsWith(':ReferenceDiagramObject')) {
    node.type = 'rect'
    node.name = node.name ?? '母版实例'
    issue(ctx, 'master-instance', '母版实例未展开，仅保留占位', node.id)
  } else if (type === 'Hyperlink' || className.endsWith(':Hyperlink')) {
    node.type = 'hotspot'
  }
  const interactions = mapInteractions(widget.interactions)
  if (interactions) node.interactions = interactions
  return node
}

function orderWidgets(page: RpRecord): RpRecord[] {
  const widgets = asArray(page.widgets).map(item => asRecord(item))
  const byId = new Map<unknown, RpRecord>(widgets.map(widget => [widget.id, widget]))
  const ordered: RpRecord[] = []
  const used = new Set<unknown>()
  for (const id of asArray(page.diagramObjects)) {
    const widget = byId.get(id)
    if (widget && !used.has(id)) {
      ordered.push(widget)
      used.add(id)
    }
  }
  for (const widget of widgets) {
    if (!used.has(widget.id)) ordered.push(widget)
  }
  return ordered
}

function collectBounds(nodes: PrototypeNode[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = 0, minY = 0, maxX = 0, maxY = 0
  const visit = (node: PrototypeNode): void => {
    const xs = [node.x, node.x1, node.x2].filter((value): value is number => Number.isFinite(value))
    const ys = [node.y, node.y1, node.y2].filter((value): value is number => Number.isFinite(value))
    const left = Math.min(...xs, node.x)
    const top = Math.min(...ys, node.y)
    const right = Math.max(node.x + node.w, node.x2 ?? Number.NEGATIVE_INFINITY)
    const bottom = Math.max(node.y + node.h, node.y2 ?? Number.NEGATIVE_INFINITY)
    minX = Math.min(minX, left)
    minY = Math.min(minY, top)
    maxX = Math.max(maxX, right)
    maxY = Math.max(maxY, bottom)
    for (const child of node.children ?? []) visit(child)
    for (const state of node.states ?? []) for (const child of state.nodes) visit(child)
  }
  for (const node of nodes) visit(node)
  return { minX, minY, maxX, maxY }
}

function shiftNode(node: PrototypeNode, dx: number, dy: number): void {
  node.x += dx
  node.y += dy
  if (node.x1 !== undefined) node.x1 += dx
  if (node.y1 !== undefined) node.y1 += dy
  if (node.x2 !== undefined) node.x2 += dx
  if (node.y2 !== undefined) node.y2 += dy
  for (const child of node.children ?? []) shiftNode(child, dx, dy)
  for (const state of node.states ?? []) for (const child of state.nodes) shiftNode(child, dx, dy)
}

function pageOf(page: RpRecord, index: number, ctx: ImportContext): PrototypePage {
  const widgets = orderWidgets(page)
  const nodes = widgets
    .map(widget => widgetNode(widget, [], ctx))
    .filter((node): node is PrototypeNode => Boolean(node))
  const bounds = collectBounds(nodes)
  const dx = bounds.minX < 0 ? -bounds.minX : 0
  const dy = bounds.minY < 0 ? -bounds.minY : 0
  if (dx || dy) for (const node of nodes) shiftNode(node, dx, dy)
  const width = nodes.length ? Math.max(320, Math.ceil(bounds.maxX + dx)) : 1440
  const height = nodes.length ? Math.max(240, Math.ceil(bounds.maxY + dy)) : 900
  const result: PrototypePage = {
    id: idOf(page.guid, `page-${index}-${randomUUID().slice(0, 8)}`),
    name: textOf(page.name) || `页面 ${index + 1}`,
    width,
    height,
    background: '#FFFFFF',
    nodes,
  }
  const folder = asArray(page.folder).filter((item): item is string => typeof item === 'string')
  if (folder.length) result.folder = folder
  const interactions = mapInteractions(page.interactions)
  if (interactions) result.interactions = interactions
  return result
}

function resolvePage(page: PrototypePage, pageNames: Map<string, string>): void {
  const pageNamesLower = new Map([...pageNames].map(([name, id]) => [name.toLowerCase(), id]))
  const byName = new Map<string, PrototypeNode>()
  const panelsByName = new Map<string, PrototypeNode>()
  const walk = (nodes: PrototypeNode[]): void => {
    for (const node of nodes) {
      if (node.name) {
        if (!byName.has(node.name)) byName.set(node.name, node)
        if (node.type === 'panel' && !panelsByName.has(node.name)) panelsByName.set(node.name, node)
      }
      if (node.children) walk(node.children)
      for (const state of node.states ?? []) walk(state.nodes)
    }
  }
  walk(page.nodes)
  const interactions = [...(page.interactions ?? [])]
  const collect = (nodes: PrototypeNode[]): void => {
    for (const node of nodes) {
      if (node.interactions) interactions.push(...node.interactions)
      if (node.children) collect(node.children)
      for (const state of node.states ?? []) collect(state.nodes)
    }
  }
  collect(page.nodes)
  for (const interaction of interactions) {
    for (const entry of interaction.cases) {
      for (const action of entry.actions) {
        if (action.type === 'setPanelState' && action.panelId) {
          const panel = panelsByName.get(action.panelId)
          if (panel) {
            action.panelId = panel.id
            if (action.stateId && panel.states) {
              const state = panel.states.find(item => item.name === action.stateId || item.id === action.stateId)
              if (state) action.stateId = state.id
            }
          } else {
            action.type = 'unknown'
            action.nativeType = 'setPanelState'
            action.detail = `找不到面板：${action.panelId}`
          }
        } else if ((action.type === 'show' || action.type === 'hide' || action.type === 'toggle') && action.targetIds?.length) {
          const ids = action.targetIds.map(name => byName.get(name)?.id).filter((id): id is string => Boolean(id))
          if (ids.length) action.targetIds = ids
          else {
            action.type = 'unknown'
            action.detail = `找不到目标：${action.targetIds.join('、')}`
          }
        } else if (action.type === 'navigate' && action.pageId) {
          const id = pageNames.get(action.pageId) ?? pageNamesLower.get(action.pageId.toLowerCase())
          if (id) action.pageId = id
          else {
            action.type = 'unknown'
            action.detail = `找不到页面：${action.pageId}`
          }
        }
      }
    }
  }
}

function countInteractions(pages: PrototypePage[]): number {
  let count = pages.reduce((total, page) => total + (page.interactions?.length ?? 0), 0)
  const walk = (nodes: PrototypeNode[]): void => {
    for (const node of nodes) {
      count += node.interactions?.length ?? 0
      if (node.children) walk(node.children)
      for (const state of node.states ?? []) walk(state.nodes)
    }
  }
  for (const page of pages) walk(page.nodes)
  return count
}

function countNodes(pages: PrototypePage[]): number {
  let count = 0
  const walk = (nodes: PrototypeNode[]): void => {
    for (const node of nodes) {
      count += 1
      if (node.children) walk(node.children)
      for (const state of node.states ?? []) walk(state.nodes)
    }
  }
  for (const page of pages) walk(page.nodes)
  return count
}

function countPanels(pages: PrototypePage[]): { panels: number; states: number } {
  let panels = 0, states = 0
  const walk = (nodes: PrototypeNode[]): void => {
    for (const node of nodes) {
      if (node.type === 'panel') {
        panels += 1
        states += node.states?.length ?? 0
      }
      if (node.children) walk(node.children)
      for (const state of node.states ?? []) walk(state.nodes)
    }
  }
  for (const page of pages) walk(page.nodes)
  return { panels, states }
}

export function importAxureRp(bytes: Uint8Array, fileName: string): RpImportResult {
  if (!bytes.byteLength) throw new PrototypeError('empty_file', '文件为空', 'import')
  if (bytes.byteLength > PROTOTYPE_LIMITS.fileBytes) throw new PrototypeError('file_too_large', '文件超过 200MB', 'import')
  let rp: RpRecord
  try {
    rp = asRecord(readRp(Buffer.from(bytes), { includeLayout: true, includeMasterWidgets: true }))
  } catch (error) {
    throw new PrototypeError('rp_parse_failed', `无法读取 .rp：${error instanceof Error ? error.message : String(error)}`, 'import')
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const now = nowIso()
  const axureVersion = typeof rp.version === 'number' ? rp.version : 0
  const problems = asArray(rp.problems).map(item => asRecord(item))
  const report: ImportReport = {
    source: { fileName, sha256, bytes: bytes.byteLength, axureVersion },
    counts: { pages: 0, masters: 0, widgets: 0, panels: 0, panelStates: 0, interactions: 0, images: 0 },
    unsupported: [],
    warnings: problems.map(problem => textOf(problem.message)).slice(0, 50),
    createdAt: now,
  }
  if (problems.length > 50) report.warnings.push(`另有 ${problems.length - 50} 条解析提示未列出`)
  const collector = new AssetCollector(asRecord(rp.nativeLayout).assets)
  const contained = new Map<string, RpRecord[]>()
  for (const item of asArray(rp.containedWidgets)) {
    const widget = asRecord(item)
    const key = asArray(widget.container).join(SEP)
    const list = contained.get(key)
    if (list) list.push(widget)
    else contained.set(key, [widget])
  }
  const seen = new Set<string>()
  const pages: PrototypePage[] = []
  const pageIds = new Set<string>()
  const pageNames = new Map<string, string>()
  const rpPages = asArray(rp.pages)
  for (let index = 0; index < rpPages.length; index += 1) {
    const sourcePage = asRecord(rpPages[index])
    const ctx: ImportContext = {
      pageName: textOf(sourcePage.name) || `页面 ${index + 1}`,
      report,
      collector,
      childrenAt: prefix => contained.get(prefix.join(SEP)) ?? [],
      seen,
    }
    const page = pageOf(sourcePage, index, ctx)
    while (pageIds.has(page.id)) page.id = randomUUID()
    pageIds.add(page.id)
    if (!pageNames.has(page.name)) pageNames.set(page.name, page.id)
    pages.push(page)
  }
  for (const page of pages) resolvePage(page, pageNames)
  const panelCounts = countPanels(pages)
  const variables: PrototypeVariable[] = asArray(rp.globalVariables).map((item) => {
    const variable = asRecord(item)
    return {
      id: randomUUID(),
      name: textOf(variable.name).slice(0, 200),
      value: typeof variable.value === 'string' ? variable.value.slice(0, 10_000) : '',
    }
  })
  const records = asArray(rp.records).map(item => asRecord(item))
  if (records.some(record => record.className === 'Axure:Annotation')) {
    report.unsupported.push({ kind: 'annotation', detail: '备注/注释未纳入 v1 导入' })
  }
  if (report.unsupported.length > 500) {
    report.warnings.push('不支持项超过 500 条，仅保留前 500 条')
    report.unsupported = report.unsupported.slice(0, 500)
  }
  const assets: PrototypeDoc['assets'] = {}
  for (const [id, asset] of collector.assets) {
    assets[id] = { sha256: asset.sha256, ext: asset.ext, bytes: asset.bytes.byteLength }
  }
  const nodeCount = countNodes(pages)
  const widgetCount = asRecord(rp.counts).widgets
  report.counts = {
    pages: pages.length,
    masters: asArray(asRecord(rp.sitemap).masters).length,
    widgets: typeof widgetCount === 'number' ? widgetCount : nodeCount,
    panels: panelCounts.panels,
    panelStates: panelCounts.states,
    interactions: countInteractions(pages),
    images: collector.assets.size,
  }
  const title = basename(fileName, extname(fileName)).slice(0, PROTOTYPE_LIMITS.title) || 'Axure 原型'
  const canvasWidth = Math.max(320, ...pages.map(page => page.width))
  const canvasHeight = Math.max(240, ...pages.map(page => page.height))
  const doc: PrototypeDoc = {
    version: 1,
    id: randomUUID(),
    title,
    revision: 1,
    canvas: { width: canvasWidth, height: canvasHeight, background: '#FFFFFF' },
    pages,
    assets,
    source: {
      kind: 'rp',
      fileName,
      sha256,
      axureVersion,
      bytes: bytes.byteLength,
      importedAt: now,
    },
    importReport: report,
    createdAt: now,
    updatedAt: now,
  }
  if (variables.length) doc.variables = variables
  return { doc, assets: collector.assets }
}

