/**
 * 演示画布的数据模型：无边框画布上的帧序列，每帧引用一份已有产物（不复制第二套编辑器）。
 *
 * 画布坐标以画布像素计，帧自由摆放；放映按 order 排序，与画布位置无关。
 */

/** 帧内容来源：全部指向日常工作域已有的产物，或一个公开网页嵌入。 */
export type PresentationSourceKind =
  | 'ppt-slide'
  | 'table-view'
  | 'markdown'
  | 'html'
  | 'mindmap'
  | 'embed'

/** 帧在画布上的版式预设：只在未显式给坐标与尺寸时决定摆放。 */
export type FrameLayout = 'full' | 'left' | 'right' | 'top' | 'bottom' | 'center'

/** 一帧在画布上的位置与内容引用。 */
export interface PresentationFrame {
  id: string
  title: string
  source: PresentationSource
  /** 画布坐标与尺寸（画布像素）。 */
  x: number
  y: number
  w: number
  h: number
  /** 创建时使用的版式预设；显式坐标优先于它。 */
  layout?: FrameLayout
  /** 放映顺序；相同值时按 id 稳定排序。 */
  order: number
  /** 帧是否在放映中跳过。 */
  hidden?: boolean
}

/** 帧内容引用：每种来源只带自己的定位字段。 */
export type PresentationSource =
  | { kind: 'ppt-slide'; deckId: number; slideId: string }
  | { kind: 'table-view'; tableId: number; view?: Record<string, unknown> }
  | { kind: 'markdown'; markdown: string }
  | { kind: 'html'; prototypeId: string; pageId?: string }
  | { kind: 'mindmap'; mindmapId: string; sheetId?: string }
  /** 公开网页嵌入：只允许公网 http(s)，放映页以沙箱 iframe 加载。 */
  | { kind: 'embed'; url: string }

/** 一份演示画布。 */
export interface PresentationDeck {
  id: number
  title: string
  /** 画布尺寸（与 PPT 画布同口径，16:9）。 */
  width: number
  height: number
  /** 背景色 #RRGGBB。 */
  background: string
  frames: PresentationFrame[]
  createdAt: string
  updatedAt: string
}
