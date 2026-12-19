/**
 * 合成器节点图的纯函数模型：节点类型与默认参数、节点/连线增删、单输入约束、
 * 拓扑排序、依赖遍历、网格吸附移动、序列化、选中与框选命中，以及画布几何。
 *
 * 不含 React、不读写外部状态；画布、编辑器与属性面板都只是这些函数的视图。
 */

import type { StageCompositor, StageCompositorLink, StageCompositorNode } from '../../../contract/stage.ts'

/* ── 节点类型定义 ─────────────────────────────────────────── */

/** 参数值：契约里节点参数的取值联合。 */
export type ParamValue = number | string | boolean

/** 插槽的数据类型，只用于配色与校验提示。 */
export type SocketKind = 'image' | 'mask' | 'color'

/** 一个输入/输出插槽。 */
export interface SocketDef {
  readonly id: string
  readonly label: string
  readonly kind: SocketKind
}

/** 参数编辑器的形态，对应 blender-ui 的控件。 */
export type ParamKind = 'number' | 'slider' | 'color' | 'toggle' | 'select'

/** 一个可编辑参数。 */
export interface ParamDef {
  readonly key: string
  readonly label: string
  readonly kind: ParamKind
  readonly default: ParamValue
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly options?: readonly { readonly value: string; readonly label: string }[]
}

/** 一种节点类型的静态定义。 */
export interface NodeTypeDef {
  readonly type: string
  readonly label: string
  readonly category: string
  readonly inputs: readonly SocketDef[]
  readonly outputs: readonly SocketDef[]
  readonly params: readonly ParamDef[]
}

const IMAGE_IN: SocketDef = { id: 'image', label: '图像', kind: 'image' }
const IMAGE_OUT: SocketDef = { id: 'image', label: '图像', kind: 'image' }

/** 工具栏顺序即此列表顺序。 */
export const NODE_TYPE_LIST: readonly NodeTypeDef[] = [
  {
    type: 'render-layers',
    label: '渲染层',
    category: '输入',
    inputs: [],
    outputs: [IMAGE_OUT, { id: 'alpha', label: '透明度', kind: 'mask' }],
    params: [
      { key: 'frame', label: '帧', kind: 'number', default: 1, min: 1, max: 100000, step: 1 },
      { key: 'transparent', label: '透明背景', kind: 'toggle', default: true },
    ],
  },
  {
    type: 'color-balance',
    label: '调色',
    category: '颜色',
    inputs: [IMAGE_IN],
    outputs: [IMAGE_OUT],
    params: [
      { key: 'shadows', label: '阴影', kind: 'color', default: '#808080' },
      { key: 'midtones', label: '中间调', kind: 'color', default: '#808080' },
      { key: 'highlights', label: '高光', kind: 'color', default: '#808080' },
      { key: 'preserveLuminosity', label: '保持亮度', kind: 'toggle', default: false },
      { key: 'exposure', label: '曝光', kind: 'slider', default: 1, min: 0, max: 4, step: 0.01 },
    ],
  },
  {
    type: 'mask',
    label: '遮罩',
    category: '输入',
    inputs: [IMAGE_IN],
    outputs: [{ id: 'mask', label: '遮罩', kind: 'mask' }],
    params: [
      {
        key: 'shape', label: '形状', kind: 'select', default: 'ellipse',
        options: [{ value: 'ellipse', label: '椭圆' }, { value: 'rectangle', label: '矩形' }, { value: 'gradient', label: '渐变' }],
      },
      { key: 'feather', label: '羽化', kind: 'slider', default: 0.1, min: 0, max: 1, step: 0.01 },
      { key: 'invert', label: '反转', kind: 'toggle', default: false },
    ],
  },
  {
    type: 'mix',
    label: '混合',
    category: '颜色',
    inputs: [{ id: 'background', label: '底层', kind: 'image' }, { id: 'foreground', label: '上层', kind: 'image' }, { id: 'mask', label: '遮罩', kind: 'mask' }],
    outputs: [IMAGE_OUT],
    params: [
      {
        key: 'blend', label: '模式', kind: 'select', default: 'mix',
        options: [
          { value: 'mix', label: '混合' }, { value: 'multiply', label: '正片叠底' }, { value: 'screen', label: '滤色' },
          { value: 'overlay', label: '叠加' }, { value: 'add', label: '相加' },
        ],
      },
      { key: 'factor', label: '系数', kind: 'slider', default: 0.5, min: 0, max: 1, step: 0.01 },
      { key: 'clamp', label: '限制结果', kind: 'toggle', default: true },
    ],
  },
  {
    type: 'blur',
    label: '滤镜 Blur',
    category: '滤镜',
    inputs: [IMAGE_IN],
    outputs: [IMAGE_OUT],
    params: [
      { key: 'radius', label: '半径', kind: 'number', default: 4, min: 0, max: 64, step: 1 },
      { key: 'quality', label: '质量', kind: 'select', default: 'medium', options: [{ value: 'fast', label: '快速' }, { value: 'medium', label: '中' }, { value: 'high', label: '高' }] },
    ],
  },
  {
    type: 'composite',
    label: '输出',
    category: '输出',
    inputs: [IMAGE_IN],
    outputs: [],
    params: [
      { key: 'format', label: '格式', kind: 'select', default: 'png', options: [{ value: 'png', label: 'PNG' }, { value: 'jpeg', label: 'JPEG' }, { value: 'webp', label: 'WebP' }] },
      { key: 'quality', label: '质量', kind: 'slider', default: 0.9, min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    type: 'viewer',
    label: '查看器',
    category: '输出',
    inputs: [IMAGE_IN],
    outputs: [],
    params: [
      { key: 'channel', label: '通道', kind: 'select', default: 'rgba', options: [{ value: 'rgba', label: 'RGBA' }, { value: 'rgb', label: 'RGB' }, { value: 'alpha', label: 'Alpha' }] },
      { key: 'exposure', label: '曝光', kind: 'slider', default: 0, min: -4, max: 4, step: 0.01 },
    ],
  },
]

const NODE_TYPES: ReadonlyMap<string, NodeTypeDef> = new Map(NODE_TYPE_LIST.map(definition => [definition.type, definition]))

/** 按类型名取定义；未知类型返回 undefined。 */
export function nodeTypeOf (type: string): NodeTypeDef | undefined {
  return NODE_TYPES.get(type)
}

/** 一种节点类型的默认参数（未知类型为空对象）。 */
export function defaultParams (type: string): Record<string, ParamValue> {
  const definition = nodeTypeOf(type)
  if (definition === undefined) return {}
  const params: Record<string, ParamValue> = {}
  for (const param of definition.params) params[param.key] = param.default
  return params
}

/** 读取参数并落到类型默认值：文档里缺的参数按默认补上。 */
export function paramValue (node: StageCompositorNode, key: string): ParamValue {
  const stored = node.params?.[key]
  if (stored !== undefined) return stored
  const definition = nodeTypeOf(node.type)
  return definition?.params.find(param => param.key === key)?.default ?? 0
}

/* ── 基础构造 ────────────────────────────────────────────── */

/** 空图。 */
export function emptyGraph (): StageCompositor {
  return { nodes: [], links: [] }
}

/** 吸附网格尺寸（世界坐标像素）。 */
export const GRID_SIZE = 10

/** 把坐标吸附到网格。 */
export function snapToGrid (value: number, grid: number = GRID_SIZE): number {
  if (!Number.isFinite(grid) || grid <= 0) return value
  return Math.round(value / grid) * grid
}

/** 新建节点；位置吸附到网格，参数取类型默认值。 */
export function createNode (type: string, id: string, position: { readonly x: number; readonly y: number }): StageCompositorNode {
  return {
    id,
    type,
    position: { x: snapToGrid(position.x), y: snapToGrid(position.y) },
    params: defaultParams(type),
  }
}

/** 图上不重复的节点 id：`<type>-<n>`。 */
export function nextNodeId (graph: StageCompositor, type: string): string {
  const taken = new Set(graph.nodes.map(node => node.id))
  let index = graph.nodes.length + 1
  while (taken.has(`${type}-${index}`)) index += 1
  return `${type}-${index}`
}

/* ── 节点增删 ───────────────────────────────────────────── */

/** 追加节点；同 id 已存在时原样返回。 */
export function addNode (graph: StageCompositor, node: StageCompositorNode): StageCompositor {
  if (graph.nodes.some(existing => existing.id === node.id)) return graph
  return { nodes: [...graph.nodes, node], links: graph.links }
}

/** 删除节点，并连带删除挂在它身上的连线。 */
export function removeNode (graph: StageCompositor, id: string): StageCompositor {
  return {
    nodes: graph.nodes.filter(node => node.id !== id),
    links: graph.links.filter(link => link.from !== id && link.to !== id),
  }
}

/** 批量删除节点。 */
export function removeNodes (graph: StageCompositor, ids: readonly string[]): StageCompositor {
  const doomed = new Set(ids)
  return {
    nodes: graph.nodes.filter(node => !doomed.has(node.id)),
    links: graph.links.filter(link => !doomed.has(link.from) && !doomed.has(link.to)),
  }
}

/** 移动单个节点（吸附网格）；未知 id 原样返回。 */
export function moveNode (
  graph: StageCompositor,
  id: string,
  position: { readonly x: number; readonly y: number },
  grid: number = GRID_SIZE,
): StageCompositor {
  return {
    nodes: graph.nodes.map(node => (node.id === id
      ? { ...node, position: { x: snapToGrid(position.x, grid), y: snapToGrid(position.y, grid) } }
      : node)),
    links: graph.links,
  }
}

/** 把一组节点整体平移后吸附网格。 */
export function moveNodes (
  graph: StageCompositor,
  ids: readonly string[],
  delta: { readonly x: number; readonly y: number },
  grid: number = GRID_SIZE,
): StageCompositor {
  const moving = new Set(ids)
  if (moving.size === 0) return graph
  return {
    nodes: graph.nodes.map(node => (moving.has(node.id)
      ? {
        ...node,
        position: {
          x: snapToGrid(node.position.x + delta.x, grid),
          y: snapToGrid(node.position.y + delta.y, grid),
        },
      }
      : node)),
    links: graph.links,
  }
}

/** 改节点参数（合并进已有参数）。 */
export function setNodeParam (graph: StageCompositor, id: string, key: string, value: ParamValue): StageCompositor {
  return {
    nodes: graph.nodes.map(node => (node.id === id
      ? { ...node, params: { ...node.params, [key]: value } }
      : node)),
    links: graph.links,
  }
}

/* ── 连线 ───────────────────────────────────────────────── */

/** 连线的稳定键（含插槽）。 */
export function linkKey (link: StageCompositorLink): string {
  return `${link.from}:${link.fromSocket ?? ''}->${link.to}:${link.toSocket ?? ''}`
}

/** 连线实际使用的输出插槽：未指定时取第一个输出。 */
export function effectiveFromSocket (node: StageCompositorNode | undefined, link: StageCompositorLink): string {
  return link.fromSocket ?? nodeTypeOf(node?.type ?? '')?.outputs[0]?.id ?? ''
}

/** 连线实际使用的输入插槽：未指定时取第一个输入。 */
export function effectiveToSocket (node: StageCompositorNode | undefined, link: StageCompositorLink): string {
  return link.toSocket ?? nodeTypeOf(node?.type ?? '')?.inputs[0]?.id ?? ''
}

function hasSocket (node: StageCompositorNode, socket: string, direction: 'input' | 'output'): boolean {
  const definition = nodeTypeOf(node.type)
  if (definition === undefined) return true
  const list = direction === 'input' ? definition.inputs : definition.outputs
  if (list.length === 0) return false
  return socket === '' ? true : list.some(entry => entry.id === socket)
}

/**
 * 连接输出 → 输入：两端节点必须存在、不能自连、插槽方向正确、同一连线去重；
 * 同一输入插槽只保留一条（新连线替换旧的）。
 */
export function connect (graph: StageCompositor, link: StageCompositorLink): StageCompositor {
  if (link.from === link.to) return graph
  const from = graph.nodes.find(node => node.id === link.from)
  const to = graph.nodes.find(node => node.id === link.to)
  if (from === undefined || to === undefined) return graph
  const fromSocket = effectiveFromSocket(from, link)
  const toSocket = effectiveToSocket(to, link)
  if (!hasSocket(from, fromSocket, 'output') || !hasSocket(to, toSocket, 'input')) return graph
  const normalized: StageCompositorLink = { from: link.from, fromSocket, to: link.to, toSocket }
  const key = linkKey(normalized)
  if (graph.links.some(existing => linkKey(existing) === key)) return graph
  const kept = graph.links.filter((existing) => {
    const existingTo = graph.nodes.find(node => node.id === existing.to)
    return !(existing.to === normalized.to && effectiveToSocket(existingTo, existing) === toSocket)
  })
  return { nodes: graph.nodes, links: [...kept, normalized] }
}

/** 断开一条连线（按端点与插槽匹配）。 */
export function disconnect (graph: StageCompositor, link: StageCompositorLink): StageCompositor {
  const key = linkKey(link)
  const from = graph.nodes.find(node => node.id === link.from)
  const to = graph.nodes.find(node => node.id === link.to)
  const normalizedKey = linkKey({
    from: link.from,
    fromSocket: effectiveFromSocket(from, link),
    to: link.to,
    toSocket: effectiveToSocket(to, link),
  })
  return {
    nodes: graph.nodes,
    links: graph.links.filter(existing => linkKey(existing) !== key && linkKey(existing) !== normalizedKey),
  }
}

/** 挂在节点上的所有连线。 */
export function linksOf (graph: StageCompositor, nodeId: string): readonly StageCompositorLink[] {
  return graph.links.filter(link => link.from === nodeId || link.to === nodeId)
}

/* ── 依赖遍历与拓扑排序 ─────────────────────────────────── */

/** 直接上游节点 id（同一输入去重）。 */
export function upstreamOf (graph: StageCompositor, nodeId: string): readonly string[] {
  const seen = new Set<string>()
  for (const link of graph.links) {
    if (link.to === nodeId) seen.add(link.from)
  }
  return [...seen]
}

/** 直接下游节点 id。 */
export function downstreamOf (graph: StageCompositor, nodeId: string): readonly string[] {
  const seen = new Set<string>()
  for (const link of graph.links) {
    if (link.from === nodeId) seen.add(link.to)
  }
  return [...seen]
}

/** 深度优先收集可达节点（不含起点），环安全。 */
function reachable (
  start: string,
  edges: (id: string) => readonly string[],
): readonly string[] {
  const visited = new Set<string>()
  const stack = [...edges(start)]
  while (stack.length > 0) {
    const id = stack.pop()
    if (id === undefined || id === start || visited.has(id)) continue
    visited.add(id)
    stack.push(...edges(id))
  }
  return [...visited]
}

/** 全部上游依赖（传递闭包，不含自身）。 */
export function dependenciesOf (graph: StageCompositor, nodeId: string): readonly string[] {
  return reachable(nodeId, id => upstreamOf(graph, id))
}

/** 全部下游消费者（传递闭包，不含自身）。 */
export function dependentsOf (graph: StageCompositor, nodeId: string): readonly string[] {
  return reachable(nodeId, id => downstreamOf(graph, id))
}

/** 拓扑排序结果：`order` 为可求值顺序，`cyclic` 为处在环里的节点（原始顺序）。 */
export interface TopologyResult {
  readonly order: readonly string[]
  readonly cyclic: readonly string[]
}

/**
 * Kahn 拓扑排序，按节点原始顺序出队（新就绪的节点追加到队尾）。
 * 有环时环上及被环阻塞的节点按原始顺序放进 `cyclic`。
 */
export function topologicalOrder (graph: StageCompositor): TopologyResult {
  const indegree = new Map(graph.nodes.map(node => [node.id, 0]))
  const outgoing = new Map<string, string[]>()
  for (const link of graph.links) {
    if (link.from === link.to) continue
    const list = outgoing.get(link.from)
    if (list === undefined) outgoing.set(link.from, [link.to])
    else list.push(link.to)
    const count = indegree.get(link.to)
    if (count !== undefined) indegree.set(link.to, count + 1)
  }
  const ready: string[] = []
  for (const node of graph.nodes) {
    if (indegree.get(node.id) === 0) ready.push(node.id)
  }
  const order: string[] = []
  // 数组迭代器每步都读 length，循环中 push 的新就绪节点会被访问。
  for (const id of ready) {
    order.push(id)
    for (const next of outgoing.get(id) ?? []) {
      const remaining = indegree.get(next)
      // 只存在于连线里的悬空节点没有入度记录，直接跳过。
      if (remaining === undefined) continue
      indegree.set(next, remaining - 1)
      if (remaining - 1 === 0) ready.push(next)
    }
  }
  const cyclic = graph.nodes.map(node => node.id).filter(id => !order.includes(id))
  return { order, cyclic }
}

/** 图是否有环。 */
export function hasCycle (graph: StageCompositor): boolean {
  return topologicalOrder(graph).cyclic.length > 0
}

/* ── 序列化 ─────────────────────────────────────────────── */

/** 序列化为带版本号的 JSON 文本。 */
export function serializeGraph (graph: StageCompositor): string {
  return JSON.stringify({
    version: 1,
    nodes: graph.nodes.map(node => ({
      id: node.id,
      type: node.type,
      position: { x: node.position.x, y: node.position.y },
      ...node.params === undefined ? {} : { params: node.params },
    })),
    links: graph.links.map(link => ({
      from: link.from,
      ...link.fromSocket === undefined ? {} : { fromSocket: link.fromSocket },
      to: link.to,
      ...link.toSocket === undefined ? {} : { toSocket: link.toSocket },
    })),
  })
}

function isRecord (value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber (value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 任意合法标量（字符串/布尔/有限数字），否则 undefined。 */
function scalarValue (value: unknown): ParamValue | undefined {
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return undefined
}

/** 与默认值同类型的标量，否则 undefined。 */
function typedValue (value: unknown, expected: ParamValue): ParamValue | undefined {
  const accepted = scalarValue(value)
  if (accepted === undefined) return undefined
  return typeof accepted === typeof expected ? accepted : undefined
}

function readNode (raw: unknown, index: number): StageCompositorNode | undefined {
  if (!isRecord(raw)) return undefined
  const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : `node-${index + 1}`
  const type = typeof raw.type === 'string' && raw.type !== '' ? raw.type : 'viewer'
  const position = isRecord(raw.position) ? raw.position : {}
  const definition = nodeTypeOf(type)
  const params: Record<string, ParamValue> = { ...defaultParams(type) }
  if (isRecord(raw.params)) {
    for (const [key, value] of Object.entries(raw.params)) {
      // 已知参数按默认值的类型校验；未知参数接受任意合法标量。
      const expected = definition?.params.find(param => param.key === key)?.default
      const accepted = expected === undefined ? scalarValue(value) : typedValue(value, expected)
      if (accepted !== undefined) params[key] = accepted
    }
  }
  return { id, type, position: { x: finiteNumber(position.x, 0), y: finiteNumber(position.y, 0) }, params }
}

function readLink (raw: unknown): StageCompositorLink | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.from !== 'string' || typeof raw.to !== 'string') return undefined
  return {
    from: raw.from,
    ...typeof raw.fromSocket === 'string' ? { fromSocket: raw.fromSocket } : {},
    to: raw.to,
    ...typeof raw.toSocket === 'string' ? { toSocket: raw.toSocket } : {},
  }
}

/**
 * 反序列化：逐项校验，坏节点丢弃、重复 id 保留首个、悬空/非法连线丢弃，
 * 并通过 `connect` 复用去重与单输入约束。JSON 语法错误抛 Error。
 */
export function deserializeGraph (text: string): StageCompositor {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('节点图 JSON 解析失败')
  }
  if (!isRecord(parsed)) throw new Error('节点图必须是对象')
  const rawNodes = Array.isArray(parsed.nodes) ? parsed.nodes : []
  const rawLinks = Array.isArray(parsed.links) ? parsed.links : []
  const seen = new Set<string>()
  const nodes: StageCompositorNode[] = []
  rawNodes.forEach((raw, index) => {
    const node = readNode(raw, index)
    if (node === undefined || seen.has(node.id)) return
    seen.add(node.id)
    nodes.push(node)
  })
  let graph: StageCompositor = { nodes, links: [] }
  for (const raw of rawLinks) {
    const link = readLink(raw)
    if (link !== undefined) graph = connect(graph, link)
  }
  return graph
}

/* ── 选中与命中 ─────────────────────────────────────────── */

/** 轴对齐矩形（世界坐标）。 */
export interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 两点构成规范化矩形（可负宽高）。 */
export function rectFromPoints (a: { readonly x: number; readonly y: number }, b: { readonly x: number; readonly y: number }): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  }
}

/** 点是否在矩形内（含边界）。 */
export function rectContainsPoint (rect: Rect, point: { readonly x: number; readonly y: number }): boolean {
  return point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height
}

/** 两个矩形是否相交。 */
export function rectsIntersect (a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height
}

/** 切换选中：普通点击替换，加选时按 shift 语义增删。 */
export function toggleSelection (selection: readonly string[], id: string, additive: boolean = false): readonly string[] {
  if (!additive) return selection.length === 1 && selection[0] === id ? selection : [id]
  return selection.includes(id) ? selection.filter(item => item !== id) : [...selection, id]
}

/** 丢弃图里已不存在的选中 id。 */
export function normalizeSelection (graph: StageCompositor, selection: readonly string[]): readonly string[] {
  const known = new Set(graph.nodes.map(node => node.id))
  return selection.filter((id, index) => known.has(id) && selection.indexOf(id) === index)
}

/* ── 节点几何 ───────────────────────────────────────────── */

/** 节点宽度（世界坐标）。 */
export const NODE_WIDTH = 168
/** 标题栏高度。 */
export const NODE_HEADER = 26
/** 每个插槽行高。 */
export const NODE_ROW = 18
/** 插槽区上下内边距。 */
export const NODE_PADDING = 8

/** 节点尺寸：按输入/输出插槽行数取高。 */
export function nodeMetrics (node: StageCompositorNode): { readonly width: number; readonly height: number } {
  const definition = nodeTypeOf(node.type)
  const rows = Math.max(definition?.inputs.length ?? 0, definition?.outputs.length ?? 0, 1)
  return { width: NODE_WIDTH, height: NODE_HEADER + NODE_PADDING * 2 + rows * NODE_ROW }
}

/** 节点占位矩形。 */
export function nodeRect (node: StageCompositorNode): Rect {
  const metrics = nodeMetrics(node)
  return { x: node.position.x, y: node.position.y, width: metrics.width, height: metrics.height }
}

/** 框选命中的节点 id（相交即命中）。 */
export function nodesInRect (nodes: readonly StageCompositorNode[], rect: Rect): readonly string[] {
  return nodes.filter(node => rectsIntersect(nodeRect(node), rect)).map(node => node.id)
}

/** 点命中的节点 id（后画的在上，倒序查找）。 */
export function hitTestNode (nodes: readonly StageCompositorNode[], point: { readonly x: number; readonly y: number }): string | undefined {
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const node = nodes[index]
    if (node !== undefined && rectContainsPoint(nodeRect(node), point)) return node.id
  }
  return undefined
}

/** 插槽圆点中心（世界坐标）；插槽不存在时 undefined。 */
export function socketAnchor (
  node: StageCompositorNode,
  socket: string,
  direction: 'input' | 'output',
): { readonly x: number; readonly y: number } | undefined {
  const definition = nodeTypeOf(node.type)
  const list = direction === 'input' ? definition?.inputs : definition?.outputs
  const index = list?.findIndex(entry => entry.id === socket) ?? -1
  if (list === undefined || index < 0) return undefined
  return {
    x: direction === 'input' ? node.position.x : node.position.x + NODE_WIDTH,
    y: node.position.y + NODE_HEADER + NODE_PADDING + index * NODE_ROW + NODE_ROW / 2,
  }
}

/** 插槽命中结果。 */
export interface SocketHit {
  readonly nodeId: string
  readonly socket: string
  readonly direction: 'input' | 'output'
}

/** 在若干节点里找出离点最近、且在半径内的插槽（后画的节点优先）。 */
export function hitTestSocket (
  nodes: readonly StageCompositorNode[],
  point: { readonly x: number; readonly y: number },
  radius: number = 8,
): SocketHit | undefined {
  let best: SocketHit | undefined
  let bestDistance = radius
  for (const node of [...nodes].reverse()) {
    const definition = nodeTypeOf(node.type)
    if (definition === undefined) continue
    const entries: Array<{ socket: string; direction: 'input' | 'output'; row: number }> = [
      ...definition.inputs.map((entry, row) => ({ socket: entry.id, direction: 'input' as const, row })),
      ...definition.outputs.map((entry, row) => ({ socket: entry.id, direction: 'output' as const, row })),
    ]
    for (const entry of entries) {
      // 锚点按插槽行直接算出，与 socketAnchor 的几何一致。
      const x = entry.direction === 'input' ? node.position.x : node.position.x + NODE_WIDTH
      const y = node.position.y + NODE_HEADER + NODE_PADDING + entry.row * NODE_ROW + NODE_ROW / 2
      const distance = Math.hypot(x - point.x, y - point.y)
      if (distance <= bestDistance) {
        bestDistance = distance
        best = { nodeId: node.id, socket: entry.socket, direction: entry.direction }
      }
    }
  }
  return best
}

/** 节点右/左侧中点，未知插槽时的兜底锚点。 */
function edgeAnchor (node: StageCompositorNode, direction: 'input' | 'output'): { x: number; y: number } {
  const rect = nodeRect(node)
  return {
    x: direction === 'input' ? rect.x : rect.x + rect.width,
    y: rect.y + NODE_HEADER / 2,
  }
}

/** 一条连线两端的锚点；节点缺失时返回 undefined。 */
export function linkAnchors (
  graph: StageCompositor,
  link: StageCompositorLink,
): { readonly from: { x: number; y: number }; readonly to: { x: number; y: number } } | undefined {
  const from = graph.nodes.find(node => node.id === link.from)
  const to = graph.nodes.find(node => node.id === link.to)
  if (from === undefined || to === undefined) return undefined
  return {
    from: socketAnchor(from, effectiveFromSocket(from, link), 'output') ?? edgeAnchor(from, 'output'),
    to: socketAnchor(to, effectiveToSocket(to, link), 'input') ?? edgeAnchor(to, 'input'),
  }
}

/** 连线贝塞尔路径（水平控制点，Blender 风格）。 */
export function linkPath (
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
): string {
  const distance = Math.abs(to.x - from.x)
  const bend = Math.max(40, Math.min(160, distance * 0.5))
  return `M ${from.x} ${from.y} C ${from.x + bend} ${from.y} ${to.x - bend} ${to.y} ${to.x} ${to.y}`
}

/* ── 视口 ───────────────────────────────────────────────── */

/** 画布视口：世界坐标 → 屏幕坐标的平移与缩放。 */
export interface Viewport {
  readonly x: number
  readonly y: number
  readonly zoom: number
}

/** 最小/最大缩放。 */
export const MIN_ZOOM = 0.25
export const MAX_ZOOM = 3

/** 视口默认值。 */
export function defaultViewport (): Viewport {
  return { x: 24, y: 24, zoom: 1 }
}

/** 缩放夹在允许区间。 */
export function clampZoom (zoom: number): number {
  if (!Number.isFinite(zoom)) return 1
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))
}

/** 屏幕坐标 → 世界坐标。 */
export function screenToWorld (viewport: Viewport, point: { readonly x: number; readonly y: number }): { x: number; y: number } {
  return { x: (point.x - viewport.x) / viewport.zoom, y: (point.y - viewport.y) / viewport.zoom }
}

/** 以某个屏幕点为锚点缩放：锚点下的世界坐标保持不动。 */
export function zoomAt (viewport: Viewport, factor: number, anchor: { readonly x: number; readonly y: number }): Viewport {
  const zoom = clampZoom(viewport.zoom * factor)
  const world = screenToWorld(viewport, anchor)
  return { x: anchor.x - world.x * zoom, y: anchor.y - world.y * zoom, zoom }
}

/** 平移视口。 */
export function panBy (viewport: Viewport, delta: { readonly x: number; readonly y: number }): Viewport {
  return { x: viewport.x + delta.x, y: viewport.y + delta.y, zoom: viewport.zoom }
}

/** 适应全部节点：返回把内容放进给定屏幕尺寸的视口。 */
export function fitViewport (
  nodes: readonly StageCompositorNode[],
  size: { readonly width: number; readonly height: number },
  padding: number = 32,
): Viewport {
  if (nodes.length === 0) return defaultViewport()
  const rects = nodes.map(nodeRect)
  const minX = Math.min(...rects.map(rect => rect.x))
  const minY = Math.min(...rects.map(rect => rect.y))
  const maxX = Math.max(...rects.map(rect => rect.x + rect.width))
  const maxY = Math.max(...rects.map(rect => rect.y + rect.height))
  const contentWidth = Math.max(1, maxX - minX)
  const contentHeight = Math.max(1, maxY - minY)
  const zoom = clampZoom(Math.min(
    (size.width - padding * 2) / contentWidth,
    (size.height - padding * 2) / contentHeight,
  ))
  return {
    x: padding - minX * zoom + Math.max(0, (size.width - padding * 2 - contentWidth * zoom) / 2),
    y: padding - minY * zoom + Math.max(0, (size.height - padding * 2 - contentHeight * zoom) / 2),
    zoom,
  }
}
