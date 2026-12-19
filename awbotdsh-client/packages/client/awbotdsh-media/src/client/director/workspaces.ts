/**
 * 导演台的工作区与编辑器类型注册表。
 *
 * 一个工作区（workspace）是一套区域布局；区域（area）里放一种编辑器（editor）。
 * 布局是纯数据（`AreaNode`），由 `DirectorDesk` 持有并按工作区记忆。
 */

import { createAreaLeaf, splitArea, type AreaNode } from '../blender-ui/index.ts'

/** 编辑器类型：区域里能放的东西。 */
export type EditorKind =
  | 'viewport'
  | 'outliner'
  | 'properties'
  | 'dope-sheet'
  | 'curve-editor'
  | 'sequencer'
  | 'nla'
  | 'markers'
  | 'tracking'
  | 'compositor'
  | 'render'
  | 'reference'

/** 编辑器类型的中文名与所属区域组。 */
export const EDITOR_TYPES: readonly { readonly id: EditorKind; readonly label: string }[] = [
  { id: 'viewport', label: '3D 视图' },
  { id: 'outliner', label: '大纲' },
  { id: 'properties', label: '属性' },
  { id: 'dope-sheet', label: 'Dope Sheet' },
  { id: 'curve-editor', label: '曲线编辑器' },
  { id: 'sequencer', label: '序列编辑器' },
  { id: 'nla', label: 'NLA' },
  { id: 'markers', label: '标记' },
  { id: 'tracking', label: '跟踪/重建' },
  { id: 'compositor', label: '合成器' },
  { id: 'render', label: '渲染' },
  { id: 'reference', label: '参考素材' },
]

/** 工作区定义：名称 + 区域树。 */
export interface WorkspaceDefinition {
  readonly id: string
  readonly label: string
  readonly layout: AreaNode
}

/**
 * 经典三栏布局：左大纲、中视口、右属性，底部时间轴。
 *
 * 用 `splitArea` 反复拆分得到，id 稳定，便于按工作区记忆尺寸。
 */
function layoutWorkspace(timelineEditor: EditorKind): AreaNode {
  // 先竖向：上部主区 + 底部时间轴。
  let tree: AreaNode = splitArea(createAreaLeaf('main'), 'main', 'vertical', 'root-split', 'bottom')
  // 主区横向再分成 大纲 | 视口 | 属性。
  tree = splitArea(tree, 'main', 'horizontal', 'main-split-a', 'outliner')
  tree = splitArea(tree, 'main', 'horizontal', 'main-split-b', 'properties')
  // 重新命名：拆分后 main 仍在，outliner/properties 已加。
  // 底部时间轴区域换成指定编辑器。
  return renameLeaf(tree, 'bottom', timelineEditor === 'sequencer' ? 'sequencer' : timelineEditor === 'nla' ? 'nla' : timelineEditor === 'markers' ? 'markers' : timelineEditor === 'curve-editor' ? 'curve-editor' : 'dope-sheet')
}

/** 递归把指定叶子 id 改名为新 id（拆分节点不变）。 */
function renameLeaf(node: AreaNode, from: string, to: string): AreaNode {
  if (node.kind === 'area') return node.id === from ? createAreaLeaf(to) : node
  return { ...node, children: node.children.map(child => renameLeaf(child, from, to)) }
}

/** 跟踪工作区：左侧跟踪/重建，右侧结果面板，底部时间轴。 */
function trackingLayout(): AreaNode {
  let tree: AreaNode = splitArea(createAreaLeaf('main'), 'main', 'vertical', 'track-root', 'timeline')
  tree = splitArea(tree, 'main', 'horizontal', 'track-split', 'results')
  tree = renameLeaf(tree, 'main', 'tracking')
  tree = renameLeaf(tree, 'results', 'reference')
  return renameLeaf(tree, 'timeline', 'dope-sheet')
}

/** 合成工作区：上方视口 + 下方合成器。 */
function compositorLayout(): AreaNode {
  let tree: AreaNode = splitArea(createAreaLeaf('main'), 'main', 'vertical', 'comp-root', 'compositor')
  tree = splitArea(tree, 'main', 'horizontal', 'comp-split', 'properties')
  return tree
}

/** 全部工作区，按页签顺序。 */
export const WORKSPACES: readonly WorkspaceDefinition[] = [
  { id: 'layout', label: '布局', layout: layoutWorkspace('dope-sheet') },
  { id: 'tracking', label: '跟踪', layout: trackingLayout() },
  { id: 'animation', label: '动画', layout: layoutWorkspace('curve-editor') },
  { id: 'sequencing', label: '序列', layout: layoutWorkspace('sequencer') },
  { id: 'compositing', label: '合成', layout: compositorLayout() },
  { id: 'rendering', label: '渲染', layout: layoutWorkspace('markers') },
]

/** 某工作区的默认布局。 */
export function workspaceLayout(id: string): AreaNode {
  return WORKSPACES.find(workspace => workspace.id === id)?.layout ?? (WORKSPACES[0] as WorkspaceDefinition).layout
}

/**
 * 区域编辑器类型：叶子 id 就是编辑器类型（布局函数里刻意让 id 与编辑器同名）。
 * 用户切换编辑器类型后，`overrides` 记录叶子 id → 新类型。
 */
export function editorOf(areaId: string, overrides: Readonly<Record<string, EditorKind>>): EditorKind {
  const override = overrides[areaId]
  if (override) return override
  const known = EDITOR_TYPES.find(type => type.id === areaId)
  return known ? known.id : 'viewport'
}
