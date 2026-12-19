/**
 * 页面侧执行器：在功能页文档里完成 observe / act。
 *
 * 它不依赖任何宿主 API，也不读取凭据：只走 DOM，且密码框永远不读值。
 * 元素引用用 `data-ai-surface-ref` 标记，下次观察会复用同一 id，选择器因此
 * 在一次会话内保持稳定。执行范围由调用方给出的根节点限定，多个页面同时
 * 打开时互不越界；同源 iframe 可直接传入其 document，无需注入脚本。
 */
import {
  MAX_ELEMENTS,
  MAX_TEXT,
  REF_ATTRIBUTE,
  type AiSurfaceAction,
  type AiSurfaceActionOutcome,
  type AiSurfaceInspection,
  type AiSurfaceObservation,
} from '../../ai-surface/contract.ts'

/** 一次执行的结果。 */
export interface SurfaceResult {
  readonly observation?: AiSurfaceObservation
  readonly outcome?: AiSurfaceActionOutcome
  readonly inspection?: AiSurfaceInspection
  readonly note?: string
  readonly error?: string
}

/** 执行请求。 */
export type SurfaceRequest =
  | { readonly op: 'observe'; readonly kind: string }
  | { readonly op: 'act'; readonly action: AiSurfaceAction }
  | { readonly op: 'inspect'; readonly kind: string }

const INTERACTIVE = 'button, a[href], input, select, textarea, [contenteditable=""], [contenteditable="true"], [role="button"], [role="tab"], [role="link"], [role="checkbox"], [role="switch"], [role="option"], [role="menuitem"], [role="combobox"], summary'

/** CSS 属性值转义：生成的引用 id 只含字母数字和连字符，保守地再转义一次。 */
function cssEscape(value: string): string {
  return value.replace(/["\\]/g, character => `\\${character}`)
}

function visible(element: Element, win: Window, hasLayout: () => boolean): boolean {
  const style = win.getComputedStyle(element)
  if (style.visibility === 'hidden' || style.display === 'none') return false
  if (element.closest('[hidden]') !== null) return false
  // 没有布局的环境（jsdom 等）对所有元素都返回 0×0：只有文档真的有布局时才用矩形判断。
  if (!hasLayout()) return true
  const rect = element.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

function labelOf(element: Element, doc: Document): string {
  const aria = element.getAttribute('aria-label')
  if (aria) return aria.trim()
  const labelledBy = element.getAttribute('aria-labelledby')
  if (labelledBy) {
    const text = labelledBy.split(/\s+/).map(id => doc.getElementById(id)?.textContent || '').join(' ').trim()
    if (text) return text
  }
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
    const wrapper = element.closest('label')
    if (wrapper) return (wrapper.textContent || '').trim().slice(0, 200)
    const id = element.id
    if (id) {
      const explicit = doc.querySelector(`label[for="${cssEscape(id)}"]`)
      if (explicit) return (explicit.textContent || '').trim().slice(0, 200)
    }
    const placeholder = element.getAttribute('placeholder')
    if (placeholder) return placeholder
  }
  const text = (element.textContent || '').replace(/\s+/g, ' ').trim()
  if (text) return text.slice(0, 200)
  const title = element.getAttribute('title')
  return title ? title.trim() : element.tagName.toLowerCase()
}

function roleOf(element: Element): string {
  const explicit = element.getAttribute('role')
  if (explicit) return explicit
  if (element instanceof HTMLInputElement) return element.type === 'checkbox' || element.type === 'radio' ? 'checkbox' : 'input'
  if (element instanceof HTMLSelectElement) return 'select'
  if (element instanceof HTMLTextAreaElement) return 'textarea'
  if (element instanceof HTMLAnchorElement) return 'link'
  if (element instanceof HTMLButtonElement) return 'button'
  return element.tagName.toLowerCase()
}

function writableOf(element: Element): boolean {
  if (element instanceof HTMLInputElement) return !element.disabled && !element.readOnly && !['button', 'submit', 'reset', 'checkbox', 'radio', 'file'].includes(element.type)
  if (element instanceof HTMLTextAreaElement) return !element.disabled && !element.readOnly
  if (element instanceof HTMLSelectElement) return !element.disabled
  return element instanceof HTMLElement && element.isContentEditable
}

function disabledOf(element: Element): boolean {
  return element.matches(':disabled') || element.getAttribute('aria-disabled') === 'true'
}

function valueOf(element: Element): string | undefined {
  if (element instanceof HTMLInputElement) return element.type === 'password' ? undefined : element.value
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return element.value
  if (element instanceof HTMLElement && element.isContentEditable) return (element.textContent || '').slice(0, 200)
  return undefined
}

/** 拾取时回传的关键计算样式属性（覆盖面广但与交互相关）。 */
const INSPECT_STYLE_PROPS = [
  'display', 'position', 'width', 'height', 'margin', 'padding', 'color',
  'background-color', 'border', 'border-radius', 'font', 'font-size', 'font-weight',
  'line-height', 'text-align', 'flex', 'gap', 'grid-template-columns', 'overflow',
  'opacity', 'z-index', 'box-shadow', 'transform',
] as const

/** 最大回传的 outerHTML 长度。 */
const MAX_HTML = 4_000

/** 为一个元素生成稳定且唯一的选择器：id / 引用属性优先，否则沿祖先拼出唯一路径。 */
function selectorOf(element: Element, doc: Document): string {
  const ref = element.getAttribute(REF_ATTRIBUTE)
  if (ref) return `[${REF_ATTRIBUTE}="${cssEscape(ref)}"]`
  if (element.id && doc.querySelectorAll(`#${cssEscape(element.id)}`).length === 1) return `#${cssEscape(element.id)}`
  const parts: string[] = []
  let current: Element | null = element
  while (current !== null && current !== doc.documentElement) {
    const parent: Element | null = current.parentElement
    const tag = current.tagName.toLowerCase()
    if (parent === null) { parts.unshift(tag); break }
    const element: Element = current
    const sameTag = Array.from(parent.children).filter(child => child.tagName === element.tagName)
    parts.unshift(sameTag.length > 1 ? `${tag}:nth-of-type(${String(sameTag.indexOf(element) + 1)})` : tag)
    current = parent
  }
  return parts.join(' > ')
}

/** 把一个元素描述成拾取结果。 */
function inspectElement(element: Element, doc: Document, win: Window): AiSurfaceInspection {
  const style = win.getComputedStyle(element)
  const styles: Record<string, string> = {}
  for (const prop of INSPECT_STYLE_PROPS) {
    const value = style.getPropertyValue(prop)
    if (value && value !== 'none' && value !== 'normal' && value !== 'auto') styles[prop] = value
  }
  const rect = element.getBoundingClientRect()
  return {
    tag: element.tagName.toLowerCase(),
    selector: selectorOf(element, doc),
    html: element.outerHTML.slice(0, MAX_HTML),
    styles,
    rect: {
      x: Math.round(rect.x), y: Math.round(rect.y),
      width: Math.round(rect.width), height: Math.round(rect.height),
    },
    label: labelOf(element, doc),
    role: roleOf(element),
    writable: writableOf(element),
    disabled: disabledOf(element),
  }
}

/** 拾取会话的清理句柄。 */
interface PickSession {
  dispose(): void
}

/**
 * 进入一次元素拾取：悬停高亮，点击（或回车确认当前元素）后结束并给出结果，
 * Esc 或超时取消。只在真实交互环境（有 PointerEvent 的浏览器）里支持；
 * 无布局的测试环境返回取消说明。
 * @param doc - 页面文档。
 * @param win - 页面窗口。
 * @param timeoutMs - 等待上限。
 * @returns 拾取结果或取消说明。
 */
function pickElement(doc: Document, win: Window, timeoutMs: number): Promise<SurfaceResult> {
  const hasPointer = typeof (win as unknown as { PointerEvent?: unknown }).PointerEvent === 'function'
  // 无布局环境（jsdom 等）没有可点选的画面：直接说明，不挂起到超时。
  const hasLayout = (doc.body?.getBoundingClientRect().width ?? 0) > 0
  if (!hasPointer || !hasLayout) return Promise.resolve({ note: 'element picking needs an interactive browser' })
  return new Promise(resolve => {
    const highlight = doc.createElement('div')
    highlight.setAttribute('data-ai-surface-pick-highlight', '')
    Object.assign(highlight.style, {
      position: 'fixed', pointerEvents: 'none', zIndex: '2147483647', border: '2px solid #2563eb',
      background: 'rgba(37,99,235,.12)', borderRadius: '2px', transition: 'all 60ms ease-out',
    })
    let hovered: Element | null = null
    const place = (element: Element): void => {
      hovered = element
      const rect = element.getBoundingClientRect()
      Object.assign(highlight.style, { left: `${String(rect.x)}px`, top: `${String(rect.y)}px`, width: `${String(rect.width)}px`, height: `${String(rect.height)}px` })
    }
    const over = (event: Event): void => {
      const target = event.target
      if (target instanceof Element && !target.hasAttribute('data-ai-surface-pick-highlight')) place(target)
    }
    const finish = (result: SurfaceResult): void => {
      session.dispose()
      resolve(result)
    }
    const click = (event: Event): void => {
      event.preventDefault()
      event.stopPropagation()
      const target = event.target
      if (target instanceof Element) finish({ inspection: inspectElement(target, doc, win) })
    }
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') { event.preventDefault(); finish({ note: 'picking was cancelled' }) }
      else if (event.key === 'Enter' && hovered !== null) { event.preventDefault(); finish({ inspection: inspectElement(hovered, doc, win) }) }
    }
    const timer = setTimeout(() => { finish({ note: 'no element was picked in time' }) }, timeoutMs)
    const session: PickSession = {
      dispose: () => {
        clearTimeout(timer)
        doc.removeEventListener('pointerover', over, true)
        doc.removeEventListener('click', click, true)
        doc.removeEventListener('keydown', key, true)
        highlight.remove()
      },
    }
    doc.addEventListener('pointerover', over, true)
    doc.addEventListener('click', click, true)
    doc.addEventListener('keydown', key, true)
    ;(doc.body ?? doc.documentElement).appendChild(highlight)
  })
}

/**
 * 执行一次观察、动作或拾取。
 * @param request - 观察、动作或拾取。
 * @param root - 页面根节点（元素或同源文档）。
 * @param options - 拾取的等待上限。
 * @returns 有界结果；失败给出可读错误。
 */
export async function runSurface(request: SurfaceRequest, root: Element | Document, options: { readonly inspectTimeoutMs?: number } = {}): Promise<SurfaceResult> {
  const doc: Document = root instanceof Document ? root : root.ownerDocument
  const win: Window = doc.defaultView ?? window
  // 真实浏览器里 body 拥有非零尺寸；jsdom 等无布局环境恒为 0，据此选择是否信任矩形。
  const hasLayout = (): boolean => (doc.body?.getBoundingClientRect().width ?? 0) > 0
  let sequence = 0

  const describe = (element: Element): AiSurfaceElementLike => {
    let ref = element.getAttribute(REF_ATTRIBUTE)
    if (!ref) {
      ref = `ai-${Date.now().toString(36)}-${(sequence++).toString(36)}`
      element.setAttribute(REF_ATTRIBUTE, ref)
    }
    const value = valueOf(element)
    return {
      selector: `[${REF_ATTRIBUTE}="${cssEscape(ref)}"]`,
      role: roleOf(element),
      label: labelOf(element, doc),
      ...(value === undefined ? {} : { value }),
      writable: writableOf(element),
      disabled: disabledOf(element),
    }
  }

  if (request.op === 'inspect') {
    return pickElement(doc, win, Math.max(5_000, Math.min(120_000, options.inspectTimeoutMs ?? 60_000)))
  }

  if (request.op === 'observe') {
    const elements: AiSurfaceElementLike[] = []
    let truncated = false
    for (const element of root.querySelectorAll(INTERACTIVE)) {
      if (!visible(element, win, hasLayout)) continue
      if (elements.length >= MAX_ELEMENTS) { truncated = true; break }
      elements.push(describe(element))
    }
    const container = root instanceof Document ? (root.body ?? root.documentElement) : root
    const text = (((container as HTMLElement).innerText || container.textContent) || '').replace(/\n{3,}/g, '\n\n').slice(0, MAX_TEXT)
    return {
      observation: {
        snapshotId: `snap-${Date.now().toString(36)}`,
        kind: request.kind,
        title: doc.title || request.kind,
        text,
        elements,
        truncated: truncated || text.length >= MAX_TEXT,
      },
    }
  }

  const action = request.action
  const find = (selector: string): Element | null => {
    if (!selector) return null
    try { return root.querySelector(selector) } catch { return null }
  }
  const fire = (element: Element, type: string): void => { element.dispatchEvent(new Event(type, { bubbles: true })) }
  const setValue = (element: Element, value: string): void => {
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set as ((next: string) => void) | undefined
      if (setter) setter.call(element, value)
      else element.value = value
    } else if (element instanceof HTMLSelectElement) {
      element.value = value
    } else if (element instanceof HTMLElement && element.isContentEditable) {
      element.textContent = value
    }
    fire(element, 'input')
    fire(element, 'change')
  }

  const target = 'selector' in action && action.selector ? find(action.selector) : null
  try {
    if (action.name === 'wait') {
      const deadline = Date.now() + Math.max(100, Math.min(20_000, action.timeoutMs))
      while (Date.now() < deadline) {
        const element = find(action.selector)
        const ok = action.visible ? element !== null && visible(element, win, hasLayout) : element === null
        if (ok) return { outcome: { ok: true } }
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      return { outcome: { ok: false, error: 'wait timed out' } }
    }
    if (action.name === 'scroll') {
      win.scrollBy({ top: action.direction === 'up' ? -win.innerHeight * 0.8 : win.innerHeight * 0.8, behavior: 'instant' as ScrollBehavior })
      return { outcome: { ok: true } }
    }
    if (action.name === 'press' && target === null) {
      const focused = doc.activeElement ?? doc.body
      // 焦点可能落在页面范围之外（宿主聊天输入框）：越界时拒绝，不替页面外发键。
      if (root !== doc && !(root as Element).contains(focused)) {
        return { outcome: { ok: false, error: 'no focused element inside the page' } }
      }
      focused.dispatchEvent(new KeyboardEvent('keydown', { key: action.key, bubbles: true }))
      focused.dispatchEvent(new KeyboardEvent('keyup', { key: action.key, bubbles: true }))
      return { outcome: { ok: true } }
    }
    if (target === null) return { outcome: { ok: false, error: 'element not found' } }
    if (disabledOf(target) && action.name !== 'focus') return { outcome: { ok: false, error: 'element is disabled' } }
    if (action.name === 'click') (target as HTMLElement).click()
    else if (action.name === 'focus') { if (target instanceof HTMLElement) target.focus() }
    else if (action.name === 'submit') {
      if (target instanceof HTMLFormElement) target.requestSubmit()
      else target.closest('form')?.requestSubmit()
    } else if (action.name === 'fill' || action.name === 'select') setValue(target, action.value)
    else if (action.name === 'check') {
      if (target instanceof HTMLInputElement && target.checked !== action.checked) target.click()
    } else if (action.name === 'press') {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: action.key, bubbles: true }))
      target.dispatchEvent(new KeyboardEvent('keyup', { key: action.key, bubbles: true }))
    }
    return { outcome: { ok: true, element: describe(target) } }
  } catch (error) {
    return { outcome: { ok: false, error: String((error as Error)?.message || error) } }
  }
}

type AiSurfaceElementLike = {
  selector: string
  role: string
  label: string
  value?: string
  writable: boolean
  disabled: boolean
}
