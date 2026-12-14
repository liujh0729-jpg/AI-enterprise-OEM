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
  type FlowNode,
  type FlowPoint,
  type FlowPort,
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

function defaultSize(shape: FlowNode['shape']): { w: number; h: number } {
  if (shape === 'start' || shape === 'end') return { w: 140, h: 56 }
  if (shape === 'decision') return { w: 170, h: 110 }
  if (shape === 'connector') return { w: 64, h: 64 }
  if (shape === 'text') return { w: 200, h: 48 }
  if (shape === 'note') return { w: 180, h: 100 }
  if (shape === 'database') return { w: 150, h: 100 }
  return { w: 170, h: 76 }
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
  const fill = colorOf(raw.fill)
  const stroke = colorOf(raw.stroke)
  const textColor = colorOf(raw.textColor)
  const note = textOf(raw.note, FLOW_LIMITS.note)
  const link = hrefOf(raw.link)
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
    ...(Number.isFinite(Number(raw.z)) ? { z: Math.floor(Number(raw.z)) } : {}),
  }
}

function pointOf(raw: unknown): FlowPoint | null {
  if (!isRecord(raw)) return null
  const x = Number(raw.x)
  const y = Number(raw.y)
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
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
  const points = Array.isArray(raw.points)
    ? raw.points.map(pointOf).filter((item): item is FlowPoint => Boolean(item)).slice(0, 24)
    : []
  const label = textOf(raw.label, 200)
  return {
    id,
    from,
    to,
    ...(fromPort ? { fromPort } : {}),
    ...(toPort ? { toPort } : {}),
    router,
    ...(points.length ? { points } : {}),
    ...(label ? { label } : {}),
    ...(raw.dashed === true ? { dashed: true } : {}),
    ...(raw.arrowStart === true ? { arrowStart: true } : {}),
    arrowEnd: raw.arrowEnd !== false,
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
