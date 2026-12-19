/**
 * 自动布局适配层：FlowDoc ↔ Archify workflow IR，以及布局收据到 FlowDoc 的回写。
 * Archify 的源码原样放在 ./vendor/archify，本文件只消费 compileWorkflow 的返回值。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { FlowError } from '../types.ts'
import type { FlowDoc, FlowEdge, FlowNode, FlowPort, FlowShape } from '../types.ts'
import { archifyVendorRoot, loadArchifyModule } from './archify-vendor.ts'

// 上游 .mjs 无类型声明；checkJs 关闭，只按运行时契约调用。
// 从部署后的 vendor 目录动态加载，避免打包内联后 import.meta.url 失效。
interface WorkflowCompiler { compileWorkflow: (options: { workflow: ArchifyWorkflow; qualityProfile: string }) => unknown }
interface SharedCli { renderDiagramHtml: unknown }

let compiledModules: Promise<{ compileWorkflow: WorkflowCompiler['compileWorkflow'] }> | undefined
function compiler (): Promise<{ compileWorkflow: WorkflowCompiler['compileWorkflow'] }> {
  compiledModules ??= loadArchifyModule<WorkflowCompiler>('renderers/workflow/workflow-compiler.mjs')
  return compiledModules
}

let cliModule: Promise<SharedCli> | undefined
function sharedCli (): Promise<SharedCli> {
  cliModule ??= loadArchifyModule<SharedCli>('renderers/shared/cli.mjs')
  return cliModule
}

/** Archify 的语义类别，决定节点/图例配色。 */
type ArchifyKind = 'frontend' | 'backend' | 'database' | 'cloud' | 'security' | 'messagebus' | 'external'

interface ArchifyLane { id: string; label: string; variant?: 'normal' | 'exception' }
interface ArchifySource { path: string; line?: number; label?: string }
interface ArchifyNode { id: string; lane: string; col: number; type: ArchifyKind; label: string; explanation?: string; sources?: ArchifySource[] }
interface ArchifyEdge { id: string; from: string; to: string; label?: string; role?: string; route?: string }
interface ArchifyPhase { id: string; label: string; fromCol: number; toCol: number; variant?: string }
interface ArchifyGroup { id: string; label: string; lane: string; fromCol: number; toCol: number; variant?: string }
export interface ArchifyWorkflow {
  schema_version: 2
  diagram_type: 'workflow'
  meta: { title: string; output: string; quality_profile: 'standard' | 'showcase' }
  lanes: ArchifyLane[]
  phases?: ArchifyPhase[]
  groups?: ArchifyGroup[]
  mainPath?: string[]
  nodes: ArchifyNode[]
  edges: ArchifyEdge[]
}

interface LayoutDiagnostic {
  code?: string
  severity?: string
  message?: string
}

export interface LayoutReceipt {
  ok: boolean
  viewBox?: [number, number]
  nodes?: Array<{ id: string; x: number; y: number; width: number; height: number }>
  edges?: Array<{ id?: string; from: string; to: string; points: Array<[number, number]> }>
  labels?: Array<{ edge: string; x: number; y: number; width: number; height: number }>
  diagnostics?: LayoutDiagnostic[]
}

export interface CompiledLayout extends LayoutReceipt {
  svg?: string
}

export interface LayoutOutcome {
  doc: FlowDoc
  receipt: LayoutReceipt
  warnings: string[]
}

const SHAPE_KIND: Record<FlowShape, ArchifyKind> = {
  start: 'frontend',
  end: 'frontend',
  process: 'backend',
  decision: 'security',
  io: 'messagebus',
  document: 'external',
  database: 'database',
  connector: 'cloud',
  note: 'external',
  text: 'external',
  manual: 'backend',
  preparation: 'backend',
  delay: 'messagebus',
  display: 'frontend',
  'off-page': 'external',
  merge: 'backend',
  or: 'security',
  'data-storage': 'database',
  'manual-input': 'backend',
  lane: 'external',
}

/** Archify 的 id 必须是字母开头的标识符；其余字符折叠为下划线。 */
function archifyId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, '_')
  return /^[a-zA-Z]/.test(cleaned) ? cleaned : `n_${cleaned}`
}

/**
 * 分层：先用 DFS 识别回边（指向递归栈中节点的边），移除后做 Kahn 拓扑 + 最长路径定列，
 * 封顶 5（Archify 的逻辑列上限）。回边不参与列约束，否则会把上游节点推到最右列。
 */
function rankNodes(doc: FlowDoc, laneOf: Map<string, string>): Map<string, number> {
  const ids = doc.nodes.map(node => node.id)
  const outgoing = new Map<string, string[]>(ids.map(id => [id, []]))
  for (const edge of doc.edges) {
    if (!outgoing.has(edge.from) || !outgoing.has(edge.to)) continue
    outgoing.get(edge.from)!.push(edge.to)
  }
  const back = new Set<string>()
  const state = new Map<string, 0 | 1 | 2>() // 0 未访问，1 栈中，2 完成
  const visit = (id: string): void => {
    state.set(id, 1)
    for (const next of outgoing.get(id) ?? []) {
      const seen = state.get(next) ?? 0
      if (seen === 1) back.add(`${id}->${next}`)
      else if (seen === 0) visit(next)
    }
    state.set(id, 2)
  }
  for (const id of ids) if ((state.get(id) ?? 0) === 0) visit(id)

  const indegree = new Map<string, number>(ids.map(id => [id, 0]))
  const forward = new Map<string, string[]>(ids.map(id => [id, []]))
  for (const [from, targets] of outgoing) {
    for (const to of targets) {
      if (back.has(`${from}->${to}`)) continue
      forward.get(from)!.push(to)
      indegree.set(to, indegree.get(to)! + 1)
    }
  }
  const topo: string[] = []
  const queue = ids.filter(id => indegree.get(id) === 0)
  while (queue.length) {
    const id = queue.shift()!
    topo.push(id)
    for (const next of forward.get(id) ?? []) {
      indegree.set(next, indegree.get(next)! - 1)
      if (indegree.get(next) === 0) queue.push(next)
    }
  }
  const rank = new Map<string, number>(ids.map(id => [id, 0]))
  for (const id of topo) {
    const base = rank.get(id) ?? 0
    for (const next of forward.get(id) ?? []) {
      const candidate = Math.min(5, base + 1)
      if ((rank.get(next) ?? 0) < candidate) rank.set(next, candidate)
    }
  }
  // 同一层且同泳道的节点按拓扑顺序逐列顺延，避免 Archify 把同格节点叠在一起；
  // 顺延只会向右，不破坏正向边的单调性（不同泳道的同列节点不冲突）。
  const settleOrder = [...topo, ...ids.filter(id => !topo.includes(id))]
  for (let pass = 0; pass < ids.length; pass += 1) {
    let moved = false
    const occupied = new Set<string>()
    for (const id of settleOrder) {
      const lane = laneOf.get(id) ?? 'main'
      let col = rank.get(id) ?? 0
      if (occupied.has(`${lane}:${col}`) && col < 5) {
        col += 1
        rank.set(id, col)
        moved = true
      }
      occupied.add(`${lane}:${col}`)
    }
    if (!moved) break
  }
  return rank
}

/**
 * 来源证据：把 `path`、`path:line` 或 `path:line-end` 解析成 Archify 的 sourceReferences。
 * Archify 每条来源最多 3 个，path 最长 240，label 最长 48。
 */
export function archifySources(sources: string[] | undefined): ArchifySource[] {
  if (!sources?.length) return []
  return sources.slice(0, 3).map((raw, index) => {
    const match = /^(.*?)(?::(\d+)(?:-(\d+))?)?$/u.exec(raw.trim()) ?? []
    const path = (match[1] || raw).slice(0, 240) || 'unknown'
    const line = Number(match[2])
    return {
      path,
      ...(Number.isInteger(line) && line > 0 ? { line } : {}),
      label: `证据 ${index + 1}`.slice(0, 48),
    }
  })
}

/** 泳道容器：lane 形状，或压在最底层（z<0）的大矩形——旧模板用后者画泳道。 */
function isLaneContainer(node: FlowNode): boolean {
  return node.shape === 'lane' || ((node.z ?? 0) < 0 && node.w * node.h >= 40_000)
}

/**
 * FlowDoc → Archify workflow。
 * 泳道容器作为 Archify 的 lane：落在其矩形内的节点归入该泳道，其余进默认泳道。
 */
export function toArchifyWorkflow(doc: FlowDoc, options: { title?: string } = {}): ArchifyWorkflow {
  const containers = doc.nodes
    .filter(isLaneContainer)
    .sort((a, b) => a.y - b.y || a.x - b.x)
  const lanes: ArchifyLane[] = containers.map(node => ({
    id: archifyId(`lane_${node.id}`),
    label: node.text || node.id,
    ...(node.variant === 'exception' ? { variant: 'exception' as const } : {}),
  }))
  if (!lanes.length) lanes.push({ id: 'main', label: doc.title || 'main' })

  const laneOf = new Map<string, string>()
  for (const node of doc.nodes) {
    if (isLaneContainer(node)) continue
    const cx = node.x + node.w / 2
    const cy = node.y + node.h / 2
    const owner = containers
      .filter(candidate => cx >= candidate.x && cx <= candidate.x + candidate.w && cy >= candidate.y && cy <= candidate.y + candidate.h)
      .sort((a, b) => a.w * a.h - b.w * b.h)[0]
    laneOf.set(node.id, owner ? archifyId(`lane_${owner.id}`) : (lanes[0]?.id ?? 'main'))
  }

  const ranks = rankNodes(doc, laneOf)
  const nodes: ArchifyNode[] = doc.nodes
    .filter(node => !isLaneContainer(node))
    .map(node => ({
      id: archifyId(node.id),
      lane: laneOf.get(node.id) ?? 'main',
      col: ranks.get(node.id) ?? 0,
      type: SHAPE_KIND[node.shape] ?? 'backend',
      label: (node.text || node.id).slice(0, 200),
      ...(node.explanation ? { explanation: node.explanation.slice(0, 1200) } : {}),
      ...(archifySources(node.sources).length ? { sources: archifySources(node.sources) } : {}),
    }))

  const nodeIds = new Set(nodes.map(node => node.id))
  const edges: ArchifyEdge[] = doc.edges
    .map((edge, index) => ({
      id: `e${index}`,
      from: archifyId(edge.from),
      to: archifyId(edge.to),
      ...(edge.label ? { label: edge.label.slice(0, 200) } : {}),
      ...(edge.role ? { role: edge.role } : {}),
      ...(edge.route && edge.route !== 'auto' ? { route: edge.route } : {}),
    }))
    .filter(edge => nodeIds.has(edge.from) && nodeIds.has(edge.to))

  // 作者显式给出的语义优先；没有时才从拓扑推导。
  const phases = doc.phases?.length ? doc.phases : archifyPhases(nodes, doc)
  const groups: ArchifyGroup[] = (doc.groups ?? []).map(group => ({
    id: group.id, label: group.label, lane: group.lane,
    fromCol: group.fromCol, toCol: group.toCol,
    ...(group.variant ? { variant: group.variant } : {}),
  }))
  const mainPath = doc.mainPath?.length
    ? doc.mainPath.map(id => archifyId(id)).filter(id => nodeIds.has(id))
    : archifyMainPath(edges, nodes)

  return {
    schema_version: 2,
    diagram_type: 'workflow',
    meta: {
      title: (options.title ?? doc.title ?? 'flowchart').slice(0, 200),
      output: 'flowchart.html',
      quality_profile: 'standard',
    },
    lanes,
    ...(phases.length ? { phases } : {}),
    ...(groups.length ? { groups } : {}),
    ...(mainPath.length >= 2 ? { mainPath } : {}),
    nodes,
    edges,
  }
}

/**
 * 阶段：把列区间按连续、非空的列区间切成阶段，标签取该区间内首个节点所在泳道名 + 序号。
 * 只有列跨度 ≥ 2 时才给出阶段，单列图不需要阶段头。
 */
function archifyPhases(nodes: ArchifyNode[], doc: FlowDoc): ArchifyPhase[] {
  const columns = [...new Set(nodes.map(node => node.col))].sort((a, b) => a - b)
  if (columns.length < 2 || columns[columns.length - 1]! - columns[0]! < 2) return []
  const first = columns[0]!
  const last = columns[columns.length - 1]!
  const middle = Math.floor((first + last) / 2)
  return [
    { id: 'phase_intake', label: doc.title ? `${doc.title} · 前置` : '前置', fromCol: first, toCol: middle },
    { id: 'phase_execute', label: '执行与产出', fromCol: middle + 1, toCol: last },
  ].filter(phase => phase.toCol >= phase.fromCol)
}

/**
 * 主路径：从入度 0 的节点出发，每步沿列号严格增大的正向边走到最远可达节点。
 * 用于 Archify 校验“快乐路径”是否连续、是否逆流。
 */
function archifyMainPath(edges: ArchifyEdge[], nodes: ArchifyNode[]): string[] {
  const col = new Map(nodes.map(node => [node.id, node.col]))
  const incoming = new Set(edges.map(edge => edge.to))
  const roots = nodes.filter(node => !incoming.has(node.id)).sort((a, b) => a.col - b.col)
  const start = roots[0] ?? nodes.slice().sort((a, b) => a.col - b.col)[0]
  if (!start) return []
  const path = [start.id]
  const visited = new Set(path)
  let current = start.id
  for (;;) {
    const next = edges
      .filter(edge => edge.from === current && !visited.has(edge.to) && (col.get(edge.to) ?? 0) > (col.get(current) ?? 0))
      .sort((a, b) => (col.get(a.to) ?? 0) - (col.get(b.to) ?? 0))[0]
    if (!next) break
    path.push(next.to)
    visited.add(next.to)
    current = next.to
  }
  return path
}

/** 调用 Archify 编译器；失败不抛出，把诊断留给调用方决定。 */
export async function compile(doc: FlowDoc, options: { title?: string } = {}): Promise<CompiledLayout> {
  const workflow = toArchifyWorkflow(doc, options)
  if (!workflow.nodes.length) {
    return { ok: true, nodes: [], edges: [], labels: [], diagnostics: [] }
  }
  try {
    const { compileWorkflow } = await compiler()
    const compiled = compileWorkflow({ workflow, qualityProfile: workflow.meta.quality_profile }) as {
      ok: boolean
      svg?: string
      error?: string
      diagnostics?: LayoutDiagnostic[]
      receipt?: LayoutReceipt
    }
    return {
      ok: compiled.ok,
      ...(compiled.svg ? { svg: compiled.svg } : {}),
      ...(compiled.receipt ?? {}),
      diagnostics: compiled.diagnostics ?? compiled.receipt?.diagnostics ?? [],
    }
  } catch (error) {
    return {
      ok: false,
      diagnostics: [{ code: 'layout/exception', severity: 'error', message: error instanceof Error ? error.message : String(error) }],
    }
  }
}

function portOf(from: { x: number; y: number; width: number; height: number }, to: { x: number; y: number; width: number; height: number }): FlowPort {
  const dx = (to.x + to.width / 2) - (from.x + from.width / 2)
  const dy = (to.y + to.height / 2) - (from.y + from.height / 2)
  return Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : (dy >= 0 ? 'bottom' : 'top')
}

/**
 * 把布局收据写回 FlowDoc：节点位置/尺寸、连线折点与标签偏移。
 * 先按原 id 映射回写，Archify 改名后的 id 通过 archifyId 反查。
 */
export function applyLayout(doc: FlowDoc, receipt: LayoutReceipt): FlowDoc {
  const originalRects = new Map(doc.nodes.map(node => [node.id, [node.x, node.y, node.w, node.h] as const]))
  const byArchifyId = new Map(doc.nodes.map(node => [archifyId(node.id), node]))
  const placed = new Map<string, { x: number; y: number; width: number; height: number }>()
  for (const entry of receipt.nodes ?? []) {
    const node = byArchifyId.get(entry.id)
    if (!node) continue
    placed.set(node.id, entry)
    node.x = Math.round(entry.x)
    node.y = Math.round(entry.y)
    node.w = Math.round(entry.width)
    node.h = Math.round(entry.height)
  }
  // 泳道容器不参与 Archify 布局：按其成员节点的包络重新框定，保持“容器”语义。
  // 归属按原始矩形计算（此时成员已移动、容器仍是旧框），与 toArchifyWorkflow 的判定一致。
  for (const container of doc.nodes.filter(isLaneContainer)) {
    const [originX, originY, originW, originH] = originalRects.get(container.id) ?? [container.x, container.y, container.w, container.h]
    const members = doc.nodes.filter(node => {
      if (node === container || isLaneContainer(node)) return false
      const [x, y, w, h] = originalRects.get(node.id) ?? [node.x, node.y, node.w, node.h]
      const cx = x + w / 2
      const cy = y + h / 2
      return cx >= originX && cx <= originX + originW && cy >= originY && cy <= originY + originH
    })
    if (!members.length) continue
    const left = Math.min(...members.map(node => node.x))
    const top = Math.min(...members.map(node => node.y))
    const right = Math.max(...members.map(node => node.x + node.w))
    const bottom = Math.max(...members.map(node => node.y + node.h))
    const pad = 24
    container.x = Math.max(0, left - pad)
    container.y = Math.max(0, top - pad)
    container.w = right - left + pad * 2
    container.h = bottom - top + pad * 2
  }
  const edgesById = new Map<string, FlowEdge>()
  doc.edges.forEach((edge, index) => edgesById.set(`e${index}`, edge))
  for (const entry of receipt.edges ?? []) {
    const edge = entry.id ? edgesById.get(entry.id) : undefined
    if (!edge) continue
    const from = placed.get(edge.from)
    const to = placed.get(edge.to)
    const points = entry.points.slice(1, -1).map(([x, y]) => ({ x: Math.round(x), y: Math.round(y) }))
    if (points.length) edge.points = points
    else delete edge.points
    if (from && to) {
      edge.fromPort = portOf(from, to)
      edge.toPort = portOf(to, from)
    }
  }
  const labels = new Map((receipt.labels ?? []).map(label => [label.edge, label]))
  for (const [id, edge] of edgesById) {
    const label = labels.get(id)
    if (!label || !edge.label) continue
    const mid = edgeMidpoint(doc, edge)
    if (!mid) continue
    const dx = Math.round(label.x + label.width / 2 - mid.x)
    const dy = Math.round(label.y + label.height / 2 - mid.y)
    if (dx || dy) edge.labelOffset = { x: dx, y: dy }
    else delete edge.labelOffset
  }
  return doc
}

function edgeMidpoint(doc: FlowDoc, edge: FlowEdge): { x: number; y: number } | null {
  const from = doc.nodes.find(node => node.id === edge.from)
  const to = doc.nodes.find(node => node.id === edge.to)
  if (!from || !to) return null
  return { x: (from.x + from.w / 2 + to.x + to.w / 2) / 2, y: (from.y + from.h / 2 + to.y + to.h / 2) / 2 }
}

/** 诊断转中文提示；错误级诊断整体抛 FlowError，避免把半成品布局写进文档。 */
export function describeDiagnostics(receipt: LayoutReceipt): string[] {
  return (receipt.diagnostics ?? []).map(item => `${item.code ?? 'layout'}: ${item.message ?? ''}`.trim())
}

const LAYOUT_ERRORS: Record<string, string> = {
  'workflow/node-overlap': '节点重叠',
  'workflow/node-outside-lane': '节点超出泳道',
  'workflow/column-capacity': '列容量不足',
  'workflow/viewbox-capacity': '画布容量不足',
  'workflow/route-preset-conflict': '连线走线与约束冲突',
  'workflow/explicit-pin-conflict': '固定坐标冲突',
  'workflow/vertical-stack-clearance': '垂直堆叠间距不足',
}

/** 作者的路由预设是硬约束；不可行时降级为自动走线并明确告知，而不是整篇失败。 */
async function compileWithRelaxedRoutes(doc: FlowDoc, options: { title?: string }): Promise<CompiledLayout> {
  const compiled = await compile(doc, options)
  const conflict = !compiled.ok
    && (compiled.diagnostics ?? []).some(item => item.code === 'workflow/route-preset-conflict' || item.code === 'workflow/explicit-pin-conflict')
  if (!conflict) return compiled
  const relaxed: FlowDoc = {
    ...structuredClone(doc),
    edges: doc.edges.map(({ route: _route, ...edge }) => edge),
  }
  const retried = await compile(relaxed, options)
  if (!retried.ok) return compiled
  return {
    ...retried,
    diagnostics: [
      ...(retried.diagnostics ?? []),
      { code: 'layout/route-relaxed', severity: 'warning', message: '作者指定的路由预设不可行，已改用自动走线。' },
    ],
  }
}

/** 对外的自动布局入口：成功返回新文档，失败抛带诊断摘要的 FlowError。 */
export async function autoLayout(doc: FlowDoc, options: { title?: string } = {}): Promise<LayoutOutcome> {
  const compiled = await compileWithRelaxedRoutes(doc, options)
  if (!compiled.ok) {
    const first = (compiled.diagnostics ?? []).find(item => item.severity !== 'warning' && item.code)
    const code = first?.code ?? 'layout/failed'
    const friendly = LAYOUT_ERRORS[code] ?? '自动布局失败'
    throw new FlowError(code, `${friendly}：${first?.message ?? '未知原因'}`, 'layout')
  }
  const next = applyLayout(structuredClone(doc), compiled)
  const warnings = (compiled.diagnostics ?? []).filter(item => item.severity === 'warning').map(item => item.message ?? item.code ?? '')
  return { doc: next, receipt: compiled, warnings }
}

let cachedTemplate: string | null = null

function viewerTemplate(): string {
  cachedTemplate ??= readFileSync(join(archifyVendorRoot(), 'assets', 'template.html'), 'utf8')
  return cachedTemplate
}

/**
 * 导出交互式 HTML 查看器：Archify 的自包含模板 + 编译好的 SVG。
 * 支持聚焦、搜索、语义护照、深色/浅色主题与导出，单文件离线可用。
 */
export async function renderViewerHtml(doc: FlowDoc, options: { title?: string } = {}): Promise<string> {
  const compiled = await compileWithRelaxedRoutes(doc, options)
  if (!compiled.ok || !compiled.svg) {
    const first = (compiled.diagnostics ?? []).find(item => item.code)
    throw new FlowError(first?.code ?? 'layout/failed', `无法生成查看器：${first?.message ?? '布局失败'}`, 'viewer')
  }
  const workflow = toArchifyWorkflow(doc, options)
  // 上游 .mjs 的参数类型由 TS 从默认值推断（diagram 推断为 null），这里断言为运行时契约。
  const { renderDiagramHtml } = await sharedCli()
  const render = renderDiagramHtml as unknown as (options: {
    template: string
    diagramType: string
    meta: ArchifyWorkflow['meta']
    svg: string
    cards: unknown[]
    diagram: ArchifyWorkflow
  }) => string
  return render({
    template: viewerTemplate(),
    diagramType: 'workflow',
    meta: workflow.meta,
    svg: compiled.svg,
    cards: [],
    diagram: workflow,
  })
}

export type { FlowNode }
