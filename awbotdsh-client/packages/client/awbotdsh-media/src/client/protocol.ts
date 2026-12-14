/**
 * 创作面板与宿主之间的 postMessage 协议。
 *
 * 传输只有两个方向，双方都以 `location.origin` 为目标源，并按 `event.source` 校验：
 * - 面板（`panel/*.js`，见 panel/core.js 与 panel/events.js）发给宿主：
 *   - `awbotdsh-media:ready`：面板就绪，请宿主回发 locale 与 theme；
 *   - `awbotdsh-media:open-tools`：带 projectId 与 category，打开原生工具页；
 *   - `awbotdsh-media:open-comfyui`：打开 ComfyUI 工作台；
 *   - `awbotdsh-media:open-image-editor`：打开图片编辑器。
 * - 宿主发给面板：
 *   - `awbotdsh-media:locale`：当前界面语言；
 *   - `awbotdsh:theme`：宿主明暗外观（这个名称不带 media 前缀，是与旧面板的兼容名）。
 *
 * 消息名有两份声明：本文件的 {@link PANEL_MESSAGES}（宿主/客户端）与
 * `panel/core.js` 的 `DP.PROTOCOL`（面板运行时，`panel/core.js`、`panel/events.js`
 * 只读它，不再手写字面量）。`tests/protocol-panel.client.spec.ts` 断言两份完全一致，
 * 并断言面板脚本里每个消息名只出现一次；新增或改名必须同一次改动两边同步。
 */

/** 两个方向共用的消息名。 */
export const PANEL_MESSAGES = {
  ready: 'awbotdsh-media:ready',
  openTools: 'awbotdsh-media:open-tools',
  openComfyUI: 'awbotdsh-media:open-comfyui',
  openImageEditor: 'awbotdsh-media:open-image-editor',
  locale: 'awbotdsh-media:locale',
  theme: 'awbotdsh:theme',
} as const

/** 工具页分类：`video` 是默认值，只有面板显式声明 `image` 才切到图片工具。 */
export type PanelCategory = 'video' | 'image'

/** 宿主外观，与 `<body data-ds-dark-theme>` 对应。 */
export type ThemeAppearance = 'light' | 'dark'

export interface ReadyMessage {
  readonly type: typeof PANEL_MESSAGES.ready
}

export interface OpenToolsMessage {
  readonly type: typeof PANEL_MESSAGES.openTools
  readonly projectId: string
  readonly category: PanelCategory
}

export interface OpenComfyUIMessage {
  readonly type: typeof PANEL_MESSAGES.openComfyUI
}

export interface OpenImageEditorMessage {
  readonly type: typeof PANEL_MESSAGES.openImageEditor
}

/** 面板发给宿主、并通过 {@link parsePanelMessage} 校验后的消息。 */
export type PanelMessage = ReadyMessage | OpenToolsMessage | OpenComfyUIMessage | OpenImageEditorMessage

export interface LocaleMessage {
  readonly type: typeof PANEL_MESSAGES.locale
  readonly locale: string
}

export interface ThemeMessage {
  readonly type: typeof PANEL_MESSAGES.theme
  readonly appearance: ThemeAppearance
  readonly source: 'client'
}

/** 宿主发给面板的消息。 */
export type HostMessage = LocaleMessage | ThemeMessage

/** 读取 `type` 字段；非对象或缺少 `type` 时返回 `undefined`。 */
function messageType(data: unknown): unknown {
  return typeof data === 'object' && data !== null && 'type' in data ? data.type : undefined
}

/**
 * 校验面板发来的消息。
 *
 * 只认白名单里的消息名与字段形状：未知消息、缺少 projectId 的 open-tools 一律返回
 * `null`，调用方直接忽略。`category` 不是 `image` 时按 `video` 处理，与面板发送方的
 * 默认一致。
 * @param data - `MessageEvent.data`，可能是任意值。
 * @returns 校验收窄后的消息，不可识别时为 `null`。
 */
export function parsePanelMessage(data: unknown): PanelMessage | null {
  const type = messageType(data)
  if (type === PANEL_MESSAGES.ready) return { type: PANEL_MESSAGES.ready }
  if (type === PANEL_MESSAGES.openComfyUI) return { type: PANEL_MESSAGES.openComfyUI }
  if (type === PANEL_MESSAGES.openImageEditor) return { type: PANEL_MESSAGES.openImageEditor }
  if (type === PANEL_MESSAGES.openTools) {
    const message = data as { readonly projectId?: unknown; readonly category?: unknown }
    if (typeof message.projectId !== 'string') return null
    return { type: PANEL_MESSAGES.openTools, projectId: message.projectId, category: message.category === 'image' ? 'image' : 'video' }
  }
  return null
}

/** 构造宿主 → 面板的语言消息。 */
export function localeMessage(locale: string): LocaleMessage {
  return { type: PANEL_MESSAGES.locale, locale }
}

/** 构造宿主 → 面板的外观消息；`source` 供面板区分宿主注入与自身默认值。 */
export function themeMessage(appearance: ThemeAppearance): ThemeMessage {
  return { type: PANEL_MESSAGES.theme, appearance, source: 'client' }
}
