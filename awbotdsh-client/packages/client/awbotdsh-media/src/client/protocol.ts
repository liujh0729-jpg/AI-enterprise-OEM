/**
 * 创作面板与宿主之间的 postMessage 协议。
 *
 * 传输只有两个方向，双方都以 `location.origin` 为目标源，并按 `event.source` 校验：
 * - 面板（`panel/*.js`，见 panel/core.js 与 panel/events.js）发给宿主：
 *   - `awbotdsh-media:ready`：面板就绪，请宿主回发 locale 与 theme；
 *   - `awbotdsh-media:open-tools`：带 projectId 与 category，打开原生工具页；
 *   - `awbotdsh-media:open-comfyui`：在浏览器中打开 ComfyUI（未运行先启动）；
 *   - `awbotdsh-media:open-comfy-market`：在右侧栏的 ComfyUI 页签里打开工作流市场；
 *   - `awbotdsh-media:comfyui-probe`：询问 ComfyUI 是否已安装/设置好；
 *   - `awbotdsh-media:open-compute-settings`：跳转到共享算力设置面板；
 *   - `awbotdsh-media:open-image-editor`：打开图片编辑器；
 *   - `awbotdsh-media:open-stage`：打开 3D 导演台。
 *   - `awbotdsh-media:open-garment`：打开 3D 服装设计工作台。
 * - 宿主发给面板：
 *   - `awbotdsh-media:locale`：当前界面语言；
 *   - `awbotdsh:theme`：宿主明暗外观（这个名称不带 media 前缀，是与旧面板的兼容名）；
 *   - `awbotdsh-media:comfyui-status`：打开 ComfyUI 的阶段（打开中 / 启动中 / 完成 / 失败）；
 *   - `awbotdsh-media:comfyui-readiness`：ComfyUI 是否已安装/设置好（决定「启动」按钮是否可用）。
 *
 * 消息名只有一个来源：本文件的 {@link PANEL_MESSAGES}。`panel/core.js` 的
 * `DP.PROTOCOL` 由 `scripts/generate-panel-protocol.mjs` 从它生成（生成块带
 * 「请勿手改」标记，`panel/core.js`、`panel/events.js` 只读 `DP.PROTOCOL`）；
 * `tests/protocol-panel.client.spec.ts` 校验生成块与源一致，改了这里必须重新生成。
 */

/** 两个方向共用的消息名。 */
export const PANEL_MESSAGES = {
  ready: 'awbotdsh-media:ready',
  openTools: 'awbotdsh-media:open-tools',
  openComfyUI: 'awbotdsh-media:open-comfyui',
  openComfyMarket: 'awbotdsh-media:open-comfy-market',
  comfyProbe: 'awbotdsh-media:comfyui-probe',
  openComputeSettings: 'awbotdsh-media:open-compute-settings',
  openImageEditor: 'awbotdsh-media:open-image-editor',
  openStage: 'awbotdsh-media:open-stage',
  openGarment: 'awbotdsh-media:open-garment',
  pickDirectory: 'awbotdsh-media:pick-directory',
  pickDirectoryResult: 'awbotdsh-media:picked-directory',
  locale: 'awbotdsh-media:locale',
  theme: 'awbotdsh:theme',
  comfyOpenStatus: 'awbotdsh-media:comfyui-status',
  comfyReadiness: 'awbotdsh-media:comfyui-readiness',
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

export interface OpenComfyMarketMessage {
  readonly type: typeof PANEL_MESSAGES.openComfyMarket
}

export interface ComfyProbeMessage {
  readonly type: typeof PANEL_MESSAGES.comfyProbe
}

export interface OpenComputeSettingsMessage {
  readonly type: typeof PANEL_MESSAGES.openComputeSettings
}

export interface OpenImageEditorMessage {
  readonly type: typeof PANEL_MESSAGES.openImageEditor
}

export interface OpenStageMessage {
  readonly type: typeof PANEL_MESSAGES.openStage
  /** 面板当前项目；没有时为 `''`，导演台会提示先选择项目。 */
  readonly projectId: string
}

export interface OpenGarmentMessage {
  readonly type: typeof PANEL_MESSAGES.openGarment
  /** 面板当前项目；没有时为 `''`，工作台会提示先选择项目。 */
  readonly projectId: string
}

/** 面板请求宿主打开本机目录选择器（结果由宿主用 `pickDirectoryResult` 回传）。 */
export interface PickDirectoryMessage {
  readonly type: typeof PANEL_MESSAGES.pickDirectory
}

/** 面板发给宿主、并通过 {@link parsePanelMessage} 校验后的消息。 */
export type PanelMessage =
  | ReadyMessage
  | OpenToolsMessage
  | OpenComfyUIMessage
  | OpenComfyMarketMessage
  | ComfyProbeMessage
  | OpenComputeSettingsMessage
  | OpenImageEditorMessage
  | OpenStageMessage
  | OpenGarmentMessage
  | PickDirectoryMessage

export interface LocaleMessage {
  readonly type: typeof PANEL_MESSAGES.locale
  readonly locale: string
}

export interface ThemeMessage {
  readonly type: typeof PANEL_MESSAGES.theme
  readonly appearance: ThemeAppearance
  readonly source: 'client'
}

/** 打开 ComfyUI 的阶段：opening 读取设置、starting 拉起本机服务、done 已打开、error 失败。 */
export type ComfyOpenStatus = 'opening' | 'starting' | 'done' | 'error'

/** 宿主通知面板打开 ComfyUI 的进度；失败时带错误码（与面板本地化的错误键对应）。 */
export interface ComfyOpenStatusMessage {
  readonly type: typeof PANEL_MESSAGES.comfyOpenStatus
  readonly status: ComfyOpenStatus
  readonly code?: string
  readonly message?: string
}

/** 宿主通知面板 ComfyUI 是否已安装/设置好。 */
export interface ComfyReadinessMessage {
  readonly type: typeof PANEL_MESSAGES.comfyReadiness
  readonly ready: boolean
}

/** 宿主回传目录选择结果：`path` 为空串表示用户取消或当前环境不支持。 */
export interface PickDirectoryResultMessage {
  readonly type: typeof PANEL_MESSAGES.pickDirectoryResult
  readonly path: string
}

/** 宿主发给面板的消息。 */
export type HostMessage = LocaleMessage | ThemeMessage | ComfyOpenStatusMessage | ComfyReadinessMessage | PickDirectoryResultMessage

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
  if (type === PANEL_MESSAGES.openComfyMarket) return { type: PANEL_MESSAGES.openComfyMarket }
  if (type === PANEL_MESSAGES.comfyProbe) return { type: PANEL_MESSAGES.comfyProbe }
  if (type === PANEL_MESSAGES.openComputeSettings) return { type: PANEL_MESSAGES.openComputeSettings }
  if (type === PANEL_MESSAGES.openImageEditor) return { type: PANEL_MESSAGES.openImageEditor }
  if (type === PANEL_MESSAGES.openStage) {
    const message = data as { readonly projectId?: unknown }
    return { type: PANEL_MESSAGES.openStage, projectId: typeof message.projectId === 'string' ? message.projectId : '' }
  }
  if (type === PANEL_MESSAGES.openGarment) {
    const message = data as { readonly projectId?: unknown }
    return { type: PANEL_MESSAGES.openGarment, projectId: typeof message.projectId === 'string' ? message.projectId : '' }
  }
  if (type === PANEL_MESSAGES.pickDirectory) return { type: PANEL_MESSAGES.pickDirectory }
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

/** 构造宿主 → 面板的 ComfyUI 打开状态消息；`code` 与 `message` 只在失败时出现。 */
export function comfyOpenStatusMessage(status: ComfyOpenStatus, code?: string, message?: string): ComfyOpenStatusMessage {
  return {
    type: PANEL_MESSAGES.comfyOpenStatus,
    status,
    ...(code === undefined ? {} : { code }),
    ...(message === undefined ? {} : { message }),
  }
}

/** 构造宿主 → 面板的 ComfyUI 就绪消息。 */
export function comfyReadinessMessage(ready: boolean): ComfyReadinessMessage {
  return { type: PANEL_MESSAGES.comfyReadiness, ready }
}

/** 构造宿主 → 面板的目录选择结果消息（未选择时为空白串）。 */
export function pickDirectoryResultMessage(path: string): PickDirectoryResultMessage {
  return { type: PANEL_MESSAGES.pickDirectoryResult, path }
}
