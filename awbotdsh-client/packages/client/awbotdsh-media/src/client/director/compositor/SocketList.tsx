/**
 * 合成器属性面板：选中节点的插槽列表（输入/输出、已连接的对端、清除连线）
 * 与参数编辑，多选时给出选中清单与删除入口。
 *
 * 纯展示：参数值来自节点，修改通过 `onParamChange` 交回上层。
 */

import { createElement } from 'react'
import type { StageCompositor, StageCompositorLink, StageCompositorNode } from '../../../contract/stage.ts'
import { ColorField, DragNumberField, PanelBlock, Select, Slider, Toggle } from '../../blender-ui/index.ts'
import { cx } from '../../blender-ui/shared.ts'
import {
  effectiveFromSocket,
  effectiveToSocket,
  nodeTypeOf,
  paramValue,
  type ParamDef,
  type SocketKind,
} from './node-graph.ts'
import styles from './compositor.module.css'

/** 属性面板的数据与回调。 */
export interface SocketListProps {
  readonly graph: StageCompositor
  readonly selection: readonly string[]
  readonly onParamChange: (nodeId: string, key: string, value: number | string | boolean) => void
  readonly onDisconnect?: (link: StageCompositorLink) => void
  readonly onDelete?: (ids: readonly string[]) => void
  readonly onSelect?: (ids: readonly string[]) => void
  /** 已展开的面板 id（插槽/参数/信息）；缺省全部展开。 */
  readonly openPanels?: readonly string[]
  readonly onTogglePanel?: (id: string) => void
}

const KIND_LABELS: Readonly<Record<SocketKind, string>> = { image: '图像', mask: '遮罩', color: '颜色' }

function nodeLabel (node: StageCompositorNode): string {
  return nodeTypeOf(node.type)?.label ?? node.type
}

/** 参数控件：按定义映射到 blender-ui 控件。 */
function paramControl (
  param: ParamDef,
  value: number | string | boolean,
  onChange: (value: number | string | boolean) => void,
): ReturnType<typeof createElement> {
  switch (param.kind) {
    case 'slider':
      return createElement(Slider, {
        value: typeof value === 'number' ? value : param.default as number,
        min: param.min ?? 0,
        max: param.max ?? 1,
        step: param.step ?? 0.01,
        onChange,
      })
    case 'color':
      return createElement(ColorField, { value: typeof value === 'string' ? value : param.default as string, onChange })
    case 'toggle':
      return createElement(Toggle, { checked: value === true, onChange })
    case 'select':
      return createElement(Select, {
        value: typeof value === 'string' ? value : param.default as string,
        options: param.options ?? [],
        onChange,
      })
    case 'number':
    default:
      return createElement(DragNumberField, {
        value: typeof value === 'number' ? value : param.default as number,
        ...param.min === undefined ? {} : { min: param.min },
        ...param.max === undefined ? {} : { max: param.max },
        ...param.step === undefined ? {} : { step: param.step },
        onChange,
      })
  }
}

/** 已连接输入：插槽 id → 连线。 */
function inputLinks (graph: StageCompositor, node: StageCompositorNode): ReadonlyMap<string, StageCompositorLink> {
  const map = new Map<string, StageCompositorLink>()
  for (const link of graph.links) {
    if (link.to !== node.id) continue
    const target = graph.nodes.find(item => item.id === link.to)
    map.set(effectiveToSocket(target, link), link)
  }
  return map
}

/** 已连接输出：插槽 id → 连线条数。 */
function outputCounts (graph: StageCompositor, node: StageCompositorNode): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()
  for (const link of graph.links) {
    if (link.from !== node.id) continue
    const source = graph.nodes.find(item => item.id === link.from)
    const socket = effectiveFromSocket(source, link)
    counts.set(socket, (counts.get(socket) ?? 0) + 1)
  }
  return counts
}

function peerName (graph: StageCompositor, id: string): string {
  const node = graph.nodes.find(item => item.id === id)
  return node === undefined ? id : nodeLabel(node)
}

/** 渲染属性面板。 */
export function SocketList (props: SocketListProps): ReturnType<typeof createElement> {
  const open = (id: string): boolean => props.openPanels === undefined || props.openPanels.includes(id)
  const toggle = (id: string): void => { props.onTogglePanel?.(id) }
  const selected = props.graph.nodes.filter(node => props.selection.includes(node.id))
  const active = selected[0]

  if (selected.length === 0) {
    return createElement('aside', { className: cx(styles, 'sidebar'), 'data-socket-list': '' },
      createElement('div', { className: cx(styles, 'sidebarTitle') }, '属性'),
      createElement('div', { className: cx(styles, 'sidebarEmpty') }, '未选中节点。点击画布上的节点查看插槽与参数。'))
  }

  const definition = active === undefined ? undefined : nodeTypeOf(active.type)
  const inputs = active === undefined ? new Map<string, StageCompositorLink>() : inputLinks(props.graph, active)
  const outputs = active === undefined ? new Map<string, number>() : outputCounts(props.graph, active)

  return createElement('aside', { className: cx(styles, 'sidebar'), 'data-socket-list': '' },
    createElement('div', { className: cx(styles, 'sidebarTitle') },
      createElement('span', null, selected.length > 1 || active === undefined ? `${selected.length} 个节点` : nodeLabel(active)),
      selected.length > 1
        ? createElement('button', {
          type: 'button',
          className: cx(styles, 'button', 'buttonDanger'),
          style: { marginLeft: 'auto', height: 18 },
          onClick: () => { props.onDelete?.(selected.map(node => node.id)) },
        }, '删除')
        : createElement('button', {
          type: 'button',
          className: cx(styles, 'button', 'buttonDanger'),
          style: { marginLeft: 'auto', height: 18 },
          onClick: () => { if (active !== undefined) props.onDelete?.([active.id]) },
        }, '删除')),

    selected.length > 1
      ? createElement('div', { className: cx(styles, 'selectedNodes') },
        ...selected.map(node => createElement('div', { key: node.id, className: cx(styles, 'selectedNodeRow') },
          createElement('span', { className: cx(styles, 'selectedNodeName') }, nodeLabel(node)),
          createElement('span', { className: cx(styles, 'socketItemKind') }, node.id),
          createElement('button', {
            type: 'button',
            className: cx(styles, 'socketItemClear'),
            title: '只选中这个节点',
            onClick: () => { props.onSelect?.([node.id]) },
          }, '◎'))))
      : null,

    active !== undefined && definition !== undefined
      ? createElement(PanelBlock, { id: 'sockets', title: '插槽', open: open('sockets'), onToggle: toggle },
        createElement('div', { className: cx(styles, 'socketList') },
          createElement('div', { className: cx(styles, 'socketSection') },
            createElement('div', { className: cx(styles, 'socketSectionTitle') }, '输入'),
            definition.inputs.length === 0
              ? createElement('div', { className: cx(styles, 'socketItem') }, createElement('span', { className: cx(styles, 'socketItemKind') }, '无输入'))
              : definition.inputs.map((socket) => {
                const link = inputs.get(socket.id)
                return createElement('div', { key: socket.id, className: cx(styles, 'socketItem'), 'data-input': socket.id },
                  createElement('span', { className: cx(styles, 'socketDot', 'socketDotInput', socket.kind === 'mask' ? cx(styles, 'socketMask') : socket.kind === 'color' ? cx(styles, 'socketColor') : cx(styles, 'socketImage'), link !== undefined && 'socketConnected') }),
                  createElement('span', { className: cx(styles, 'socketItemName') }, socket.label),
                  createElement('span', { className: cx(styles, 'socketItemKind') }, KIND_LABELS[socket.kind]),
                  link === undefined
                    ? null
                    : createElement('span', { className: cx(styles, 'socketItemLink') }, peerName(props.graph, link.from)),
                  link === undefined
                    ? null
                    : createElement('button', {
                      type: 'button',
                      className: cx(styles, 'socketItemClear'),
                      title: '断开',
                      onClick: () => { props.onDisconnect?.(link) },
                    }, '×'))
              })),
          createElement('div', { className: cx(styles, 'socketSection') },
            createElement('div', { className: cx(styles, 'socketSectionTitle') }, '输出'),
            definition.outputs.length === 0
              ? createElement('div', { className: cx(styles, 'socketItem') }, createElement('span', { className: cx(styles, 'socketItemKind') }, '无输出'))
              : definition.outputs.map(socket => createElement('div', { key: socket.id, className: cx(styles, 'socketItem'), 'data-output': socket.id },
                createElement('span', { className: cx(styles, 'socketDot', 'socketDotOutput', socket.kind === 'mask' ? cx(styles, 'socketMask') : socket.kind === 'color' ? cx(styles, 'socketColor') : cx(styles, 'socketImage'), (outputs.get(socket.id) ?? 0) > 0 && 'socketConnected') }),
                createElement('span', { className: cx(styles, 'socketItemName') }, socket.label),
                createElement('span', { className: cx(styles, 'socketItemKind') }, KIND_LABELS[socket.kind]),
                createElement('span', { className: cx(styles, 'socketItemLink') }, `${outputs.get(socket.id) ?? 0} 条`))))))
      : null,

    active !== undefined && definition !== undefined && definition.params.length > 0
      ? createElement(PanelBlock, { id: 'params', title: '参数', open: open('params'), onToggle: toggle },
        createElement('div', { className: cx(styles, 'params') },
          ...definition.params.map(param => createElement('div', { key: param.key, className: cx(styles, 'paramRow'), 'data-param': param.key },
            createElement('span', { className: cx(styles, 'paramLabel') }, param.label),
            createElement('div', { className: cx(styles, 'paramValue') },
              paramControl(param, paramValue(active, param.key), (value) => { props.onParamChange(active.id, param.key, value) }))))))
      : null,

    active !== undefined
      ? createElement(PanelBlock, { id: 'info', title: '节点信息', open: open('info'), onToggle: toggle },
        createElement('div', { className: cx(styles, 'nodeMeta') },
          createElement('div', { className: cx(styles, 'nodeMetaRow') }, createElement('span', null, 'ID'), createElement('span', { className: cx(styles, 'nodeMetaValue') }, active.id)),
          createElement('div', { className: cx(styles, 'nodeMetaRow') }, createElement('span', null, '类型'), createElement('span', { className: cx(styles, 'nodeMetaValue') }, active.type)),
          createElement('div', { className: cx(styles, 'nodeMetaRow') }, createElement('span', null, '位置'), createElement('span', { className: cx(styles, 'nodeMetaValue') }, `${Math.round(active.position.x)}, ${Math.round(active.position.y)}`)),
          createElement('div', { className: cx(styles, 'nodeMetaRow') }, createElement('span', null, '入/出连线'), createElement('span', { className: cx(styles, 'nodeMetaValue') }, `${inputs.size} / ${[...outputs.values()].reduce((sum, count) => sum + count, 0)}`))))
      : null,
  )
}
