/**
 * 「AI 处理」面的页面协议：宿主工具与功能页之间唯一的稳定约定。
 *
 * 页面由消费者登记（kind + 渲染器），基座把登记到的根节点当作执行范围；
 * 不要求页面用某种框架渲染（React 组件、iframe 内的原生页面都可以）。
 *
 * 动作集合刻意保持闭集，与内置浏览器的 DOM 动作一致（click/fill/...）：
 * 模型看到的是快照里的选择器，执行时只接受这几种动作。
 */

/** 快照中的一个可交互元素：稳定选择器 + agent 可读的语义。 */
export interface AiSurfaceElement {
  /** 可直接交给动作的 CSS 选择器（用 `data-ai-surface-ref` 定位）。 */
  readonly selector: string
  /** 角色：button / input / select / textarea / link / checkbox … */
  readonly role: string
  /** 元素当前可见文本或标签。 */
  readonly label: string
  /** 输入类元素的当前值（不含密码框内容）。 */
  readonly value?: string
  /** 是否可写（input/select/textarea/contenteditable）。 */
  readonly writable: boolean
  /** 是否禁用。 */
  readonly disabled: boolean
}

/** 一次观察的结果：有界的页面文本 + 可交互元素 + 快照 id。 */
export interface AiSurfaceObservation {
  readonly snapshotId: string
  readonly kind: string
  readonly title: string
  readonly text: string
  readonly elements: readonly AiSurfaceElement[]
  readonly truncated: boolean
}

/** 闭集动作。`wait` 不改变页面，其余都会改。 */
export type AiSurfaceAction =
  | { readonly name: 'click' | 'focus' | 'submit'; readonly selector: string }
  | { readonly name: 'fill'; readonly selector: string; readonly value: string }
  | { readonly name: 'select'; readonly selector: string; readonly value: string }
  | { readonly name: 'check'; readonly selector: string; readonly checked: boolean }
  | { readonly name: 'press'; readonly selector?: string; readonly key: string }
  | { readonly name: 'scroll'; readonly direction: 'up' | 'down' }
  | { readonly name: 'wait'; readonly selector: string; readonly visible: boolean; readonly timeoutMs: number }

/** 一次动作的结果：成功与否，以及动作后的简短观察。 */
export interface AiSurfaceActionOutcome {
  readonly ok: boolean
  readonly error?: string
  /** 动作后重新观察到的元素（用于确认填写生效）。 */
  readonly element?: AiSurfaceElement
}

/**
 * 元素拾取（Design Mode）的结果：用户在页面上点选的元素被描述成
 * 可以直接塞进对话的上下文（DOM、计算样式、位置、可操作信息）。
 */
export interface AiSurfaceInspection {
  /** 元素标签名（小写）。 */
  readonly tag: string
  /** 稳定选择器：优先 id / data-ai-surface-ref，否则生成唯一 CSS 路径。 */
  readonly selector: string
  /** 元素自身的 outerHTML（有界）。 */
  readonly html: string
  /** 计算后的关键样式（有界的一组属性）。 */
  readonly styles: Readonly<Record<string, string>>
  /** 元素在页面中的矩形（整数像素）。 */
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  /** 可读标签（aria-label / 关联 label / 文本）。 */
  readonly label: string
  /** 角色。 */
  readonly role: string
  /** 可否直接写值。 */
  readonly writable: boolean
  /** 是否禁用。 */
  readonly disabled: boolean
}

/** 一条 observe/act/inspect 请求。 */
export type AiSurfaceRequest =
  | { readonly op: 'observe'; readonly kind: string }
  | { readonly op: 'act'; readonly kind: string; readonly action: AiSurfaceAction }
  | { readonly op: 'inspect'; readonly kind: string }

/** 页面返回的结果。 */
export interface AiSurfaceResult {
  readonly observation?: AiSurfaceObservation
  readonly outcome?: AiSurfaceActionOutcome
  /** inspect 的结果（用户已点选元素时）。 */
  readonly inspection?: AiSurfaceInspection
  /** inspect 被取消或尚无选择时的说明。 */
  readonly note?: string
  readonly error?: string
}

/** 右栏一个已打开标签的公开身份（按钮激活态订阅用）。 */
export interface AiSurfaceTab {
  readonly sessionId: string
  readonly tabId: string
  readonly kind: string
}

/** 属性：元素引用 id，快照与动作都通过它定位。 */
export const REF_ATTRIBUTE = 'data-ai-surface-ref'
/** 页面文本上限（字符）。 */
export const MAX_TEXT = 12_000
/** 一次快照最多返回的元素数。 */
export const MAX_ELEMENTS = 100
