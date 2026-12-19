/**
 * 合成器编辑器：工具栏（添加节点、视图操作、删除/断开）+ 节点画布 + 属性面板。
 *
 * 两种用法：
 * - 受控：传入 `graph` 与 `onChange`，所有编辑回调交回上层；
 * - 自持：不传 `graph` 时自己持有图（初始值来自 `initial`），方便嵌在工作区里直接可用。
 *
 * 不读 ctx、不自造 hook 或单例；全部状态都是本组件的 props 或局部 state。
 */

import { createElement, useCallback, useMemo, useState } from 'react'
import type { StageCompositor, StageCompositorLink } from '../../../contract/stage.ts'
import { cx } from '../../blender-ui/shared.ts'
import {
  addNode,
  connect,
  createNode,
  defaultViewport,
  deserializeGraph,
  disconnect,
  emptyGraph,
  fitViewport,
  NODE_TYPE_LIST,
  nextNodeId,
  nodeTypeOf,
  removeNodes,
  serializeGraph,
  setNodeParam,
  toggleSelection,
  moveNodes,
  normalizeSelection,
  type Viewport,
} from './node-graph.ts'
import { NodeCanvas } from './NodeCanvas.tsx'
import { SocketList } from './SocketList.tsx'
import styles from './compositor.module.css'

/** 编辑器数据与回调；`graph` 缺省时自持。 */
export interface NodeEditorProps {
  readonly graph?: StageCompositor
  readonly initial?: StageCompositor
  readonly onChange?: (graph: StageCompositor) => void
  /** 保存/导出入口（工具栏按钮）：交给上层持久化。 */
  readonly onSave?: (graph: StageCompositor) => void
  /** 重新载入入口：上层给出文档里的最新图。 */
  readonly onReload?: (graph: StageCompositor) => void
  /** 可选：冲突或错误提示。 */
  readonly error?: string
  readonly locale?: string
}

/** 新节点的初始位置：按已有节点数错开并吸附网格。 */
const NEW_NODE_ORIGIN = { x: 40, y: 40 }
const NEW_NODE_STEP = { x: 200, y: 30 }

/** 渲染合成器编辑器。 */
export function NodeEditor (props: NodeEditorProps): ReturnType<typeof createElement> {
  const [localGraph, setLocalGraph] = useState<StageCompositor>(() => props.initial ?? emptyGraph())
  const graph = props.graph ?? localGraph
  const controlled = props.graph !== undefined
  const [selection, setSelection] = useState<readonly string[]>([])
  const [selectedLinks, setSelectedLinks] = useState<readonly string[]>([])
  const [viewport, setViewport] = useState<Viewport>(defaultViewport)
  const [openPanels, setOpenPanels] = useState<readonly string[]>(['sockets', 'params', 'info'])
  const [notice, setNotice] = useState('')

  const commit = useCallback((next: StageCompositor) => {
    if (!controlled) setLocalGraph(next)
    props.onChange?.(next)
    setSelection(current => normalizeSelection(next, current))
  }, [controlled, props])

  const add = useCallback((type: string) => {
    const count = graph.nodes.length
    const id = nextNodeId(graph, type)
    const node = createNode(type, id, {
      x: NEW_NODE_ORIGIN.x + (count % 4) * NEW_NODE_STEP.x,
      y: NEW_NODE_ORIGIN.y + Math.floor(count / 4) * NEW_NODE_STEP.y * 4,
    })
    commit(addNode(graph, node))
    setSelection([id])
  }, [commit, graph])

  const deleteSelection = useCallback(() => {
    if (selection.length === 0) return
    commit(removeNodes(graph, selection))
    setSelection([])
  }, [commit, graph, selection])

  const disconnectLink = useCallback((link: StageCompositorLink) => {
    commit(disconnect(graph, link))
  }, [commit, graph])

  const togglePanel = useCallback((id: string) => {
    setOpenPanels(current => (current.includes(id) ? current.filter(item => item !== id) : [...current, id]))
  }, [])

  const save = useCallback(() => {
    if (props.onSave !== undefined) {
      props.onSave(graph)
      return
    }
    // 无持久化入口时把序列化结果放进提示，便于复制。
    setNotice(serializeGraph(graph))
  }, [graph, props])

  const nodeTypeOptions = useMemo(() => NODE_TYPE_LIST, [])

  return createElement('div', { className: cx(styles, 'root'), 'data-node-editor': '' },
    createElement('div', { className: cx(styles, 'toolbar'), role: 'toolbar' },
      createElement('div', { className: cx(styles, 'toolbarGroup') },
        createElement('span', { className: cx(styles, 'toolbarLabel') }, '添加节点'),
        ...nodeTypeOptions.map(definition => createElement('button', {
          key: definition.type,
          type: 'button',
          className: cx(styles, 'button'),
          title: `${definition.category} · ${definition.inputs.length} 入 / ${definition.outputs.length} 出`,
          onClick: () => { add(definition.type) },
        }, definition.label))),
      createElement('div', { className: cx(styles, 'toolbarGroup') },
        createElement('span', { className: cx(styles, 'toolbarLabel') }, '视图'),
        createElement('button', {
          type: 'button',
          className: cx(styles, 'button'),
          onClick: () => { setViewport(fitViewport(graph.nodes, { width: 640, height: 420 })) },
        }, '适应全部'),
        createElement('button', {
          type: 'button',
          className: cx(styles, 'button'),
          onClick: () => { setViewport(defaultViewport()) },
        }, '重置视图'),
        createElement('button', {
          type: 'button',
          className: cx(styles, 'button'),
          onClick: () => { setSelection(graph.nodes.map(node => node.id)) },
        }, '全选'),
        createElement('button', {
          type: 'button',
          className: cx(styles, 'button'),
          onClick: () => {
            setSelection([])
            setSelectedLinks([])
          },
        }, '取消选择')),
      createElement('div', { className: cx(styles, 'toolbarGroup') },
        createElement('span', { className: cx(styles, 'toolbarLabel') }, '编辑'),
        createElement('button', {
          type: 'button',
          className: cx(styles, 'button', 'buttonDanger'),
          disabled: selection.length === 0,
          onClick: deleteSelection,
        }, `删除${selection.length > 0 ? ` (${selection.length})` : ''}`),
        createElement('button', {
          type: 'button',
          className: cx(styles, 'button'),
          disabled: selectedLinks.length === 0,
          onClick: () => {
            for (const key of selectedLinks) {
              const link = graph.links.find(item => `${item.from}:${item.fromSocket ?? ''}->${item.to}:${item.toSocket ?? ''}` === key)
              if (link !== undefined) disconnectLink(link)
            }
            setSelectedLinks([])
          },
        }, '断开连线')),
      createElement('div', { className: cx(styles, 'toolbarGroup') },
        createElement('button', {
          type: 'button',
          className: cx(styles, 'button'),
          onClick: save,
        }, '保存'),
        createElement('button', {
          type: 'button',
          className: cx(styles, 'button'),
          onClick: () => {
            try {
              const parsed = deserializeGraph(serializeGraph(graph))
              commit(parsed)
            } catch (error) {
              setNotice(error instanceof Error ? error.message : String(error))
            }
          },
        }, '校验'),
        props.onReload === undefined
          ? null
          : createElement('button', {
            type: 'button',
            className: cx(styles, 'button'),
            onClick: () => { props.onReload?.(graph) },
          }, '重新载入'))),

    createElement(NodeCanvas, {
      graph,
      viewport,
      selection,
      selectedLinks,
      onViewportChange: setViewport,
      onSelectionChange: setSelection,
      onLinkSelect: (key: string | undefined) => { setSelectedLinks(key === undefined ? [] : [key]) },
      onMoveNodes: (ids: readonly string[], delta: { readonly x: number; readonly y: number }) => { commit(moveNodes(graph, ids, delta)) },
      onConnect: (link: StageCompositorLink) => { commit(connect(graph, link)) },
      onDisconnect: disconnectLink,
      onNodeDoubleClick: (id: string) => { setSelection([id]) },
      emptyText: '画布为空：从工具栏添加节点，例如「渲染层」→「调色」→「输出」。',
    }),

    createElement(SocketList, {
      graph,
      selection,
      openPanels,
      onTogglePanel: togglePanel,
      onParamChange: (nodeId: string, key: string, value: number | string | boolean) => { commit(setNodeParam(graph, nodeId, key, value)) },
      onDisconnect: disconnectLink,
      onDelete: (ids: readonly string[]) => { commit(removeNodes(graph, ids)); setSelection([]) },
      onSelect: (ids: readonly string[]) => { setSelection(toggleSelection([], ids[0] ?? '', false)) },
    }),

    notice === '' && (props.error === undefined || props.error === '')
      ? null
      : createElement('div', { className: cx(styles, 'hud'), style: { left: 8, right: 'auto', bottom: 8, maxWidth: '60%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: props.error ?? notice },
        createElement('span', null, props.error ?? notice)),
  )
}

/** 节点类型的中文名（工具栏、面板共用）。 */
export function nodeTypeLabel (type: string): string {
  return nodeTypeOf(type)?.label ?? type
}
