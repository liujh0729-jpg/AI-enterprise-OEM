/**
 * 流程图的本地规范模型：形状、连线、画布。
 * 与思维导图完全分离，独立存储、独立编辑器与工具。
 */

export const FLOW_SHAPES = [
  // 基础十种：id 与顺序保持不变，旧文档继续可用。
  'start', 'end', 'process', 'decision', 'io', 'document', 'database', 'connector', 'note', 'text',
  // 扩展形状。
  'manual', 'preparation', 'delay', 'display', 'off-page', 'merge', 'or', 'data-storage', 'manual-input',
  // 泳道：作为底层大矩形，文字是泳道标题。
  'lane',
] as const

export type FlowShape = typeof FLOW_SHAPES[number]

export type FlowPort = 'left' | 'right' | 'top' | 'bottom'

export type FlowRouter = 'orthogonal' | 'straight' | 'curve'

export type FlowAlignMode = 'left' | 'right' | 'top' | 'bottom' | 'centerX' | 'centerY' | 'distributeX' | 'distributeY'

export interface FlowNode {
  id: string
  shape: FlowShape
  x: number
  y: number
  w: number
  h: number
  text: string
  fill?: string
  stroke?: string
  textColor?: string
  fontSize?: number
  note?: string
  link?: string
  z?: number
  /** 分组：同组节点一起移动、一起选中。 */
  group?: string
  /** 文字对齐；缺省居中。 */
  align?: 'left' | 'center' | 'right'
}

export interface FlowPoint {
  x: number
  y: number
}

export interface FlowEdge {
  id: string
  from: string
  to: string
  fromPort?: FlowPort
  toPort?: FlowPort
  router: FlowRouter
  points?: FlowPoint[]
  label?: string
  /** 标签相对连线中点（mid）的偏移；面板里拖动标签时写回。 */
  labelOffset?: FlowPoint
  dashed?: boolean
  arrowStart?: boolean
  arrowEnd?: boolean
}

export interface FlowDoc {
  version: 1
  id: string
  title: string
  revision: number
  width: number
  height: number
  background: string
  nodes: FlowNode[]
  edges: FlowEdge[]
  createdAt: string
  updatedAt: string
}

export interface FlowSummary {
  id: string
  title: string
  nodeCount: number
  edgeCount: number
  updatedAt: string
  hasThumbnail: boolean
}

export type FlowExportFormat = 'json' | 'svg' | 'png' | 'jpg' | 'pdf'

export type FlowOp =
  | { op: 'addNode'; node: Omit<FlowNode, 'id'> & { id?: string } }
  | { op: 'updateNode'; id: string; patch: Partial<Omit<FlowNode, 'id'>> }
  | { op: 'moveNode'; id: string; x: number; y: number }
  | { op: 'removeNode'; id: string }
  | { op: 'addEdge'; edge: Omit<FlowEdge, 'id'> & { id?: string } }
  | { op: 'updateEdge'; id: string; patch: Partial<Omit<FlowEdge, 'id'>> }
  | { op: 'removeEdge'; id: string }
  | { op: 'setCanvas'; width?: number; height?: number; background?: string }
  | { op: 'groupNodes'; ids: string[]; groupId?: string }
  | { op: 'ungroupNodes'; ids: string[] }
  | { op: 'alignNodes'; ids: string[]; mode: FlowAlignMode }
  | { op: 'setZ'; id: string; mode: 'front' | 'back' | 'forward' | 'backward' }

export class FlowError extends Error {
  readonly code: string
  readonly path: string

  constructor(code: string, message: string, path = '') {
    super(message)
    this.name = 'FlowError'
    this.code = code
    this.path = path
  }
}

export const FLOW_LIMITS = {
  nodes: 500,
  edges: 800,
  text: 2000,
  note: 20_000,
  width: 6000,
  height: 6000,
  /** 单条连线的手动拐点上限：超出部分在归一化时截断。 */
  points: 24,
  docBytes: 4 * 1024 * 1024,
} as const

export const FLOW_SHAPE_LABELS: Record<FlowShape, { zh: string; en: string }> = {
  start: { zh: '开始', en: 'Start' },
  end: { zh: '结束', en: 'End' },
  process: { zh: '处理', en: 'Process' },
  decision: { zh: '判断', en: 'Decision' },
  io: { zh: '输入/输出', en: 'Input/Output' },
  document: { zh: '文档', en: 'Document' },
  database: { zh: '数据库', en: 'Database' },
  connector: { zh: '连接点', en: 'Connector' },
  note: { zh: '注释', en: 'Note' },
  text: { zh: '文本', en: 'Text' },
  manual: { zh: '手动操作', en: 'Manual operation' },
  preparation: { zh: '准备', en: 'Preparation' },
  delay: { zh: '延迟', en: 'Delay' },
  display: { zh: '显示', en: 'Display' },
  'off-page': { zh: '跨页连接', en: 'Off-page connector' },
  merge: { zh: '合并', en: 'Merge' },
  or: { zh: '或', en: 'Or' },
  'data-storage': { zh: '数据存储', en: 'Data storage' },
  'manual-input': { zh: '手动输入', en: 'Manual input' },
  lane: { zh: '泳道', en: 'Lane' },
}

export function isFlowShape(value: unknown): value is FlowShape {
  return typeof value === 'string' && (FLOW_SHAPES as readonly string[]).includes(value)
}
