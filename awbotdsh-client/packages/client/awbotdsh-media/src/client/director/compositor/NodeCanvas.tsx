/**
 * 节点画布：网格背景、贝塞尔连线、节点（标题 + 输入/输出插槽）、缩放/平移、
 * 框选、拖拽节点与拖拽连线。
 *
 * 全部 props 驱动：图数据、视口、选中集与后续操作都通过回调交回上层；
 * 本组件只持有一次拖拽过程内的临时状态。几何计算在 `node-graph.ts`。
 */

import { createElement, useCallback, useRef, useState, type PointerEvent, type WheelEvent } from 'react'
import type { StageCompositor, StageCompositorLink, StageCompositorNode } from '../../../contract/stage.ts'
import { cx } from '../../blender-ui/shared.ts'
import {
  NODE_WIDTH,
  NODE_HEADER,
  effectiveFromSocket,
  effectiveToSocket,
  hitTestSocket,
  linkAnchors,
  linkKey,
  linkPath,
  nodeMetrics,
  nodeTypeOf,
  nodesInRect,
  panBy,
  rectFromPoints,
  screenToWorld,
  socketAnchor,
  zoomAt,
  type Rect,
  type SocketHit,
  type Viewport,
} from './node-graph.ts'
import styles from './compositor.module.css'

/** 画布需要的图、视口、选中与回调。 */
export interface NodeCanvasProps {
  readonly graph: StageCompositor
  readonly viewport: Viewport
  /** 选中的节点 id。 */
  readonly selection: readonly string[]
  /** 选中的连线键（`linkKey`）。 */
  readonly selectedLinks?: readonly string[]
  readonly onViewportChange: (viewport: Viewport) => void
  readonly onSelectionChange: (ids: readonly string[]) => void
  readonly onLinkSelect?: (key: string | undefined) => void
  /** 节点被拖动结束（世界坐标增量）。 */
  readonly onMoveNodes: (ids: readonly string[], delta: { readonly x: number; readonly y: number }) => void
  /** 拖出一条新连线（输出 → 输入）。 */
  readonly onConnect: (link: StageCompositorLink) => void
  /** 断开连线。 */
  readonly onDisconnect?: (link: StageCompositorLink) => void
  /** 双击节点（例如打开属性）。 */
  readonly onNodeDoubleClick?: (id: string) => void
  readonly emptyText?: string
}

type DragState =
  | { readonly kind: 'none' }
  | { readonly kind: 'pan'; readonly startX: number; readonly startY: number; readonly origin: Viewport }
  | {
    readonly kind: 'nodes'
    readonly startX: number
    readonly startY: number
    readonly ids: readonly string[]
  }
  | { readonly kind: 'box'; readonly startX: number; readonly startY: number; readonly currentX: number; readonly currentY: number; readonly additive: boolean }
  | { readonly kind: 'link'; readonly from: SocketHit; readonly currentX: number; readonly currentY: number }

function socketClass (kind: string): string {
  if (kind === 'mask') return cx(styles, 'socketMask')
  if (kind === 'color') return cx(styles, 'socketColor')
  return cx(styles, 'socketImage')
}

function nodeTitle (node: StageCompositorNode): string {
  return nodeTypeOf(node.type)?.label ?? node.type
}

/** 节点卡片：标题栏与插槽行。 */
function NodeCard (props: {
  readonly node: StageCompositorNode
  readonly selected: boolean
  readonly boxed: boolean
  readonly connectedInputs: ReadonlySet<string>
  readonly connectedOutputs: ReadonlySet<string>
  readonly viewport: Viewport
}): ReturnType<typeof createElement> {
  const { node, viewport } = props
  const definition = nodeTypeOf(node.type)
  const metrics = nodeMetrics(node)
  const rows = Math.max(definition?.inputs.length ?? 0, definition?.outputs.length ?? 0, 1)
  const rowsOut: ReturnType<typeof createElement>[] = []
  for (let index = 0; index < rows; index += 1) {
    const input = definition?.inputs[index]
    const output = definition?.outputs[index]
    rowsOut.push(createElement('div', { key: `row-${index}`, className: cx(styles, 'socketRow') },
      input === undefined
        ? null
        : createElement('span', {
          key: `in-${input.id}`,
          className: cx(styles, 'socketDot', 'socketDotInput', socketClass(input.kind), props.connectedInputs.has(input.id) && 'socketConnected'),
          'data-socket': input.id,
          'data-direction': 'input',
          title: `${input.label}（${input.kind}）`,
        }),
      input === undefined ? null : createElement('span', { key: `in-label-${input.id}` }, input.label),
      createElement('span', { key: 'spacer', className: cx(styles, 'socketSpacer') }),
      output === undefined ? null : createElement('span', { key: `out-label-${output.id}` }, output.label),
      output === undefined
        ? null
        : createElement('span', {
          key: `out-${output.id}`,
          className: cx(styles, 'socketDot', 'socketDotOutput', socketClass(output.kind), props.connectedOutputs.has(output.id) && 'socketConnected'),
          'data-socket': output.id,
          'data-direction': 'output',
          title: `${output.label}（${output.kind}）`,
        }),
    ))
  }
  return createElement('div', {
    className: cx(styles, 'node', props.selected && 'nodeSelected', props.boxed && 'nodeBoxed'),
    'data-node': node.id,
    style: {
      width: NODE_WIDTH,
      height: metrics.height,
      transform: `translate(${node.position.x}px, ${node.position.y}px)`,
      // 反缩放保持文字可读：节点本体跟随缩放，但原文只在高倍时放大。
      zIndex: props.selected ? 2 : 1,
    },
  },
  createElement('div', { className: cx(styles, 'nodeHeader'), style: { height: NODE_HEADER } },
    createElement('span', { className: cx(styles, 'nodeTitle') }, nodeTitle(node)),
    createElement('span', { className: cx(styles, 'nodeType') }, node.type)),
  createElement('div', { className: cx(styles, 'nodeBody') }, ...rowsOut),
  // 缩放提示放在 data 上，便于测试断言当前视口。
  createElement('span', { hidden: true, 'data-zoom': viewport.zoom }))}

/** 渲染节点画布。 */
export function NodeCanvas (props: NodeCanvasProps): ReturnType<typeof createElement> {
  const { graph, viewport } = props
  const [drag, setDrag] = useState<DragState>({ kind: 'none' })
  const surface = useRef<HTMLDivElement>(null)
  const selectedLinks = new Set(props.selectedLinks ?? [])
  const selection = new Set(props.selection)

  const localPoint = useCallback((event: { clientX: number; clientY: number }): { x: number; y: number } => {
    const box = surface.current?.getBoundingClientRect()
    if (box === undefined) return { x: event.clientX, y: event.clientY }
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }, [])

  const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.button === 1 || (event.button === 0 && event.altKey)) {
      event.preventDefault()
      setDrag({ kind: 'pan', startX: event.clientX, startY: event.clientY, origin: viewport })
      return
    }
    if (event.button !== 0) return
    const screen = localPoint(event)
    const target = event.target as HTMLElement
    const socketEl = target.closest<HTMLElement>('[data-socket]')
    const nodeEl = target.closest<HTMLElement>('[data-node]')
    if (socketEl !== null && nodeEl !== null) {
      const hit: SocketHit = {
        nodeId: nodeEl.dataset.node ?? '',
        socket: socketEl.dataset.socket ?? '',
        direction: socketEl.dataset.direction === 'input' ? 'input' : 'output',
      }
      setDrag({ kind: 'link', from: hit, currentX: screen.x, currentY: screen.y })
      return
    }
    if (nodeEl !== null) {
      const id = nodeEl.dataset.node ?? ''
      const ids = selection.has(id) ? [...selection] : [id]
      if (!selection.has(id)) props.onSelectionChange(ids)
      setDrag({ kind: 'nodes', startX: screen.x, startY: screen.y, ids })
      return
    }
    props.onSelectionChange([])
    props.onLinkSelect?.(undefined)
    setDrag({ kind: 'box', startX: screen.x, startY: screen.y, currentX: screen.x, currentY: screen.y, additive: event.shiftKey })
  }, [localPoint, props, selection, viewport])

  const onPointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (drag.kind === 'none') return
    const screen = localPoint(event)
    if (drag.kind === 'pan') {
      props.onViewportChange(panBy(drag.origin, { x: event.clientX - drag.startX, y: event.clientY - drag.startY }))
      return
    }
    if (drag.kind === 'box') {
      setDrag({ ...drag, currentX: screen.x, currentY: screen.y })
      return
    }
    if (drag.kind === 'link') {
      setDrag({ ...drag, currentX: screen.x, currentY: screen.y })
      return
    }
    // 节点拖拽：按视口缩放换算出世界坐标增量。
    const delta = { x: (screen.x - drag.startX) / viewport.zoom, y: (screen.y - drag.startY) / viewport.zoom }
    if (delta.x === 0 && delta.y === 0) return
    props.onMoveNodes(drag.ids, delta)
    setDrag({ ...drag, startX: screen.x, startY: screen.y })
  }, [drag, localPoint, props, viewport.zoom])

  const onPointerUp = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (drag.kind === 'box') {
      const worldA = screenToWorld(viewport, { x: drag.startX, y: drag.startY })
      const worldB = screenToWorld(viewport, { x: drag.currentX, y: drag.currentY })
      const rect = rectFromPoints(worldA, worldB)
      if (rect.width >= 2 || rect.height >= 2) {
        const hit = nodesInRect(graph.nodes, rect)
        const merged = drag.additive ? [...new Set([...props.selection, ...hit])] : hit
        props.onSelectionChange(merged)
      }
    }
    if (drag.kind === 'link') {
      const screen = localPoint(event)
      const world = screenToWorld(viewport, screen)
      const target = hitTestSocket(graph.nodes, world)
      if (target !== undefined && target.nodeId !== drag.from.nodeId) {
        const output = drag.from.direction === 'output' ? drag.from : target.direction === 'output' ? target : undefined
        const input = drag.from.direction === 'input' ? drag.from : target.direction === 'input' ? target : undefined
        if (output !== undefined && input !== undefined) {
          props.onConnect({ from: output.nodeId, fromSocket: output.socket, to: input.nodeId, toSocket: input.socket })
        }
      }
      // 从输入插槽拖到空白处：断开该输入上的旧连线。
      if (target === undefined && drag.from.direction === 'input' && props.onDisconnect !== undefined) {
        const fromSocket = drag.from.socket
        const existing = graph.links.find((link) => {
          if (link.to !== drag.from.nodeId) return false
          return effectiveToSocket(graph.nodes.find(node => node.id === link.to), link) === fromSocket
        })
        if (existing !== undefined) props.onDisconnect(existing)
      }
    }
    setDrag({ kind: 'none' })
  }, [drag, graph, localPoint, props, viewport])

  const onWheel = useCallback((event: WheelEvent<HTMLDivElement>) => {
    const screen = localPoint(event)
    const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1
    props.onViewportChange(zoomAt(viewport, factor, screen))
  }, [localPoint, props, viewport])

  // 每个输入/输出插槽是否已经有连线，用于点亮插槽。
  const connected: { inputs: Set<string>; outputs: Set<string> } = { inputs: new Set(), outputs: new Set() }
  for (const link of graph.links) {
    const from = graph.nodes.find(node => node.id === link.from)
    const to = graph.nodes.find(node => node.id === link.to)
    connected.inputs.add(`${link.to}:${effectiveToSocket(to, link)}`)
    connected.outputs.add(`${link.from}:${effectiveFromSocket(from, link)}`)
  }
  const connectedInputsOf = (node: StageCompositorNode): ReadonlySet<string> =>
    new Set(nodeTypeOf(node.type)?.inputs.map(entry => entry.id).filter(id => connected.inputs.has(`${node.id}:${id}`)) ?? [])
  const connectedOutputsOf = (node: StageCompositorNode): ReadonlySet<string> =>
    new Set(nodeTypeOf(node.type)?.outputs.map(entry => entry.id).filter(id => connected.outputs.has(`${node.id}:${id}`)) ?? [])

  const linkElements: ReturnType<typeof createElement>[] = []
  for (const link of graph.links) {
    const anchors = linkAnchors(graph, link)
    if (anchors === undefined) continue
    const key = linkKey(link)
    const path = linkPath(anchors.from, anchors.to)
    linkElements.push(createElement('path', {
      key: `hit-${key}`,
      d: path,
      className: cx(styles, 'linkHit'),
      onClick: () => { props.onLinkSelect?.(selectedLinks.has(key) ? undefined : key) },
      onDoubleClick: () => { props.onDisconnect?.(link) },
    }))
    linkElements.push(createElement('path', {
      key: `link-${key}`,
      d: path,
      className: cx(styles, 'link', selectedLinks.has(key) && 'linkSelected'),
      'data-link': key,
    }))
  }

  let pending: ReturnType<typeof createElement> | null = null
  if (drag.kind === 'link') {
    const world = screenToWorld(viewport, { x: drag.currentX, y: drag.currentY })
    const node = graph.nodes.find(item => item.id === drag.from.nodeId)
    const anchor = node === undefined
      ? world
      : socketAnchor(node, drag.from.socket, drag.from.direction) ?? world
    pending = drag.from.direction === 'output'
      ? createElement('path', { className: cx(styles, 'linkPending'), d: linkPath(anchor, world) })
      : createElement('path', { className: cx(styles, 'linkPending'), d: linkPath(world, anchor) })
  }

  let box: Rect | null = null
  if (drag.kind === 'box') box = rectFromPoints({ x: drag.startX, y: drag.startY }, { x: drag.currentX, y: drag.currentY })
  // 框选过程中实时高亮将被选中的节点（屏幕坐标 → 世界坐标）。
  const boxed = box === null
    ? new Set<string>()
    : new Set(nodesInRect(graph.nodes, rectFromPoints(
      screenToWorld(viewport, { x: box.x, y: box.y }),
      screenToWorld(viewport, { x: box.x + box.width, y: box.y + box.height }),
    )))

  const nodeElements = graph.nodes.map(node => createElement(NodeCard, {
    key: node.id,
    node,
    selected: selection.has(node.id),
    boxed: boxed.has(node.id),
    connectedInputs: connectedInputsOf(node),
    connectedOutputs: connectedOutputsOf(node),
    viewport,
  }))

  return createElement('div', {
    ref: surface,
    className: cx(styles, 'canvas', drag.kind === 'pan' && 'canvasPanning'),
    'data-compositor-canvas': '',
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerLeave: () => { if (drag.kind !== 'none') setDrag({ kind: 'none' }) },
    onDoubleClick: (event: { target: EventTarget | null }) => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      const nodeEl = target.closest<HTMLElement>('[data-node]')
      if (nodeEl !== null) props.onNodeDoubleClick?.(nodeEl.dataset.node ?? '')
    },
    onWheel,
    onContextMenu: (event: { preventDefault: () => void }) => { event.preventDefault() },
  },
  createElement('svg', { className: cx(styles, 'svg') },
    createElement('g', { transform: `translate(${viewport.x} ${viewport.y}) scale(${viewport.zoom})` },
      ...linkElements,
      pending)),
  createElement('div', {
    style: {
      position: 'absolute',
      left: 0,
      top: 0,
      transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
      transformOrigin: '0 0',
      width: 0,
      height: 0,
    },
  }, ...nodeElements),
  box === null
    ? null
    : createElement('div', {
      className: cx(styles, 'selectionBox'),
      style: { left: box.x, top: box.y, width: box.width, height: box.height },
    }),
  graph.nodes.length === 0
    ? createElement('div', { className: cx(styles, 'empty') }, props.emptyText ?? '画布为空：从工具栏添加节点。')
    : null,
  createElement('div', { className: cx(styles, 'hud') },
    createElement('span', null, `${graph.nodes.length} 节点`),
    createElement('span', null, `${graph.links.length} 连线`),
    createElement('span', null, `${Math.round(viewport.zoom * 100)}%`)),
  )
}
