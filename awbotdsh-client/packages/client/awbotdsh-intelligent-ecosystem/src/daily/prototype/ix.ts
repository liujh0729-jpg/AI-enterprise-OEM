/**
 * 原型交互：沿用 Axure 的「事件 → 用例（条件）→ 动作」模型，但只保留本项目能执行的部分。
 * 交互写在 HTML 标记上（data-ix-*），运行时由渲染出的脚本按事件分派。
 */

export const IX_EVENTS = [
  'click', 'dblclick', 'mouseenter', 'mouseleave', 'mousedown', 'mouseup',
  'focus', 'blur', 'input', 'change', 'keydown', 'keyup', 'load', 'pageload',
] as const
export type IxEvent = typeof IX_EVENTS[number]

export const IX_ACTIONS = [
  'navigate', 'openLink', 'show', 'hide', 'toggle', 'setPanelState', 'setText', 'moveBy', 'setVariable',
] as const
export type IxActionType = typeof IX_ACTIONS[number]

export interface PrototypeAction {
  type: IxActionType | 'unknown'
  pageId?: string
  url?: string
  target?: '_blank' | '_self'
  targetIds?: string[]
  panelId?: string
  stateId?: string
  targetId?: string
  text?: string
  dx?: number
  dy?: number
  variable?: string
  value?: string
  nativeType?: string
  detail?: string
}

export interface PrototypeIxCase {
  id: string
  condition?: string
  actions: PrototypeAction[]
}

export interface PrototypeInteraction {
  id: string
  event: string
  cases: PrototypeIxCase[]
}

/** HTML 标记上的交互属性名：与渲染器和运行时共用，避免两边写死同一个字符串。 */
export const IX_ATTR = {
  events: 'data-ix-events',
  pageActions: 'data-ix-page-actions',
  page: 'data-page-id',
  node: 'data-node-id',
  panel: 'data-panel-id',
  panelState: 'data-panel-state',
} as const
