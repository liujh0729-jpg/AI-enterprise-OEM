/** 原型卡片的规范模型、限制与错误。界面、工具与导出只读写这些类型。 */

export type PrototypeErrorField = 'id' | 'path' | 'format' | 'revision' | 'node' | 'page' | 'asset' | 'import' | 'raster' | 'pdf' | 'zip' | 'json'

export class PrototypeError extends Error {
  readonly code: string
  readonly field?: PrototypeErrorField

  constructor(code: string, message: string, field?: PrototypeErrorField) {
    super(message)
    this.name = 'PrototypeError'
    this.code = code
    if (field) this.field = field
  }
}

export const PROTOTYPE_LIMITS = {
  fileBytes: 200 * 1024 * 1024,
  decodedBytes: 512 * 1024 * 1024,
  records: 100_000,
  recordDecodedBytes: 64 * 1024 * 1024,
  strings: 1_000_000,
  stringBytes: 10 * 1024 * 1024,
  nodes: 1_000_000,
  pages: 5_000,
  docBytes: 64 * 1024 * 1024,
  assetBytes: 24 * 1024 * 1024,
  assetsTotalBytes: 256 * 1024 * 1024,
  text: 20_000,
  note: 100_000,
  ops: 200,
  textChanges: 50,
  title: 200,
  /** 单页原生 HTML / 样式片段的字符上限。 */
  pageHtml: 2_000_000,
  pageCss: 500_000,
} as const

export type PrototypeFormat = 'md' | 'text' | 'json' | 'svg' | 'png' | 'jpg' | 'pdf' | 'html' | 'zip'

export interface PrototypeAsset {
  sha256: string
  ext: 'png' | 'jpg'
  bytes: number
  width?: number
  height?: number
}

export interface PrototypeSource {
  kind: 'rp' | 'created'
  fileName?: string
  sha256?: string
  axureVersion?: number
  bytes?: number
  importedAt?: string
}

export interface PrototypeVariable {
  id: string
  name: string
  value: string
}

export interface NodeStyle {
  fill?: string
  stroke?: string
  strokeWidth?: number
  radius?: number
  borderTop?: boolean
  borderRight?: boolean
  borderBottom?: boolean
  borderLeft?: boolean
}

export interface TextStyle {
  fontFamily?: string
  fontSize?: number
  fontWeight?: number
  italic?: boolean
  underline?: boolean
  strikethrough?: boolean
  color?: string
  align?: 'left' | 'center' | 'right' | 'justify'
  verticalAlign?: 'top' | 'middle' | 'bottom'
  lineHeight?: number
}

import type { PrototypeAction, PrototypeIxCase, PrototypeInteraction } from './ix.ts'

export type { PrototypeAction, PrototypeIxCase, PrototypeInteraction }

export interface PrototypeNode {
  id: string
  type: 'rect' | 'shape' | 'text' | 'image' | 'input' | 'line' | 'table' | 'panel' | 'group' | 'frame' | 'hotspot'
  name?: string
  x: number
  y: number
  w: number
  h: number
  rotation?: number
  opacity?: number
  hidden?: boolean
  style?: NodeStyle
  text?: string
  textStyle?: TextStyle
  note?: string
  link?: { url: string; target?: '_blank' | '_self' }
  interactions?: PrototypeInteraction[]
  assetId?: string
  fit?: 'fill' | 'contain' | 'cover'
  inputType?: 'text' | 'textarea' | 'select' | 'checkbox' | 'radio'
  placeholder?: string
  value?: string
  options?: Array<{ label: string; value: string; selected?: boolean }>
  checked?: boolean
  multiple?: boolean
  x1?: number
  y1?: number
  x2?: number
  y2?: number
  rows?: Array<Array<{ text?: string; colspan?: number; rowspan?: number }>>
  clip?: boolean
  activeStateId?: string
  states?: Array<{ id: string; name: string; nodes: PrototypeNode[] }>
  children?: PrototypeNode[]
  src?: string
  native?: Record<string, unknown>
}

export interface PrototypePage {
  id: string
  name: string
  folder?: string[]
  width: number
  height: number
  background?: string
  notes?: string
  nodes: PrototypeNode[]
  /** 原生 HTML 页面（模板自带的设计）：渲染时经过安全清洗，节点仍可叠加在其上。 */
  html?: string
  /** 原生页面的样式片段（<style> 内容），与 html 一起清洗。 */
  css?: string
  interactions?: PrototypeInteraction[]
}

export interface ImportIssue {
  page?: string
  nodeId?: string
  kind: string
  detail?: string
}

export interface ImportReport {
  source: { fileName: string; sha256: string; bytes: number; axureVersion: number }
  counts: {
    pages: number
    masters: number
    widgets: number
    panels: number
    panelStates: number
    interactions: number
    images: number
  }
  unsupported: ImportIssue[]
  warnings: string[]
  createdAt: string
}

export interface PrototypeDoc {
  version: 1
  id: string
  title: string
  revision: number
  canvas: { width: number; height: number; background: string }
  pages: PrototypePage[]
  variables?: PrototypeVariable[]
  assets: Record<string, PrototypeAsset>
  /** 绑定的 OpenDesign 设计系统 id 与模板 id（可选，只影响默认样式与 AI 设计上下文）。 */
  design?: { systemId?: string; templateId?: string }
  source?: PrototypeSource
  importReport?: ImportReport
  createdAt: string
  updatedAt: string
}

export interface PrototypeSummaryItem {
  id: string
  title: string
  pageCount: number
  nodeCount: number
  updatedAt: string
  sourceKind: 'rp' | 'created'
  axureVersion?: number
  hasThumbnail: boolean
}

export interface PrototypeExportOptions {
  pageId?: string
  scale?: number
  background?: 'white' | 'theme'
  pageSize?: 'auto' | 'a4' | 'a3'
  orientation?: 'auto' | 'portrait' | 'landscape'
  includeNotes?: boolean
  includeInteractions?: boolean
  includePositions?: boolean
  singleFile?: boolean
}

export interface PrototypeExportResult {
  filename: string
  type: string
  body: string | Uint8Array
}

/**
 * 原型卡片用到的媒体生成能力（由 awbotdsh-api-link 的 awbotdshMediaApi 提供）。
 * 只声明本卡片实际调用的部分；插件未提供时字段缺失，调用方给出可行动错误。
 */
export interface PrototypeMediaBridge {
  imageGenerate?(
    input: { prompt: string; model?: string; size?: string; count?: number },
    signal: AbortSignal,
  ): Promise<{ model: string; images: Array<{ url?: string; path?: string }>; taskId?: string }>
}

export type PrototypeOp =
  | { op: 'addPage'; page: { id?: string; name: string; width?: number; height?: number } }
  | { op: 'renamePage'; pageId: string; name: string }
  | { op: 'removePage'; pageId: string }
  | { op: 'addNode'; pageId: string; parentId?: string; index?: number; node: PrototypeNode }
  | { op: 'updateNode'; pageId: string; nodeId: string; patch: NodePatch }
  | { op: 'moveNode'; pageId: string; nodeId: string; parentId?: string; index?: number }
  | { op: 'removeNode'; pageId: string; nodeId: string; recursive?: boolean }
  | { op: 'setPanelState'; pageId: string; panelId: string; stateId: string }
  | { op: 'setVariable'; name: string; value: string }

export interface NodePatch {
  name?: string
  text?: string
  note?: string
  x?: number
  y?: number
  w?: number
  h?: number
  rotation?: number
  opacity?: number
  hidden?: boolean
  style?: NodeStyle
  textStyle?: TextStyle
  link?: { url: string; target?: '_blank' | '_self' } | null
}

export interface TextChange {
  nodeId: string
  text?: string
  note?: string
}

/** AI 设计的一轮对话消息：只用于界面展示，不进入原型文档。 */
export interface DesignChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  ops?: number
  at: string
}
