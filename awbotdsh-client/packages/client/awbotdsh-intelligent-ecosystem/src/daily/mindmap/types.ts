/**
 * 思维导图的规范数据模型：XMind content.json 的稳定子集 + 未知字段袋。
 * 这份类型是界面、导出与 Agent 工具的唯一事实源。
 */

export const MINDMAP_STRUCTURES = [
  'mindmap',
  'unbalanced',
  'logic-right',
  'logic-left',
  'org-down',
  'org-up',
  'tree-right',
  'tree-left',
  'brace-right',
  'timeline-vertical',
  'timeline-horizontal',
  'fishbone-left',
] as const

export type MindMapStructure = typeof MINDMAP_STRUCTURES[number]

/** 结构枚举与 XMind structureClass 的双向映射。 */
export const STRUCTURE_TO_XMIND: Record<MindMapStructure, string> = {
  mindmap: 'org.xmind.ui.map.clockwise',
  unbalanced: 'org.xmind.ui.map.unbalanced',
  'logic-right': 'org.xmind.ui.logic.right',
  'logic-left': 'org.xmind.ui.logic.left',
  'org-down': 'org.xmind.ui.org-chart.down',
  'org-up': 'org.xmind.ui.org-chart.up',
  'tree-right': 'org.xmind.ui.tree.right',
  'tree-left': 'org.xmind.ui.tree.left',
  'brace-right': 'org.xmind.ui.brace.right',
  'timeline-vertical': 'org.xmind.ui.timeline.through.vertical',
  'timeline-horizontal': 'org.xmind.ui.timeline.sided.horizontal',
  'fishbone-left': 'org.xmind.ui.fishbone.leftHeaded',
}

const XMIND_TO_STRUCTURE = new Map<string, MindMapStructure>(
  Object.entries(STRUCTURE_TO_XMIND).map(([key, value]) => [value, key as MindMapStructure]),
)

export function isMindMapStructure(value: unknown): value is MindMapStructure {
  return typeof value === 'string' && (MINDMAP_STRUCTURES as readonly string[]).includes(value)
}

export function structureFromXmind(value: unknown): MindMapStructure | null {
  return typeof value === 'string' ? XMIND_TO_STRUCTURE.get(value) ?? null : null
}

export const MINDMAP_THEMES = ['dawn', 'classic', 'forest', 'ocean', 'mono', 'dark'] as const
export type MindMapTheme = typeof MINDMAP_THEMES[number]

export function isMindMapTheme(value: unknown): value is MindMapTheme {
  return typeof value === 'string' && (MINDMAP_THEMES as readonly string[]).includes(value)
}

/** 一张图内的软限制；超过时拒绝写入，避免一次请求拖垮本机。 */
export const MINDMAP_LIMITS = {
  sheets: 8,
  nodes: 2000,
  relationships: 200,
  images: 50,
  depth: 20,
  text: 2000,
  note: 20_000,
  labels: 8,
  markers: 8,
  width: 1200,
  docBytes: 8 * 1024 * 1024,
  importBytes: 50 * 1024 * 1024,
  /** 单张插入图片的字节上限。 */
  imageBytes: 5 * 1024 * 1024,
} as const

export interface MindMapImage {
  src: string
  /** 导入时 XMind 的原始引用，导出 .xmind 时优先使用。 */
  xmindSrc?: string
  width?: number
  height?: number
  align?: string
  lockRatio?: boolean
}

export interface MindMapSummary {
  id: string
  /** 子节点下标闭开区间。 */
  range: [number, number]
  text: string
  xmind?: Record<string, unknown>
}

export interface MindMapBoundary {
  id: string
  range: 'master' | [number, number]
  text?: string
  xmind?: Record<string, unknown>
}

/** 单个节点的样式覆写；未设置的字段回落到主题。 */
export interface MindMapNodeStyle {
  fill?: string
  textColor?: string
  borderColor?: string
  fontSize?: number
  bold?: boolean
  italic?: boolean
  shape?: 'rounded' | 'rect' | 'underline' | 'ellipse'
}

export interface MindMapNode {
  id: string
  text: string
  note?: string
  noteHtml?: string
  href?: string
  labels?: string[]
  markers?: string[]
  collapsed?: boolean
  width?: number
  style?: MindMapNodeStyle
  position?: { x: number; y: number }
  image?: MindMapImage
  summaries?: MindMapSummary[]
  boundaries?: MindMapBoundary[]
  children?: MindMapNode[]
  detached?: MindMapNode[]
  callouts?: MindMapNode[]
  xmind?: Record<string, unknown>
}

export interface MindMapRelationship {
  id: string
  from: string
  to: string
  label?: string
  xmind?: Record<string, unknown>
}

export interface MindMapSheet {
  id: string
  title: string
  structure: MindMapStructure
  theme: MindMapTheme
  root: MindMapNode
  relationships?: MindMapRelationship[]
  xmind?: Record<string, unknown>
}

export interface MindMapDoc {
  version: 1
  id: string
  title: string
  revision: number
  sheets: MindMapSheet[]
  createdAt: string
  updatedAt: string
  xmind?: Record<string, unknown>
}

export interface MindMapSummaryItem {
  id: string
  title: string
  sheetCount: number
  nodeCount: number
  updatedAt: string
  hasThumbnail: boolean
}

export type MindMapExportFormat =
  | 'md' | 'svg' | 'png' | 'jpg' | 'pdf' | 'xmind' | 'json' | 'outline'

export interface MindMapExportOptions {
  sheetId?: string
  scale?: number
  background?: 'theme' | 'white' | 'transparent'
  includeNotes?: boolean
  pageSize?: 'auto' | 'a4' | 'a3'
  orientation?: 'auto' | 'portrait' | 'landscape'
  /** 面板内即时预览需要节点命中区（data-id），导出文件保持静态。 */
  interactive?: boolean
}

export interface MindMapExportResult {
  filename: string
  type: string
  body: string | Uint8Array
}

export type MindMapOp =
  | {
    op: 'add'
    parentId: string
    index?: number
    node: { id?: string; text: string; note?: string; href?: string; labels?: string[]; markers?: string[] }
  }
  | {
    op: 'update'
    id: string
    patch: {
      text?: string
      note?: string
      href?: string
      labels?: string[]
      markers?: string[]
      collapsed?: boolean
      width?: number
      style?: MindMapNodeStyle | null
      /** 图片：传对象插入/替换，传 null 移除。 */
      image?: MindMapImage | null
    }
  }
  | { op: 'move'; id: string; parentId: string; index?: number }
  /** 自由主题的自由摆放坐标；x 或 y 传 null 表示清除位置，回到自动布局。 */
  | { op: 'setPosition'; id: string; x: number | null; y: number | null }
  | { op: 'remove'; id: string }
  | { op: 'updateRelationship'; id: string; label?: string }
  | { op: 'removeBoundary'; id: string; ownerId: string }
  | { op: 'removeSummary'; id: string; ownerId: string }
  | { op: 'setStructure'; structure: MindMapStructure }
  | { op: 'setTheme'; theme: MindMapTheme }
  | { op: 'addRelationship'; from: string; to: string; label?: string }
  | { op: 'removeRelationship'; id: string }
  | { op: 'addBoundary'; id: string; text?: string; range?: 'master' | [number, number] }
  | { op: 'addSummary'; id: string; text: string; range?: [number, number] }
  | { op: 'addSheet'; title?: string; structure?: MindMapStructure; theme?: MindMapTheme }
  | { op: 'removeSheet'; sheetId: string }
  | { op: 'renameSheet'; sheetId: string; title: string }

export class MindMapError extends Error {
  readonly code: string
  readonly path: string

  constructor(code: string, message: string, path = '') {
    super(message)
    this.name = 'MindMapError'
    this.code = code
    this.path = path
  }
}

/** 常用图标；渲染器只画自己认识的，未知图标按小圆点降级。 */
export const MINDMAP_MARKERS = [
  'priority-1', 'priority-2', 'priority-3', 'priority-4', 'priority-5',
  'task-start', 'task-quarter', 'task-half', 'task-3quar', 'task-done', 'task-pause',
  'flag-red', 'flag-blue', 'flag-green', 'flag-yellow',
  'star-red', 'star-yellow', 'star-blue', 'star-green',
  'smiley-smile', 'smiley-sad', 'smiley-laugh', 'smiley-love',
  'people-red', 'people-blue', 'people-green', 'people-yellow', 'people-purple', 'people-orange',
  'symbol-question', 'symbol-exclam', 'other-note', 'other-lock', 'other-unlock', 'other-yes', 'other-no',
] as const
