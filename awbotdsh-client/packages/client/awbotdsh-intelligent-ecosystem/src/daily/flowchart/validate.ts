/**
 * 流程图归一化与校验。所有写入都先经过这里。
 */
import { randomUUID } from 'node:crypto'
import {
  FLOW_LIMITS,
  FlowError,
  isFlowShape,
  type FlowDoc,
  type FlowEdge,
  type FlowEdgeRole,
  type FlowGroup,
  type FlowNode,
  type FlowPhase,
  type FlowPoint,
  type FlowPort,
  type FlowRoutePreset,
  type FlowRouter,
} from './types.ts'

const PORTS: FlowPort[] = ['left', 'right', 'top', 'bottom']
const ROUTERS: FlowRouter[] = ['orthogonal', 'straight', 'curve']
const HREF = /^(https?:|mailto:)/i
const COLOR = /^#[0-9a-f]{3,8}$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function textOf(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, max) : ''
}

function num(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback
}

function colorOf(value: unknown): string | undefined {
  return typeof value === 'string' && COLOR.test(value) ? value : undefined
}

function hrefOf(value: unknown): string | undefined {
  const href = typeof value === 'string' ? value.trim().slice(0, 2000) : ''
  return href && HREF.test(href) ? href : undefined
}

/** 各形状的默认尺寸：尽量统一宽度和高度，只有本质不同的形状（圆点、文字、泳道）例外。 */
function defaultSize(shape: FlowNode['shape']): { w: number; h: number } {
  if (shape === 'connector' || shape === 'or') return { w: 64, h: 64 }
  if (shape === 'text') return { w: 160, h: 40 }
  if (shape === 'decision') return { w: 160, h: 96 }
  if (shape === 'start' || shape === 'end') return { w: 160, h: 56 }
  // 泳道是可调大小的底层容器，默认给一整条横向区域。
  if (shape === 'lane') return { w: 720, h: 220 }
  return { w: 160, h: 72 }
}

function normalizeNode(raw: unknown, path: string, ids: Set<string>, index: number): FlowNode {
  if (!isRecord(raw)) throw new FlowError('invalid_node', `${path} 必须是对象`, path)
  let id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 80) : randomUUID()
  if (ids.has(id)) {
    if (typeof raw.id === 'string' && raw.id.trim()) throw new FlowError('duplicate_id', `节点 ID 重复：${id}`, path)
    id = randomUUID()
  }
  ids.add(id)
  const shape = isFlowShape(raw.shape) ? raw.shape : 'process'
  const size = defaultSize(shape)
  // 泳道是背景容器：未显式指定层级时压到底层（z 最小），保证节点画在它上面。
  const z = Number.isFinite(Number(raw.z)) ? Math.floor(Number(raw.z)) : shape === 'lane' ? -10 : undefined
  const fill = colorOf(raw.fill)
  const stroke = colorOf(raw.stroke)
  const textColor = colorOf(raw.textColor)
  const note = textOf(raw.note, FLOW_LIMITS.note)
  const link = hrefOf(raw.link)
  const explanation = textOf(raw.explanation, 1200).trim()
  const sources = stringList(raw.sources, 20)
  return {
    id,
    shape,
    x: num(raw.x, 80 + index * 24, 0, FLOW_LIMITS.width),
    y: num(raw.y, 80 + index * 24, 0, FLOW_LIMITS.height),
    w: num(raw.w, size.w, 24, 1200),
    h: num(raw.h, size.h, 24, 800),
    text: textOf(raw.text, FLOW_LIMITS.text),
    ...(fill ? { fill } : {}),
    ...(stroke ? { stroke } : {}),
    ...(textColor ? { textColor } : {}),
    ...(Number.isFinite(Number(raw.fontSize)) ? { fontSize: num(raw.fontSize, 14, 8, 48) } : {}),
    ...(note ? { note } : {}),
    ...(link ? { link } : {}),
    ...(z !== undefined ? { z } : {}),
    ...(typeof raw.group === 'string' && /^[a-zA-Z0-9_-]{1,80}$/u.test(raw.group) ? { group: raw.group } : {}),
    ...(raw.align === 'left' || raw.align === 'right' ? { align: raw.align } : {}),
    ...(explanation ? { explanation } : {}),
    ...(sources.length ? { sources } : {}),
    ...(raw.variant === 'exception' ? { variant: 'exception' as const } : {}),
  }
}

const ROUTE_PRESETS = ['auto', 'straight', 'drop', 'outside-right', 'return-left', 'bottom-channel', 'up-channel'] as const
const EDGE_ROLES = ['main', 'branch', 'async', 'return', 'error'] as const

function stringList(raw: unknown, max: number, itemMax = 500): string[] {
  return Array.isArray(raw)
    ? raw.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      .map(item => item.slice(0, itemMax))
      .slice(0, max)
    : []
}

/** 阶段/分组：列区间限幅到 0..5，id 与标签必填。 */
function normalizeSpan(raw: unknown, field: 'phases' | 'groups'): FlowPhase | FlowGroup | null {
  if (!isRecord(raw)) return null
  const id = typeof raw.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/u.test(raw.id) ? raw.id : ''
  const label = textOf(raw.label, 200).trim()
  if (!id || !label) return null
  const col = (value: unknown): number => Math.min(5, Math.max(0, Math.floor(Number(value) || 0)))
  const fromCol = col(raw.fromCol)
  const toCol = Math.max(fromCol, col(raw.toCol))
  const variant = ['default', 'emphasis', 'security', 'dashed'].includes(String(raw.variant)) ? raw.variant as FlowPhase['variant'] : undefined
  if (field === 'groups') {
    const lane = textOf(raw.lane, 80)
    if (!lane) return null
    return { id, label, lane, fromCol, toCol, ...(variant ? { variant } : {}) }
  }
  return { id, label, fromCol, toCol, ...(variant ? { variant } : {}) }
}

function pointOf(raw: unknown): FlowPoint | null {
  if (!isRecord(raw)) return null
  const x = Number(raw.x)
  const y = Number(raw.y)
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
}

/** 标签偏移只做视觉微调：限幅避免文档里出现离谱坐标把标签甩出画布。 */
const LABEL_OFFSET_LIMIT = 2000

function labelOffsetOf(raw: unknown): FlowPoint | undefined {
  const point = pointOf(raw)
  if (!point) return undefined
  const x = Math.round(Math.min(LABEL_OFFSET_LIMIT, Math.max(-LABEL_OFFSET_LIMIT, point.x)))
  const y = Math.round(Math.min(LABEL_OFFSET_LIMIT, Math.max(-LABEL_OFFSET_LIMIT, point.y)))
  return x || y ? { x, y } : undefined
}

function normalizeEdge(raw: unknown, path: string, nodeIds: Set<string>, seen: Set<string>): FlowEdge {
  if (!isRecord(raw)) throw new FlowError('invalid_edge', `${path} 必须是对象`, path)
  const from = typeof raw.from === 'string' ? raw.from : ''
  const to = typeof raw.to === 'string' ? raw.to : ''
  if (!nodeIds.has(from) || !nodeIds.has(to)) throw new FlowError('dangling_edge', `连线端点不存在：${from} → ${to}`, path)
  let id = typeof raw.id === 'string' && raw.id ? raw.id.trim().slice(0, 80) : randomUUID()
  if (seen.has(id)) id = randomUUID()
  seen.add(id)
  const fromPort = PORTS.includes(raw.fromPort as FlowPort) ? raw.fromPort as FlowPort : undefined
  const toPort = PORTS.includes(raw.toPort as FlowPort) ? raw.toPort as FlowPort : undefined
  const router = ROUTERS.includes(raw.router as FlowRouter) ? raw.router as FlowRouter : 'orthogonal'
  // 拐点只保留有限数值的坐标，并限幅到画布范围内；超出上限的部分截断。
  const points = Array.isArray(raw.points)
    ? raw.points
      .map(pointOf)
      .filter((item): item is FlowPoint => Boolean(item))
      .map(item => ({ x: Math.min(FLOW_LIMITS.width, Math.max(0, item.x)), y: Math.min(FLOW_LIMITS.height, Math.max(0, item.y)) }))
      .slice(0, FLOW_LIMITS.points)
    : []
  const label = textOf(raw.label, 200)
  const labelOffset = labelOffsetOf(raw.labelOffset)
  return {
    id,
    from,
    to,
    ...(fromPort ? { fromPort } : {}),
    ...(toPort ? { toPort } : {}),
    router,
    ...(points.length ? { points } : {}),
    ...(label ? { label } : {}),
    ...(labelOffset ? { labelOffset } : {}),
    ...(raw.dashed === true ? { dashed: true } : {}),
    ...(raw.arrowStart === true ? { arrowStart: true } : {}),
    arrowEnd: raw.arrowEnd !== false,
    ...(EDGE_ROLES.includes(raw.role as never) ? { role: raw.role as FlowEdgeRole } : {}),
    ...(ROUTE_PRESETS.includes(raw.route as never) ? { route: raw.route as FlowRoutePreset } : {}),
  }
}

export function newFlowDoc(title: string): FlowDoc {
  const now = new Date().toISOString()
  const clean = title.trim().slice(0, 200) || '未命名流程图'
  return {
    version: 1,
    id: randomUUID(),
    title: clean,
    revision: 0,
    width: 1200,
    height: 800,
    background: '#ffffff',
    nodes: [
      { id: 'start', shape: 'start', x: 480, y: 80, w: 160, h: 56, text: '开始' },
      { id: 'process', shape: 'process', x: 470, y: 220, w: 180, h: 80, text: '处理步骤' },
      { id: 'end', shape: 'end', x: 480, y: 380, w: 160, h: 56, text: '结束' },
    ],
    edges: [
      { id: 'e1', from: 'start', to: 'process', router: 'orthogonal', arrowEnd: true },
      { id: 'e2', from: 'process', to: 'end', router: 'orthogonal', arrowEnd: true },
    ],
    createdAt: now,
    updatedAt: now,
  }
}

export function normalizeFlowDoc(input: unknown, options: { id?: string; title?: string; now?: string } = {}): FlowDoc {
  if (!isRecord(input)) throw new FlowError('invalid_document', '流程图文档必须是 JSON 对象', '')
  const nodesRaw = Array.isArray(input.nodes) ? input.nodes : []
  const edgesRaw = Array.isArray(input.edges) ? input.edges : []
  if (nodesRaw.length > FLOW_LIMITS.nodes) throw new FlowError('too_many_nodes', `节点数量超过 ${FLOW_LIMITS.nodes}`, 'nodes')
  if (edgesRaw.length > FLOW_LIMITS.edges) throw new FlowError('too_many_edges', `连线数量超过 ${FLOW_LIMITS.edges}`, 'edges')
  const ids = new Set<string>()
  const nodes = nodesRaw.map((item, index) => normalizeNode(item, `nodes[${index}]`, ids, index))
  const seen = new Set<string>()
  const edges = edgesRaw.map((item, index) => normalizeEdge(item, `edges[${index}]`, ids, seen))
  const now = options.now ?? new Date().toISOString()
  const createdAt = typeof input.createdAt === 'string' && !Number.isNaN(Date.parse(input.createdAt)) ? new Date(input.createdAt).toISOString() : now
  const updatedAt = typeof input.updatedAt === 'string' && !Number.isNaN(Date.parse(input.updatedAt)) ? new Date(input.updatedAt).toISOString() : now
  const phases = Array.isArray(input.phases)
    ? input.phases.map(item => normalizeSpan(item, 'phases')).filter((item): item is FlowPhase => item !== null).slice(0, 20)
    : []
  const groups = Array.isArray(input.groups)
    ? input.groups.map(item => normalizeSpan(item, 'groups')).filter((item): item is FlowGroup => item !== null).slice(0, 40)
    : []
  const nodeIds = new Set(nodes.map(node => node.id))
  const mainPath = Array.isArray(input.mainPath)
    ? input.mainPath.filter((id): id is string => typeof id === 'string' && nodeIds.has(id)).filter((id, index, list) => list.indexOf(id) === index).slice(0, FLOW_LIMITS.nodes)
    : []
  return {
    version: 1,
    id: options.id ?? (typeof input.id === 'string' && input.id ? input.id.trim().slice(0, 80) : randomUUID()),
    title: options.title ?? (textOf(input.title, 200).trim() || '未命名流程图'),
    revision: Math.max(0, Math.floor(Number(input.revision) || 0)),
    width: num(input.width, 1200, 200, FLOW_LIMITS.width),
    height: num(input.height, 800, 200, FLOW_LIMITS.height),
    background: colorOf(input.background) ?? '#ffffff',
    nodes,
    edges,
    ...(phases.length ? { phases } : {}),
    ...(groups.length ? { groups } : {}),
    ...(mainPath.length >= 2 ? { mainPath } : {}),
    createdAt,
    updatedAt,
  }
}

export function cloneFlowDoc(doc: FlowDoc): FlowDoc {
  return structuredClone(doc)
}

export function flowNodeIndex(doc: FlowDoc): Map<string, FlowNode> {
  return new Map(doc.nodes.map(node => [node.id, node]))
}

export function flowBounds(doc: FlowDoc): { width: number; height: number } {
  let maxX = 0
  let maxY = 0
  for (const node of doc.nodes) {
    maxX = Math.max(maxX, node.x + node.w)
    maxY = Math.max(maxY, node.y + node.h)
  }
  return { width: Math.max(doc.width, maxX + 80), height: Math.max(doc.height, maxY + 80) }
}
