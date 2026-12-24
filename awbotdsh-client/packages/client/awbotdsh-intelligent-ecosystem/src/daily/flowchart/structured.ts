/**
 * 结构化架构图：把「泳道 / 分层架构 / 矩阵」的 JSON 描述布局成流程图文档。
 * 熔炼自 ContextWeave 的结构化绘图协议（泳道、层级卡片、共享轨道），
 * 完全在本机计算，不调用任何外部服务、不需要 API Key。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/daily/flowchart/structured
 */
import { randomUUID } from 'node:crypto'
import type { FlowDoc, FlowEdge, FlowNode } from './types.ts'

/** 一个可画图的条目：名称 + 可选说明 + 可选所属分组。 */
export interface DiagramItem {
  id?: string
  label: string
  detail?: string
  group?: string
}

/** 一条有向关系：从 from 指向 to，可带标签。 */
export interface DiagramLink {
  from: string
  to: string
  label?: string
}

/** 泳道：一行一个角色，条目按顺序排在该行。 */
export interface SwimlaneInput {
  kind: 'swimlane'
  title: string
  lanes: Array<{ name: string; items: DiagramItem[] }>
  links?: DiagramLink[]
}

/** 分层架构：一层一个带底色的大容器，条目按行列排进层里。 */
export interface LayeredInput {
  kind: 'layered'
  title: string
  layers: Array<{ name: string; items: DiagramItem[]; color?: string }>
  links?: DiagramLink[]
}

/** 矩阵：列头 + 行头，格子是内容；共享轨道强调行列对齐。 */
export interface MatrixInput {
  kind: 'matrix'
  title: string
  columns: string[]
  rows: Array<{ name: string; cells: string[] }>
}

/** 结构化图的三类输入。 */
export type StructuredInput = SwimlaneInput | LayeredInput | MatrixInput

const NODE_W = 170
const NODE_H = 64
const LANE_H = 130
const GAP_X = 34
const MARGIN = 50

/** 条目文字：名称 + 说明（说明另起一行，字号更小）。 */
function itemText (item: DiagramItem): string {
  return item.detail ? `${item.label}\n${item.detail}` : item.label
}

function makeNode (id: string, text: string, x: number, y: number, w: number, h: number, extra: Partial<FlowNode> = {}): FlowNode {
  return { id, shape: 'process', text, x, y, w, h, ...extra }
}

function makeEdge (from: string, to: string, label?: string): FlowEdge {
  return { id: `e-${randomUUID().slice(0, 8)}`, from, to, router: 'orthogonal', arrowEnd: true, ...(label ? { label } : {}) }
}

/** 稳定 id：优先用户给的 id，否则按分组 + 名称生成，便于连线引用；同名节点全局去重。 */
function idOf (item: DiagramItem, index: number, used: Set<string>): string {
  const raw = item.id || (() => {
    const base = `${item.group ?? ''}-${item.label}`.replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '')
    return `${base || 'node'}-${index}`
  })()
  let id = raw
  let suffix = 2
  while (used.has(id)) {
    id = `${raw}-${suffix}`
    suffix += 1
  }
  used.add(id)
  return id
}

/** 编译结果：节点、连线与画布尺寸。 */
interface Compiled {
  nodes: FlowNode[]
  edges: FlowEdge[]
  width: number
  height: number
}

/** 泳道：每行一条 lane 容器，条目横排，向右溢出时换行增高。 */
function compileSwimlane (input: SwimlaneInput): Compiled {
  const nodes: FlowNode[] = []
  const edges: FlowEdge[] = []
  const ids = new Map<string, string>()
  const used = new Set<string>()
  const widest = input.lanes.reduce((max, lane) => Math.max(max, lane.items.length), 1)
  const width = Math.max(720, MARGIN * 2 + widest * (NODE_W + GAP_X))
  let y = MARGIN
  input.lanes.forEach((lane, laneIndex) => {
    const laneId = `lane-${laneIndex}`
    used.add(laneId)
    const laneHeight = Math.max(LANE_H, Math.ceil(lane.items.length / widest) * (NODE_H + 30) + 60)
    nodes.push(makeNode(laneId, lane.name, MARGIN, y, width - MARGIN * 2, laneHeight, {
      shape: 'lane', fill: laneIndex % 2 ? '#f7f9fc' : '#fbfcfe', stroke: '#c9d2e0', textColor: '#5b6475', align: 'left', z: -10,
    }))
    lane.items.forEach((item, itemIndex) => {
      const id = idOf(item, itemIndex, used)
      ids.set(item.label, id)
      if (item.id) ids.set(item.id, id)
      nodes.push(makeNode(id, itemText(item), MARGIN + 20 + itemIndex * (NODE_W + GAP_X), y + 40, NODE_W, NODE_H))
    })
    y += laneHeight + 16
  })
  for (const link of input.links ?? []) {
    const from = ids.get(link.from) ?? link.from
    const to = ids.get(link.to) ?? link.to
    if (from && to) edges.push(makeEdge(from, to, link.label))
  }
  return { nodes: [...nodes].sort((a, b) => (a.z ?? 0) - (b.z ?? 0)), edges, width, height: y + MARGIN }
}

/** 分层：每层一个带底色的大容器，条目按每行 4 个排入，层内网格自动排列。 */
function compileLayered (input: LayeredInput): Compiled {
  const nodes: FlowNode[] = []
  const edges: FlowEdge[] = []
  const ids = new Map<string, string>()
  const used = new Set<string>()
  const perRow = 4
  const widest = input.layers.reduce((max, layer) => Math.max(max, Math.min(perRow, layer.items.length)), 1)
  const width = Math.max(760, MARGIN * 2 + widest * (NODE_W + GAP_X))
  const palette = ['#eef4ff', '#f0fbf4', '#fff7ee', '#f7f0ff', '#fdf0f3', '#eefbfb']
  let y = MARGIN
  input.layers.forEach((layer, layerIndex) => {
    const rows = Math.max(1, Math.ceil(layer.items.length / perRow))
    const layerHeight = rows * (NODE_H + 26) + 50
    const layerId = `layer-${layerIndex}`
    used.add(layerId)
    nodes.push(makeNode(layerId, layer.name, MARGIN, y, width - MARGIN * 2, layerHeight, {
      shape: 'lane', fill: layer.color ?? palette[layerIndex % palette.length] ?? '#f5f7fa', stroke: '#d5dbe6', textColor: '#4a5263', align: 'left', z: -10,
    }))
    layer.items.forEach((item, itemIndex) => {
      const id = idOf(item, itemIndex, used)
      ids.set(item.label, id)
      if (item.id) ids.set(item.id, id)
      const column = itemIndex % perRow
      const row = Math.floor(itemIndex / perRow)
      nodes.push(makeNode(id, itemText(item), MARGIN + 20 + column * (NODE_W + GAP_X), y + 36 + row * (NODE_H + 26), NODE_W, NODE_H))
    })
    y += layerHeight + 18
  })
  for (const link of input.links ?? []) {
    const from = ids.get(link.from) ?? link.from
    const to = ids.get(link.to) ?? link.to
    if (from && to) edges.push(makeEdge(from, to, link.label))
  }
  return { nodes: [...nodes].sort((a, b) => (a.z ?? 0) - (b.z ?? 0)), edges, width, height: y + MARGIN }
}

/** 矩阵：表头一行 + 每行一个轨道容器，格子对齐成列。 */
function compileMatrix (input: MatrixInput): Compiled {
  const nodes: FlowNode[] = []
  const columns = Math.max(1, input.columns.length)
  const cellW = 150
  const width = Math.max(640, MARGIN * 2 + 170 + columns * (cellW + 12))
  const rowH = 86
  const ids = new Map<string, string>()
  input.columns.forEach((name, column) => {
    ids.set(name, `head-${column}`)
    nodes.push(makeNode(`head-${column}`, name, MARGIN + 170 + column * (cellW + 12), MARGIN, cellW, 46, { shape: 'text', textColor: '#4a5263', fontSize: 13 }))
  })
  input.rows.forEach((row, rowIndex) => {
    const y = MARGIN + 60 + rowIndex * (rowH + 10)
    nodes.push(makeNode(`row-${rowIndex}`, row.name, MARGIN, y, 160, rowH - 10, { shape: 'lane', fill: '#f5f7fa', stroke: '#d5dbe6', textColor: '#4a5263', align: 'left', z: -10 }))
    row.cells.forEach((cell, column) => {
      if (!cell) return
      const id = `cell-${rowIndex}-${column}`
      ids.set(`${row.name}:${input.columns[column]}`, id)
      nodes.push(makeNode(id, cell, MARGIN + 170 + column * (cellW + 12), y, cellW, rowH - 10, { align: 'center' }))
    })
  })
  return { nodes: [...nodes].sort((a, b) => (a.z ?? 0) - (b.z ?? 0)), edges: [], width, height: MARGIN * 2 + 60 + input.rows.length * (rowH + 10) }
}

/**
 * 把结构化输入编译成流程图文档的内容（节点 / 连线 / 画布尺寸）。
 * @param input - 泳道、分层或矩阵。
 * @param base - 现有文档，用来保留 id 与时间戳。
 * @returns 更新后的文档字段。
 */
export function compileStructured (input: StructuredInput, base: FlowDoc): Pick<FlowDoc, 'nodes' | 'edges' | 'width' | 'height' | 'title'> {
  const compiled = input.kind === 'swimlane' ? compileSwimlane(input) : input.kind === 'layered' ? compileLayered(input) : compileMatrix(input)
  return { title: input.title || base.title, nodes: compiled.nodes, edges: compiled.edges, width: compiled.width, height: compiled.height }
}
