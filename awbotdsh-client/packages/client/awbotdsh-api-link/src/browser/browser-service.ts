import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { stepExpression, type Step, type StepResult } from './browser-step.ts'
import { jsonText, num, record, strOf } from './narrow.ts'
import { callExtension } from './extension-runtime.ts'
import { parseCandidates, parseFingerprint, rankRelocation, type ElementFingerprint } from './adaptive.ts'
import { chunkText, fitText } from './budget.ts'
import { HostThrottle, hostOf, retryDelay, shouldRetry, type ThrottleOptions } from './throttle.ts'

export interface BrowserProfile {
  id: string
  name: string
  platform: string
  proxy?: { mode?: string; host?: string; hasPassword?: boolean }
}

export interface BrowserPage {
  id: string
  targetId?: string
  url: string
  title?: string
  profileId?: string
  profileName?: string
}

export interface BrowserServiceDeps {
  readonly dataDir: string
  readonly profiles: {
    list(): BrowserProfile[]
    get(id: string): BrowserProfile | null
    agentProfile(): BrowserProfile | null
    markOpened(id: string): void
  }
  readonly launch: {
    open(id: string, signal?: AbortSignal): Promise<{ profileId: string; name?: string; cdpPort: number; pid?: number; openedAt?: string }>
    close(id: string): Promise<{ closed: boolean }>
    closeAll(): Promise<{ closed: boolean }>
    listOpen(): Array<{ profileId: string; name?: string; pid?: number; openedAt?: string; cdpPort?: number }>
    pages(): Promise<BrowserPage[]>
    shutdown(): Promise<void>
  }
  readonly wsClient: {
    listPages(port: number, signal?: AbortSignal): Promise<BrowserPage[]>
    browserSession(port: number, timeoutMs?: number, targetId?: string, signal?: AbortSignal): Promise<BrowserSession>
  }
  readonly rpa: {
    run(task: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<Record<string, unknown>>
    status(): Record<string, unknown>
    catalog(profileId: string, options?: { signal?: AbortSignal }): Promise<unknown[]>
    get(profileId: string, workflowId: string, options?: { signal?: AbortSignal }): Promise<Record<string, unknown>>
    stop(profileId: string, workflowId: string, options?: { signal?: AbortSignal }): Promise<Record<string, unknown>>
  }
  readonly extensions: {
    list(): Array<{ id: string; name: string; version: string; builtin?: boolean; disabled?: boolean }>
    setEnabled(id: string, enabled: boolean): unknown
    runtimeId(id: string): string
  }
  readonly throttle?: ThrottleOptions | undefined
  /**
   * 可选：把长操作登记进「我的任务 → 系统任务」。
   * 由宿主在任务板就绪时注入；缺省时执行照常、只是不登记。
   */
  readonly executions?: {
    track<T>(
      spec: { key: string; title: string; sourceLabel: string; signal?: AbortSignal },
      run: (signal: AbortSignal, report: (line: string) => void) => Promise<T>,
    ): Promise<T>
  } | undefined
  kernelReady(): boolean
}

export interface BrowserSession {
  readonly page: { targetId: string; url?: string; title?: string } | null
  readonly sessionId: string
  call(method: string, params?: Record<string, unknown>, timeoutMs?: number, signal?: AbortSignal): Promise<Record<string, unknown>>
  browserCall(method: string, params?: Record<string, unknown>, timeoutMs?: number, signal?: AbortSignal): Promise<Record<string, unknown>>
  close(): void
}

export class BrowserServiceError extends HarnessError {
  constructor(message: string, code = 'BROWSER_ACTION_FAILED', options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'BrowserServiceError'
  }
}

const MAX_TEXT = 20_000
const MAX_JSON = 24_000
const MAX_WORKFLOW_BYTES = 1024 * 1024
/** Cookie 值上限：足够容纳会话令牌，又不会把整段页面数据塞进结果。 */
const MAX_COOKIE_VALUE = 4096
const MAX_COOKIE_NAME = 256
/** 单次读取/导入的 Cookie 条数上限。 */
const MAX_COOKIES = 500
/** 单次上传的文件数上限。 */
const MAX_UPLOAD_FILES = 10
const SAME_SITE = ['Strict', 'Lax', 'None'] as const
const AIPDD_ACTIONS = [
  'open_tab', 'close_tab', 'navigate', 'snapshot', 'read', 'act', 'wait', 'wait_for',
  'harvest', 'fill_form', 'list_tabs', 'tab_select', 'screenshot', 'finish',
] as const

/** 多平台发布页地址：与 AIPDD 扩展的 PUBLISH_TARGETS 保持同一组平台编码。 */
const PUBLISH_URLS: Record<string, string> = {
  weibo: 'https://weibo.com/',
  xiaohongshu: 'https://creator.xiaohongshu.com/publish/publish',
  douyin: 'https://creator.douyin.com/creator-micro/content/upload',
  zhihu: 'https://zhuanlan.zhihu.com/write',
  toutiao: 'https://mp.toutiao.com/profile_v4/graphic/publish',
  kuaishou: 'https://cp.kuaishou.com/',
  weixin_channels: 'https://channels.weixin.qq.com/platform/post/create',
  zsxq: 'https://wx.zsxq.com/',
  weixin: 'https://mp.weixin.qq.com/',
  baijiahao: 'https://baijiahao.baidu.com/builder/rc/edit?type=news',
  bilibili: 'https://member.bilibili.com/article-text/home?newArticle=true',
  jianshu: 'https://www.jianshu.com/writer',
  douban: 'https://www.douban.com/note/create',
}

/** 直接用 CDP 在各平台发布页填标题/正文并点击发布按钮；扩展不可用时的通用兜底。 */
const CDP_PUBLISH_SCRIPT = String.raw`(async (input) => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const visible = (el) => Boolean(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
  const textOf = (el) => String((el && (el.innerText || el.textContent || el.getAttribute('aria-label') || '')) || '').replace(/\s+/g, ' ').trim();
  const fire = (el, type) => { try { el.dispatchEvent(new Event(type, { bubbles: true })); } catch (_) {} };
  const setInput = (el, value) => {
    try { el.focus(); } catch (_) {}
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value); else el.value = value;
    fire(el, 'input'); fire(el, 'change');
  };
  const setEditable = (el, value) => {
    try { el.focus(); } catch (_) {}
    let done = false;
    try {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      selection.removeAllRanges();
      selection.addRange(range);
      done = document.execCommand('insertText', false, value);
    } catch (_) {}
    if (!done) {
      el.textContent = value;
      try { el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value })); } catch (_) { fire(el, 'input'); }
    } else fire(el, 'input');
  };
  try {
    if (document.readyState !== 'complete') await new Promise((resolve) => { window.addEventListener('load', resolve, { once: true }); setTimeout(resolve, 15000); });
    await sleep(1500);
    const titleSelectors = ['input[placeholder*="标题"]', 'textarea[placeholder*="标题"]', 'input[placeholder*="title" i]', 'input[aria-label*="标题"]'];
    let titleEl = null;
    for (const selector of titleSelectors) {
      try { titleEl = Array.from(document.querySelectorAll(selector)).find(visible) || null; } catch (_) { titleEl = null; }
      if (titleEl) break;
    }
    const contentSelectors = ['[contenteditable="true"]', '.ProseMirror', '.ql-editor', '.DraftEditor-root [contenteditable="true"]', 'textarea[placeholder*="正文"]', 'textarea[placeholder*="内容"]', 'textarea[placeholder*="描述"]'];
    let contentEl = null;
    for (const selector of contentSelectors) {
      try { contentEl = Array.from(document.querySelectorAll(selector)).find((el) => visible(el) && el !== titleEl) || null; } catch (_) { contentEl = null; }
      if (contentEl) break;
    }
    if (!contentEl) {
      try { contentEl = Array.from(document.querySelectorAll('textarea')).find((el) => visible(el) && el !== titleEl) || null; } catch (_) {}
    }
    if (titleEl && input.title) setInput(titleEl, input.title);
    if (contentEl) {
      if (contentEl.isContentEditable) setEditable(contentEl, input.text);
      else setInput(contentEl, input.text);
    } else if (titleEl && !input.title) {
      setInput(titleEl, input.text);
    }
    if (!titleEl && !contentEl) return JSON.stringify({ ok: false, publishedUrl: '', errorMsg: '未找到标题或正文输入框，请在该平台页面手动发布' });
    await sleep(500);
    const labels = ['发布', '发表', '立即发布', '发布文章', '发表文章', '提交'];
    const clickable = Array.from(document.querySelectorAll('button,[role="button"],a')).filter(visible);
    let publish = clickable.find((el) => labels.includes(textOf(el))) || clickable.find((el) => /\u53d1\u5e03|\u53d1\u8868/.test(textOf(el)) && !/\u53d6\u6d88|\u5b58\u8349\u7a3f|\u5b9a\u65f6/.test(textOf(el)));
    if (!publish) return JSON.stringify({ ok: false, publishedUrl: '', errorMsg: '已填写标题与正文，但未找到发布按钮，请在平台页确认发布' });
    try { publish.scrollIntoView({ block: 'center' }); } catch (_) {}
    publish.click();
    await sleep(1800);
    return JSON.stringify({ ok: true, publishedUrl: location.href, errorMsg: '' });
  } catch (error) {
    return JSON.stringify({ ok: false, publishedUrl: '', errorMsg: String((error && error.message) || error) });
  }
})`

export function normalizeBrowserUrl(raw: unknown): string {
  const text = strOf(raw).trim().slice(0, 4000)
  if (!text) throw new BrowserServiceError('A URL is required.', 'BROWSER_URL_INVALID')
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    throw new BrowserServiceError('The URL is invalid.', 'BROWSER_URL_INVALID')
  }
  if (!['http:', 'https:', 'about:'].includes(url.protocol) || (url.protocol === 'about:' && url.pathname !== 'blank')) {
    throw new BrowserServiceError('Only http(s) and about:blank URLs are allowed.', 'BROWSER_URL_BLOCKED')
  }
  return url.toString()
}

export function boundedJson(value: unknown, maxChars = MAX_JSON): string {
  const text = jsonText(value) ?? 'null'
  if (text.length <= maxChars) return text
  return JSON.stringify({ truncated: true, preview: text.slice(0, Math.max(0, maxChars - 40)) })
}

function abortError(): BrowserServiceError {
  return new BrowserServiceError('The browser operation was cancelled.', 'ABORTED')
}

const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024

/** 先按 base64 编码长度算出解码大小，避免为超限截图分配整块缓冲区。 */
export function decodeScreenshotBase64(data: string): Buffer {
  if (!data || data.length > Math.ceil(MAX_SCREENSHOT_BYTES / 3) * 4) {
    throw new BrowserServiceError('The screenshot exceeds the 8 MiB limit.', 'BROWSER_SCREENSHOT_TOO_LARGE')
  }
  if (data.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) {
    throw new BrowserServiceError('The browser returned invalid screenshot data.', 'BROWSER_SCREENSHOT_FAILED')
  }
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  if (data.length / 4 * 3 - padding > MAX_SCREENSHOT_BYTES) {
    throw new BrowserServiceError('The screenshot exceeds the 8 MiB limit.', 'BROWSER_SCREENSHOT_TOO_LARGE')
  }
  return Buffer.from(data, 'base64')
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError()
}

/** 校验 sameSite：接受大小写不敏感的 strict/lax/none，返回 CDP 拼写。 */
export function normalizeSameSite(raw: unknown): 'Strict' | 'Lax' | 'None' | undefined {
  const text = strOf(raw).trim().toLowerCase()
  if (!text) return undefined
  const found = SAME_SITE.find(item => item.toLowerCase() === text)
  if (found === undefined) throw new BrowserServiceError('sameSite must be Strict, Lax or None.', 'BROWSER_COOKIE_INVALID')
  return found
}

/** 校验并截断 cookie 值；超长直接拒绝，避免悄悄改写用户要设置的会话值。 */
export function boundedCookieValue(raw: unknown): string {
  const value = strOf(raw)
  if (value.length > MAX_COOKIE_VALUE) throw new BrowserServiceError(`The cookie value exceeds ${MAX_COOKIE_VALUE} characters.`, 'BROWSER_COOKIE_INVALID')
  return value
}

/**
 * 判断一个路径是否落在允许的根目录内。
 * 先用字面路径比较（不存在的路径也能判断），再对存在的部分取真实路径比较，防止 `..` 或符号链接越界。
 */
export async function pathInsideRoot(candidate: string, root: string): Promise<boolean> {
  if (!candidate || !root) return false
  const target = resolve(candidate)
  const base = resolve(root)
  const inside = (child: string, parent: string): boolean => {
    const rel = relative(parent, child)
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  }
  if (!inside(target, base)) return false
  try {
    const realBase = await realpath(base)
    const realTarget = await realpath(target)
    return inside(realTarget, realBase)
  } catch {
    // 目标还不存在（导出前的文件）：只比较字面路径，已在上面判定。
    return true
  }
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(abortError())
    }
    function done(): void {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function profileView(profile: BrowserProfile, open: boolean): Record<string, unknown> {
  return {
    id: profile.id,
    name: profile.name,
    platform: profile.platform,
    open,
    proxy: {
      mode: profile.proxy?.mode || 'direct',
      host: profile.proxy?.mode === 'proxy' ? profile.proxy.host || '' : '',
      hasPassword: profile.proxy?.hasPassword === true,
    },
  }
}

function targetIdOf(page: BrowserPage): string {
  return page.targetId || page.id || ''
}

function pageView(page: BrowserPage): Record<string, unknown> {
  return {
    profileId: page.profileId || '',
    targetId: targetIdOf(page),
    url: (page.url || '').slice(0, 2000),
    title: (page.title || '').slice(0, 300),
  }
}

/** 把 CDP 返回的 Cookie 压成有界视图；值是用户要的，保留但截断到上限。 */
function cookieView(raw: unknown): Record<string, unknown> {
  const item = record(raw)
  return {
    name: strOf(item.name).slice(0, MAX_COOKIE_NAME),
    value: strOf(item.value).slice(0, MAX_COOKIE_VALUE),
    domain: strOf(item.domain).slice(0, 253),
    path: strOf(item.path).slice(0, 1000),
    secure: item.secure === true,
    httpOnly: item.httpOnly === true,
    sameSite: strOf(item.sameSite).slice(0, 20),
    expires: num(item.expires, -1),
  }
}

/** 导出文件名：只留基名与安全字符，永远落在导出目录里。 */
function cookieFileName(raw: unknown): string {
  const name = strOf(raw).trim().replace(/^.*[\\/]/, '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100)
  if (!name || name === '.' || name === '..') return 'cookies.json'
  return name.endsWith('.json') ? name : name + '.json'
}

/** 把 CDP 按值返回的内容当步骤结果用：非对象值退回空结果，与旧 `|| {}` 一致。 */
function stepResultOf(value: unknown): StepResult {
  return typeof value === 'object' && value !== null ? { ...value } : {}
}

export class BrowserAutomationService {
  private queue: Promise<void> = Promise.resolve()
  private readonly lastTargets = new Map<string, string>()
  private readonly lifecycle = new AbortController()
  private readonly throttle: HostThrottle
  /** 选择器指纹缓存：键含会话/动作/选择器，按插入顺序淘汰最旧的，避免长会话无限增长。 */
  private readonly fingerprints = new Map<string, ElementFingerprint>()
  private static readonly FINGERPRINT_LIMIT = 512

  constructor(private readonly deps: BrowserServiceDeps) {
    this.throttle = new HostThrottle(deps.throttle)
  }

  private operationSignal(signal?: AbortSignal): AbortSignal {
    return signal ? AbortSignal.any([signal, this.lifecycle.signal]) : this.lifecycle.signal
  }

  private async exclusive<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
    throwIfAborted(signal)
    const previous = this.queue
    // 取消只拒绝当前调用，不能把后继操作放到仍在运行的前驱之前。
    // 队列尾始终等到前驱结束，再由每个操作自己决定取消还是执行。
    const operation = (async (): Promise<T> => {
      await previous
      throwIfAborted(signal)
      const result = await work()
      throwIfAborted(signal)
      return result
    })()
    this.queue = operation.then(() => undefined, () => undefined)
    if (!signal) return operation
    let onAbort!: () => void
    const cancelled = new Promise<never>((_resolve, reject) => {
      onAbort = (): void =>{  reject(abortError()) }
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()
    })
    operation.then(() =>{  signal.removeEventListener('abort', onAbort) }, () =>{  signal.removeEventListener('abort', onAbort) })
    return Promise.race([operation, cancelled])
  }

  private defaultProfileId(): string {
    return this.deps.profiles.agentProfile()?.id || ''
  }

  private profileId(raw?: unknown): string {
    const id = strOf(raw) || this.defaultProfileId()
    if (!id) throw new BrowserServiceError('No browser profile exists. Create one in Settings → Browser first.', 'BROWSER_PROFILE_MISSING')
    if (!this.deps.profiles.get(id)) throw new BrowserServiceError(`Browser profile "${id}" does not exist.`, 'BROWSER_PROFILE_MISSING')
    return id
  }

  private async opened(profileId: string, signal?: AbortSignal): Promise<{ profileId: string; cdpPort: number }> {
    throwIfAborted(signal)
    const alreadyOpen = this.deps.launch.listOpen().some(item => item.profileId === profileId)
    const state = await this.deps.launch.open(profileId, signal)
    if (signal?.aborted) {
      if (!alreadyOpen) await this.deps.launch.close(profileId).catch(() => undefined)
      throw abortError()
    }
    const cdpPort = state.cdpPort || 0
    if (!cdpPort) throw new BrowserServiceError('The browser window has no CDP endpoint.', 'BROWSER_NOT_READY')
    this.deps.profiles.markOpened(profileId)
    return { profileId, cdpPort }
  }

  private async pages(profileId: string, signal?: AbortSignal): Promise<BrowserPage[]> {
    const open = this.deps.launch.listOpen().find(item => item.profileId === profileId)
    if (!open) return []
    const list = await this.deps.wsClient.listPages(Number(open.cdpPort) || 0, signal)
    return (Array.isArray(list) ? list : []).map(page => ({ ...page, profileId }))
  }

  private async resolveTarget(
    profile: unknown,
    requested?: unknown,
    signal?: AbortSignal,
  ): Promise<{ profileId: string; cdpPort: number; targetId: string; page: BrowserPage }> {
    const profileId = this.profileId(profile)
    const state = await this.opened(profileId, signal)
    const pages = await this.pages(profileId, signal)
    const wanted = strOf(requested) || this.lastTargets.get(profileId) || ''
    const page = pages.find(item => targetIdOf(item) === wanted) || (!wanted ? pages[0] : undefined)
    if (!page || !targetIdOf(page)) {
      throw new BrowserServiceError(
        wanted ? `Browser tab "${wanted}" is no longer available.` : 'No browser tab is available. Open a tab first.',
        'BROWSER_TAB_MISSING',
      )
    }
    const targetId = targetIdOf(page)
    this.lastTargets.set(profileId, targetId)
    return { ...state, targetId, page }
  }

  private async sessionFor(target: { cdpPort: number; targetId: string }, signal?: AbortSignal): Promise<BrowserSession> {
    return this.deps.wsClient.browserSession(target.cdpPort, 10_000, target.targetId, signal)
  }

  /**
   * Navigate with per-host pacing and bounded retries.
   * A failed attempt is retried while attempts remain; the throttle delay grows
   * on slow responses and doubles after a failure, so a blocked host backs off.
   */
  private async navigate(session: BrowserSession, url: string, signal?: AbortSignal): Promise<string> {
    const host = hostOf(url)
    const maxAttempts = 3
    for (let attempt = 0; ; attempt += 1) {
      if (host) await abortableSleep(this.throttle.delayFor(host), signal)
      const startedAt = Date.now()
      const navigated = await session.call('Page.navigate', { url }, 20_000, signal)
      const errorText = strOf(navigated.errorText)
      const ok = !errorText
      const delay = host ? this.throttle.record(host, Date.now() - startedAt, ok) : 0
      if (!ok) {
        if (!shouldRetry(attempt, maxAttempts)) {
          throw new BrowserServiceError(`Navigation failed: ${errorText.slice(0, 300)}`, 'BROWSER_NAVIGATION_FAILED')
        }
        await abortableSleep(retryDelay(attempt, delay), signal)
        continue
      }
      await abortableSleep(500, signal)
      const current = await session.call('Runtime.evaluate', { expression: 'location.href', returnByValue: true }, 5000, signal)
      const resolvedUrl = strOf(record(current.result).value) || url
      if (!/^https?:|^about:blank$/i.test(resolvedUrl)) throw new BrowserServiceError('Navigation reached a blocked URL scheme.', 'BROWSER_URL_BLOCKED')
      return resolvedUrl
    }
  }

  capabilities(): Record<string, unknown> {
    const open = new Set(this.deps.launch.listOpen().map(item => item.profileId))
    const extensions = this.deps.extensions.list().map(item => ({
      id: item.id,
      name: item.name,
      version: item.version,
      builtin: item.builtin === true,
      disabled: item.disabled === true,
    }))
    const automaId = this.deps.extensions.runtimeId('automa')
    const aipddId = this.deps.extensions.runtimeId('aipdd-enterprise')
    return {
      service: 'awbotdsh-browser',
      defaultProfileId: this.defaultProfileId(),
      kernelReady: this.deps.kernelReady(),
      profiles: this.deps.profiles.list().map(item => profileView(item, open.has(item.id))),
      openWindows: this.deps.launch.listOpen().map(item => ({ profileId: item.profileId, name: item.name || '', pid: item.pid || 0, openedAt: item.openedAt || '' })),
      extensions,
      actions: {
        manage: ['open', 'close', 'close_all', 'list_tabs', 'open_tab', 'close_tab', 'activate_tab', 'navigate', 'back', 'cookies_get', 'cookies_set', 'cookies_clear', 'cookies_export', 'cookies_import'],
        read: ['text', 'all', 'html', 'attribute', 'count', 'snapshot', 'markdown', 'bbox'],
        act: ['click', 'fill', 'press', 'scroll', 'wait', 'select', 'check', 'submit', 'focus', 'hover', 'dblclick', 'rightclick', 'upload'],
      },
      resilience: {
        adaptiveRelocation: 'A repeated act on a stale selector relocates the element by fingerprint similarity; the result reports relocated.from and relocated.score.',
        navigationThrottle: 'Navigations are paced per host, retried up to 3 attempts, and back off after failures.',
        markdownRead: 'read mode=markdown converts the main content to Markdown and cuts it at a natural boundary; the result reports truncated and remaining.',
        bbox: 'read mode=bbox returns the rounded, bounded viewport rect {x,y,width,height} of the first match.',
        cookies: 'Cookies are read and written through Network.* CDP; values are returned to the caller but never logged, capped at 4096 characters, and export/import only touches $DSH_HOME/awbotdsh-browser/exports.',
        upload: 'upload sets files on an <input type=file> through DOM.setFileInputFiles; every path must exist inside the workspace or $DSH_HOME.',
      },
      rpa: {
        automaInstalled: Boolean(automaId),
        busy: this.deps.rpa.status().active === true,
        actions: ['status', 'list', 'get', 'run', 'stop'],
      },
      aipdd: { installed: Boolean(aipddId), actions: ['capabilities', 'status', 'execute'], primitives: AIPDD_ACTIONS },
      unifiedRpa: {
        tools: ['awbotdsh_rpa_observe', 'awbotdsh_rpa_act', 'awbotdsh_rpa_screenshot', 'awbotdsh_rpa_windows'],
        channels: ['managed', 'desktop'],
        fallback: 'DOM miss only; unknown or sensitive outcomes never retry',
      },
    }
  }

  extensions(): Record<string, unknown> {
    return {
      items: this.deps.extensions.list().map(item => ({
        id: item.id,
        name: item.name,
        version: item.version,
        builtin: item.builtin === true,
        disabled: item.disabled === true,
      })),
    }
  }

  setExtension(id: unknown, enabled: unknown): Record<string, unknown> {
    const key = strOf(id).trim()
    if (!this.deps.extensions.list().some(item => item.id === key)) throw new BrowserServiceError('The browser extension was not found.', 'BROWSER_EXTENSION_MISSING')
    this.deps.extensions.setEnabled(key, enabled === true)
    return { ...this.extensions(), restartRequired: true }
  }

  tabs(profileId?: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
    signal = this.operationSignal(signal)
    return this.exclusive(signal, async () => {
      const id = this.profileId(profileId)
      const items = await this.pages(id, signal)
      return { profileId: id, items: items.slice(0, 100).map(pageView) }
    })
  }

  manage(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    signal = this.operationSignal(signal)
    return this.exclusive(signal, async () => {
      const action = strOf(args.action)
      if (action === 'open') {
        const profileId = this.profileId(args.profileId)
        const state = await this.opened(profileId, signal)
        return { action, profileId, cdpPort: state.cdpPort }
      }
      if (action === 'close') {
        const profileId = this.profileId(args.profileId)
        this.lastTargets.delete(profileId)
        return { action, profileId, ...(await this.deps.launch.close(profileId)) }
      }
      if (action === 'close_all') {
        this.lastTargets.clear()
        return { action, ...(await this.deps.launch.closeAll()) }
      }
      if (action === 'list_tabs') {
        const profileId = this.profileId(args.profileId)
        const items = await this.pages(profileId, signal)
        return { action, profileId, items: items.slice(0, 100).map(pageView) }
      }
      const profileId = this.profileId(args.profileId)
      const state = await this.opened(profileId, signal)
      if (action === 'open_tab') {
        const url = normalizeBrowserUrl(args.url)
        const session = await this.deps.wsClient.browserSession(state.cdpPort, 10_000, '', signal)
        try {
          const created = await session.browserCall('Target.createTarget', { url }, 15_000, signal)
          const targetId = strOf(created.targetId)
          if (!targetId) throw new BrowserServiceError('The browser did not create a tab.', 'BROWSER_TAB_MISSING')
          this.lastTargets.set(profileId, targetId)
          return { action, profileId, targetId, url }
        } finally {
          session.close()
        }
      }
      const target = await this.resolveTarget(profileId, args.targetId, signal)
      const session = await this.sessionFor(target, signal)
      try {
        if (action === 'navigate') {
          const url = normalizeBrowserUrl(args.url)
          const resolvedUrl = await this.navigate(session, url, signal)
          return { action, profileId, targetId: target.targetId, url: resolvedUrl }
        }
        if (action === 'back') {
          // 优先走 CDP 历史栈：拿到当前条目在栈里的位置，再导航到前一条；
          // 没有历史（或 CDP 不支持 history）时退回页面里的 history.back()。
          let url = ''
          let usedCdp = false
          try {
            const history = await session.call('Page.getNavigationHistory', {}, 5000, signal)
            const entries = Array.isArray(history.entries) ? history.entries : []
            const index = Math.floor(num(history.currentIndex, -1))
            const previous = index > 0 ? record(entries[index - 1]) : {}
            const entryId = Math.floor(num(previous.id, 0))
            if (entryId > 0) {
              await session.call('Page.navigateToHistoryEntry', { entryId }, 10_000, signal)
              usedCdp = true
              url = strOf(previous.url).slice(0, 2000)
            }
          } catch (error) {
            if (signal?.aborted) throw error
          }
          if (!usedCdp) {
            await session.call('Runtime.evaluate', { expression: 'history.back()', returnByValue: true }, 5000, signal)
          }
          if (!url) {
            await abortableSleep(300, signal)
            const current = await session.call('Runtime.evaluate', { expression: 'location.href', returnByValue: true }, 5000, signal)
            url = strOf(record(current.result).value).slice(0, 2000)
          }
          return { action, profileId, targetId: target.targetId, url, via: usedCdp ? 'cdp' : 'history.back' }
        }
        if (action === 'activate_tab') {
          await session.call('Page.bringToFront', {}, 5000, signal).catch(() => {
            throwIfAborted(signal)
          })
          return { action, profileId, targetId: target.targetId }
        }
        if (action === 'close_tab') {
          await session.browserCall('Target.closeTarget', { targetId: target.targetId }, 5000, signal)
          if (this.lastTargets.get(profileId) === target.targetId) this.lastTargets.delete(profileId)
          return { action, profileId, targetId: target.targetId, closed: true }
        }
        if (action === 'cookies_get') {
          const urls = (Array.isArray(args.urls) ? args.urls : args.url === undefined ? [] : [args.url])
            .map(item => normalizeBrowserUrl(item))
            .slice(0, 20)
          const result = await session.call('Network.getCookies', urls.length ? { urls } : {}, 10_000, signal)
          const cookies = (Array.isArray(result.cookies) ? result.cookies : []).slice(0, MAX_COOKIES).map(item => cookieView(item))
          return { action, profileId, targetId: target.targetId, cookies, count: cookies.length }
        }
        if (action === 'cookies_set') {
          const cookie = this.cookieParam(args)
          const result = await session.call('Network.setCookie', { ...cookie }, 10_000, signal)
          return { action, profileId, targetId: target.targetId, name: cookie.name, domain: cookie.domain, path: cookie.path, success: result.success !== false }
        }
        if (action === 'cookies_clear') {
          const url = args.url === undefined || args.url === '' ? undefined : normalizeBrowserUrl(args.url)
          if (url) await session.call('Network.deleteCookies', { url }, 10_000, signal)
          else await session.call('Network.clearBrowserCookies', {}, 10_000, signal)
          return { action, profileId, targetId: target.targetId, cleared: url ? 'url' : 'all', ...(url ? { url } : {}) }
        }
        if (action === 'cookies_export' || action === 'cookies_import') {
          const dir = join(this.deps.dataDir, 'exports')
          if (action === 'cookies_export') {
            const result = await session.call('Network.getCookies', {}, 10_000, signal)
            const cookies = (Array.isArray(result.cookies) ? result.cookies : []).slice(0, MAX_COOKIES).map(item => cookieView(item))
            const file = join(dir, cookieFileName(args.file))
            await mkdir(dir, { recursive: true })
            await writeFile(file, JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), cookies }, null, 2))
            throwIfAborted(signal)
            return { action, profileId, targetId: target.targetId, path: file, count: cookies.length }
          }
          const file = join(dir, cookieFileName(args.file))
          const raw = await readFile(file, 'utf8').catch(() => {
            throw new BrowserServiceError('The cookie export file does not exist in the export directory.', 'BROWSER_COOKIE_FILE_MISSING')
          })
          let parsed: unknown
          try { parsed = JSON.parse(raw) } catch { throw new BrowserServiceError('The cookie export file is not valid JSON.', 'BROWSER_COOKIE_INVALID') }
          const entries = (Array.isArray(parsed) ? parsed : record(parsed).cookies)
          const items = Array.isArray(entries) ? entries.slice(0, MAX_COOKIES) : []
          let imported = 0
          let rejected = 0
          for (const item of items) {
            const source = record(item)
            if (!strOf(source.name) || !strOf(source.domain)) { rejected += 1; continue }
            try {
              const cookie = this.cookieParam(source)
              const result = await session.call('Network.setCookie', { ...cookie }, 10_000, signal)
              if (result.success === false) rejected += 1
              else imported += 1
            } catch (error) {
              if (signal?.aborted) throw error
              rejected += 1
            }
          }
          return { action, profileId, targetId: target.targetId, path: file, imported, rejected, count: items.length }
        }
      } finally {
        session.close()
      }
      throw new BrowserServiceError(`Unsupported browser action "${action}".`, 'BROWSER_ACTION_UNSUPPORTED')
    })
  }

  read(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    signal = this.operationSignal(signal)
    return this.exclusive(signal, async () => {
      const mode = strOf(args.mode) || 'text'
      if (!['text', 'all', 'html', 'attribute', 'count', 'snapshot', 'markdown', 'bbox'].includes(mode)) throw new BrowserServiceError(`Unsupported read mode "${mode}".`, 'BROWSER_ACTION_UNSUPPORTED')
      const maxChars = Math.max(1000, Math.min(MAX_TEXT, Math.floor(num(args.maxChars) || 12_000)))
      const selector = (strOf(args.selector) || 'body').trim().slice(0, 2000)
      if (!selector) throw new BrowserServiceError('A CSS selector is required.', 'BROWSER_SELECTOR_INVALID')
      const target = await this.resolveTarget(args.profileId, args.targetId, signal)
      const session = await this.sessionFor(target, signal)
      try {
        if (mode === 'html') {
          const expression = `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el ? el.outerHTML : ""; })()`
          const result = await session.call('Runtime.evaluate', { expression, returnByValue: true }, 15_000, signal)
          if (result.exceptionDetails) throw new BrowserServiceError('The page rejected the HTML read.', 'BROWSER_PAGE_ERROR')
          const html = strOf(record(result.result).value)
          return {
            profileId: target.profileId,
            targetId: target.targetId,
            mode,
            html: html.slice(0, maxChars),
            truncated: html.length > maxChars,
          }
        }
        let step: Step
        if (mode === 'snapshot') step = { op: 'snapshot', selectors: [selector], maxElements: 100 }
        else if (mode === 'markdown') step = { op: 'read', selectors: [selector], mode: 'markdown', maxChars, main: args.main !== false }
        else if (mode === 'attribute') step = { op: 'read', selectors: [selector], mode: 'attribute', attribute: strOf(args.attribute).slice(0, 100) || 'value' }
        else if (mode === 'count') step = { op: 'count', selectors: [selector] }
        else if (mode === 'bbox') step = { op: 'read', selectors: [selector], mode: 'bbox' }
        else if (mode === 'all') step = { op: 'read', selectors: [selector], mode: 'all' }
        else step = { op: 'read', selectors: [selector], mode: 'text' }
        const evaluated = await session.call(
          'Runtime.evaluate',
          { expression: stepExpression(step), awaitPromise: true, returnByValue: true },
          25_000,
          signal,
        )
        if (evaluated.exceptionDetails) throw new BrowserServiceError('The page rejected the read operation.', 'BROWSER_PAGE_ERROR')
        const value = stepResultOf(record(evaluated.result).value)
        if (value.error) throw new BrowserServiceError(value.error, 'BROWSER_PAGE_ERROR')
        const out: Record<string, unknown> = { profileId: target.profileId, targetId: target.targetId, url: target.page.url, mode }
        if (typeof value.value === 'string') {
          const fitted = mode === 'markdown' ? fitText(value.value, maxChars) : { text: value.value.slice(0, maxChars), truncated: value.value.length > maxChars }
          out.text = fitted.text
          out.truncated = fitted.truncated
          if (mode === 'markdown' && fitted.truncated) {
            // 截断点已落在自然边界；剩余部分可以按 chunkChars 继续分段读取，不再丢在半个词上。
            out.remaining = value.value.length - fitted.text.length
            out.chunks = chunkText(value.value, maxChars).length
          }
        }
        if (Array.isArray(value.values)) {
          out.values = value.values.slice(0, 100).map(item => (item || '').slice(0, maxChars))
          out.truncated = value.values.length > 100 || value.values.some(item => item.length > maxChars)
        }
        if (typeof value.count === 'number') out.count = value.count
        const bbox = record(value.bbox)
        if (mode === 'bbox' && bbox.x !== undefined) {
          out.bbox = {
            x: Math.round(num(bbox.x)),
            y: Math.round(num(bbox.y)),
            width: Math.round(num(bbox.width)),
            height: Math.round(num(bbox.height)),
          }
        }
        const elements = value.elements
        if (Array.isArray(elements)) out.elements = elements.slice(0, 100)
        const page = value.page
        if (page && typeof page === 'object') {
          out.page = { url: (page.url || '').slice(0, 2000), title: (page.title || '').slice(0, 300), text: (page.text || '').slice(0, maxChars) }
        }
        return out
      } finally {
        session.close()
      }
    })
  }

  act(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    signal = this.operationSignal(signal)
    return this.exclusive(signal, async () => {
      const action = strOf(args.action)
      if (!['click', 'fill', 'press', 'scroll', 'wait', 'select', 'check', 'submit', 'focus', 'hover', 'dblclick', 'rightclick', 'upload'].includes(action)) throw new BrowserServiceError(`Unsupported browser action "${action}".`, 'BROWSER_ACTION_UNSUPPORTED')
      const selector = strOf(args.selector).trim().slice(0, 2000)
      if (!['press', 'scroll'].includes(action) && !selector) throw new BrowserServiceError('A CSS selector is required for this action.', 'BROWSER_SELECTOR_INVALID')
      if (action === 'upload') {
        const target = await this.resolveTarget(args.profileId, args.targetId, signal)
        const session = await this.sessionFor(target, signal)
        try {
          const uploaded = await this.uploadFile(session, selector, args.files, signal)
          return { action, profileId: target.profileId, targetId: target.targetId, ...uploaded }
        } finally {
          session.close()
        }
      }
      let step: Step
      if (action === 'fill') step = { op: 'fill', selectors: [selector], value: strOf(args.value).slice(0, 20_000) }
      else if (action === 'select') step = { op: 'select', selectors: [selector], value: strOf(args.value) }
      else if (action === 'check') step = { op: 'check', selectors: [selector], checked: args.checked === undefined ? args.value === true : args.checked === true }
      else if (action === 'submit') step = { op: 'submit', selectors: [selector] }
      else if (action === 'wait') step = { op: 'wait', selectors: [selector], gone: args.gone === true, visible: args.visible !== false, timeoutMs: Math.max(500, Math.min(20_000, num(args.timeoutMs) || 10_000)) }
      else if (action === 'press') step = { op: 'press', key: (strOf(args.key) || 'Enter').slice(0, 50), ...(selector ? { selectors: [selector] } : {}) }
      else if (action === 'scroll') step = { op: 'scroll', direction: args.direction === 'up' ? 'up' : 'down' }
      else step = { op: action, selectors: [selector] } as Step
      const target = await this.resolveTarget(args.profileId, args.targetId, signal)
      const resolved = selector
        ? await this.resolveSelector(target, `${target.profileId}:${target.targetId}:${action}:${selector}`, [selector], signal)
        : { selectors: [] as string[] }
      if (resolved.relocated !== undefined) {
        step = { ...step, selectors: resolved.selectors } as Step
      }
      const result = await this.runStep(target, step, signal)
      if (result.ok === false || result.error) throw new BrowserServiceError(result.error || 'The browser action did not take effect.', 'BROWSER_ACTION_FAILED')
      return {
        action,
        profileId: target.profileId,
        targetId: target.targetId,
        result,
        ...(resolved.relocated === undefined ? {} : { relocated: resolved.relocated }),
      }
    })
  }

  /**
   * Run one page step and return its bounded result.
   */
  private async runStep(target: { cdpPort: number; targetId: string }, step: Step, signal?: AbortSignal): Promise<StepResult> {
    const session = await this.sessionFor(target, signal)
    try {
      const evaluated = await session.call(
        'Runtime.evaluate',
        { expression: stepExpression(step), awaitPromise: true, returnByValue: true },
        25_000,
        signal,
      )
      if (evaluated.exceptionDetails) throw new BrowserServiceError('The page rejected the browser action.', 'BROWSER_PAGE_ERROR')
      return stepResultOf(record(evaluated.result).value)
    } finally {
      session.close()
    }
  }

  /**
   * Resolve a selector through the stored fingerprint when it no longer matches.
   * The first successful match stores its fingerprint under the caller's key, and
   * a later miss relocates by similarity instead of failing outright.
   */
  private async resolveSelector(
    target: { cdpPort: number; targetId: string },
    key: string,
    selectors: readonly string[],
    signal?: AbortSignal,
  ): Promise<{ selectors: string[]; relocated?: { from: string; score: number } }> {
    const direct = await this.runStep(target, { op: 'count', selectors }, signal)
    if ((direct.count ?? 0) > 0) {
      const stored = this.fingerprints.get(key)
      if (stored === undefined) {
        const captured = await this.runStep(target, { op: 'fingerprint', selectors, candidates: 1 }, signal)
        const fingerprint = parseFingerprint(captured.fingerprint)
        if (fingerprint !== undefined) {
          this.fingerprints.set(key, fingerprint)
          if (this.fingerprints.size > BrowserAutomationService.FINGERPRINT_LIMIT) {
            const oldest = this.fingerprints.keys().next().value
            if (oldest !== undefined) this.fingerprints.delete(oldest)
          }
        }
      }
      return { selectors: [...selectors] }
    }
    const stored = this.fingerprints.get(key)
    if (stored === undefined) return { selectors: [...selectors] }
    const captured = await this.runStep(target, { op: 'fingerprint', selectors: [stored.path.join(' > ') || stored.tag], candidates: 120 }, signal)
    const ranked = rankRelocation(stored, parseCandidates(captured.candidates))
    const best = ranked[0]
    if (best === undefined) return { selectors: [...selectors] }
    return { selectors: [best.selector, ...selectors], relocated: { from: selectors[0] ?? '', score: best.score } }
  }

  /**
   * 收窄一个待设置的 Cookie：名称、域、路径有界，sameSite 只接受三种枚举，
   * 值超长直接拒绝。返回值原样交给 Network.setCookie。
   */
  private cookieParam(raw: Record<string, unknown>): { name: string; value: string; domain?: string; path?: string; secure?: boolean; httpOnly?: boolean; sameSite?: string; expires?: number } {
    const name = strOf(raw.name).trim()
    if (!name || name.length > MAX_COOKIE_NAME || /[\s;=,]/.test(name)) {
      throw new BrowserServiceError('A cookie name is required (no spaces, semicolons, equal signs or commas).', 'BROWSER_COOKIE_INVALID')
    }
    const value = boundedCookieValue(raw.value)
    const domain = strOf(raw.domain).trim().slice(0, 253)
    if (domain && !/^[a-z0-9.-]+$/i.test(domain)) throw new BrowserServiceError('The cookie domain is invalid.', 'BROWSER_COOKIE_INVALID')
    const path = strOf(raw.path).trim().slice(0, 1000) || '/'
    if (!path.startsWith('/')) throw new BrowserServiceError('The cookie path must start with "/".', 'BROWSER_COOKIE_INVALID')
    const sameSite = normalizeSameSite(raw.sameSite)
    const expires = raw.expires === undefined ? undefined : Math.floor(num(raw.expires, -1))
    if (expires !== undefined && (expires < 0 || expires > 8.64e12)) throw new BrowserServiceError('Cookie expires must be a non-negative Unix timestamp.', 'BROWSER_COOKIE_INVALID')
    return {
      name,
      value,
      ...(domain ? { domain } : {}),
      path,
      ...(raw.secure === undefined ? {} : { secure: raw.secure === true }),
      ...(raw.httpOnly === undefined ? {} : { httpOnly: raw.httpOnly === true }),
      ...(sameSite === undefined ? {} : { sameSite }),
      ...(expires === undefined ? {} : { expires }),
    }
  }

  /**
   * 校验待上传的文件：每个路径必须存在且落在工作区或 $DSH_HOME 内。
   * 越界时整批拒绝并给出可读错误，不做部分上传。
   */
  private async uploadPaths(raw: unknown, signal?: AbortSignal): Promise<string[]> {
    const items = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw])
      .map(item => strOf(item).trim())
      .filter(item => item.length > 0)
      .slice(0, MAX_UPLOAD_FILES)
    if (!items.length) throw new BrowserServiceError('At least one file path is required.', 'BROWSER_UPLOAD_INVALID')
    const roots = [process.cwd(), this.deps.dataDir].filter(root => root.length > 0)
    const paths: string[] = []
    for (const item of items) {
      throwIfAborted(signal)
      const path = resolve(item)
      let isFile = false
      try { isFile = (await stat(path)).isFile() } catch { isFile = false }
      if (!isFile) throw new BrowserServiceError(`The upload file does not exist: ${item}`, 'BROWSER_UPLOAD_INVALID')
      let allowed = false
      for (const root of roots) {
        if (await pathInsideRoot(path, root)) { allowed = true; break }
      }
      if (!allowed) throw new BrowserServiceError(`The upload path must stay inside the workspace or $DSH_HOME: ${item}`, 'BROWSER_UPLOAD_BLOCKED')
      paths.push(path)
    }
    return paths
  }

  /** 把文件挂到 <input type=file>：先按选择器解析后端节点 id，再交给 DOM.setFileInputFiles。 */
  private async uploadFile(session: BrowserSession, selector: string, raw: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const files = await this.uploadPaths(raw, signal)
    const document = await session.call('DOM.getDocument', { depth: 0 }, 10_000, signal)
    const rootId = Math.floor(num(record(document.root).nodeId, 0))
    if (!rootId) throw new BrowserServiceError('The page document is unavailable for upload.', 'BROWSER_CDP_FAILED')
    const found = await session.call('DOM.querySelector', { nodeId: rootId, selector }, 10_000, signal)
    const nodeId = Math.floor(num(found.nodeId, 0))
    if (!nodeId) throw new BrowserServiceError('The upload selector matched no element.', 'BROWSER_SELECTOR_INVALID')
    const described = await session.call('DOM.describeNode', { nodeId }, 10_000, signal)
    const backendNodeId = Math.floor(num(record(described.node).backendNodeId, 0))
    if (!backendNodeId) throw new BrowserServiceError('The upload target is not a DOM element.', 'BROWSER_CDP_FAILED')
    await session.call('DOM.setFileInputFiles', { files, backendNodeId }, 15_000, signal)
    return { files: files.length, paths: files.map(item => item.slice(-200)), nodeId, backendNodeId }
  }

  async screenshot(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    signal = this.operationSignal(signal)
    return this.exclusive(signal, async () => {
      const target = await this.resolveTarget(args.profileId, args.targetId, signal)
      const session = await this.sessionFor(target, signal)
      let data = ''
      try {
        const result = await session.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, 20_000, signal)
        data = strOf(result.data)
      } finally {
        session.close()
      }
      if (!data) throw new BrowserServiceError('The browser returned an empty screenshot.', 'BROWSER_SCREENSHOT_FAILED')
      const bytes = decodeScreenshotBase64(data)
      const dir = join(this.deps.dataDir, 'screenshots')
      await mkdir(dir, { recursive: true })
      const path = join(dir, `${Date.now()}-${randomUUID()}.png`)
      await writeFile(path, bytes)
      throwIfAborted(signal)
      return { profileId: target.profileId, targetId: target.targetId, path, bytes: bytes.length, mediaType: 'image/png' }
    })
  }

  automa(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    signal = this.operationSignal(signal)
    return this.exclusive(signal, async () => {
      const action = strOf(args.action)
      if (action === 'status') return { action, ...this.deps.rpa.status() }
      const profileId = this.profileId(args.profileId)
      if (action === 'list') return { action, profileId, items: (await this.deps.rpa.catalog(profileId, { signal })).slice(0, 100) }
      if (action === 'get') {
        const workflowId = strOf(args.workflowId).trim().slice(0, 200)
        if (!workflowId) throw new BrowserServiceError('workflowId is required.', 'BROWSER_WORKFLOW_MISSING')
        return { action, profileId, workflow: await this.deps.rpa.get(profileId, workflowId, { signal }) }
      }
      if (action === 'stop') {
        const workflowId = strOf(args.workflowId).trim().slice(0, 200)
        if (!workflowId) throw new BrowserServiceError('workflowId is required.', 'BROWSER_WORKFLOW_MISSING')
        return { action, profileId, ...(await this.deps.rpa.stop(profileId, workflowId, { signal })) }
      }
      if (action !== 'run') throw new BrowserServiceError(`Unsupported Automa action "${action}".`, 'BROWSER_ACTION_UNSUPPORTED')
      let workflow: Record<string, unknown>
      if (args.workflowId) {
        workflow = await this.deps.rpa.get(profileId, strOf(args.workflowId).slice(0, 200), { signal })
      } else if (args.workflow && typeof args.workflow === 'object' && !Array.isArray(args.workflow)) {
        workflow = args.workflow as Record<string, unknown>
      } else throw new BrowserServiceError('Provide workflowId or a workflow object.', 'BROWSER_WORKFLOW_MISSING')
      const serialized = jsonText(workflow)
      if (Buffer.byteLength(serialized ?? '', 'utf8') > MAX_WORKFLOW_BYTES) throw new BrowserServiceError('The workflow exceeds the 1 MiB limit.', 'BROWSER_WORKFLOW_TOO_LARGE')
      const startUrl = args.startUrl ? normalizeBrowserUrl(args.startUrl) : ''
      const timeoutSeconds = Math.max(30, Math.min(3600, Math.floor(num(args.timeoutSeconds) || 600)))
      const task = { workflow, profileId, startUrl, timeoutSeconds, params: args.params && typeof args.params === 'object' ? args.params : {} }
      const runOnce = (runSignal?: AbortSignal) =>
        this.deps.rpa.run(task, runSignal ? { signal: runSignal } : {})
      // 长任务登记进「系统任务」：执行中可见，用户关掉即中止。
      const executions = this.deps.executions
      const outcome = executions
        ? await executions.track(
          { key: `browser-rpa:${randomUUID()}`, title: strOf(workflow.name) || '浏览器自动化', sourceLabel: '浏览器自动化', ...(signal ? { signal } : {}) },
          async (trackSignal, report) => {
            report(`运行工作流 · ${profileId}`)
            return await runOnce(trackSignal)
          },
        )
        : await runOnce(signal)
      throwIfAborted(signal)
      return { action, profileId, ...outcome }
    })
  }

  aipdd(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    signal = this.operationSignal(signal)
    return this.exclusive(signal, async () => {
      const action = strOf(args.action)
      const profileId = this.profileId(args.profileId)
      const extensionId = this.deps.extensions.runtimeId('aipdd-enterprise')
      if (!extensionId) throw new BrowserServiceError('The bundled AIPDD browser extension is not installed.', 'BROWSER_EXTENSION_MISSING')
      if (action === 'capabilities') {
        const result = await callExtension(this.deps, profileId, extensionId, 'sidepanel.html', { type: 'AIPDD_RPA_CAPABILITIES' }, signal)
        return { action, ...result }
      }
      if (action === 'status') {
        const result = await callExtension(this.deps, profileId, extensionId, 'sidepanel.html', { type: 'AIPDD_RPA_STATUS' }, signal)
        const confirms = result.confirms
        return {
          action,
          phase: strOf(result.phase),
          hasToken: result.hasToken === true,
          version: strOf(result.version),
          pendingConfirmations: Array.isArray(confirms) ? confirms.length : 0,
          limits: result.limits || null,
        }
      }
      if (action !== 'execute') throw new BrowserServiceError(`Unsupported AIPDD action "${action}".`, 'BROWSER_ACTION_UNSUPPORTED')
      const primitive = strOf(args.primitive)
      if (!(AIPDD_ACTIONS as readonly string[]).includes(primitive)) throw new BrowserServiceError(`Unsupported AIPDD primitive "${primitive}".`, 'BROWSER_ACTION_UNSUPPORTED')
      const supplied = args.payload && typeof args.payload === 'object' && !Array.isArray(args.payload) ? args.payload as Record<string, unknown> : {}
      const payload: Record<string, unknown> = { ...supplied }
      if ((primitive === 'open_tab' || primitive === 'navigate') && payload.url) payload.url = normalizeBrowserUrl(payload.url)
      if (primitive === 'screenshot') {
        const execResult = await callExtension(this.deps, profileId, extensionId, 'sidepanel.html', { type: 'AIPDD_RPA_LOCAL_EXEC', action: { ...payload, action: primitive } }, signal)
        const dataUrl = strOf(record(execResult.data).screenshot)
        if (execResult.ok === true && /^data:image\/png;base64,/.test(dataUrl)) {
          const bytes = decodeScreenshotBase64(dataUrl.slice('data:image/png;base64,'.length))
          const dir = join(this.deps.dataDir, 'screenshots')
          await mkdir(dir, { recursive: true })
          const path = join(dir, `${Date.now()}-${randomUUID()}.png`)
          await writeFile(path, bytes)
          throwIfAborted(signal)
          return { action, primitive, ok: true, path, bytes: bytes.length, mediaType: 'image/png', tabId: record(execResult.data).tabId || 0 }
        }
        return { action, primitive, result: boundedJson(execResult) }
      }
      const result = await callExtension(this.deps, profileId, extensionId, 'sidepanel.html', { type: 'AIPDD_RPA_LOCAL_EXEC', action: { ...payload, action: primitive } }, signal)
      if (result.ok === false) {
        const message = strOf(result.errorMessage) || 'The AIPDD extension rejected the action.'
        throw new BrowserServiceError(message.slice(0, 500), strOf(result.code) || 'BROWSER_AIPDD_FAILED')
      }
      return { action, primitive, result }
    })
  }

  /** 用内置 AIPDD 扩展串行发布到各平台：扩展逐个开平台页填充并自动点发布，结果从扩展回执队列读取。 */
  distribute(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    signal = this.operationSignal(signal)
    return this.exclusive(signal, async () => {
      const codes = (Array.isArray(args.platformCodes) ? args.platformCodes : [])
        .flatMap(item => typeof item === 'string' && item.trim() ? [item.trim()] : [])
      if (!codes.length) throw new BrowserServiceError('At least one publish platform is required.', 'BROWSER_PUBLISH_INVALID')
      const unknown = codes.filter(code => PUBLISH_URLS[code] === undefined)
      if (unknown.length) throw new BrowserServiceError(`Unsupported publish platform: ${unknown.join(', ')}`, 'BROWSER_PLATFORM_UNSUPPORTED')
      const title = strOf(args.title).trim().slice(0, 200)
      const content = strOf(args.content).slice(0, 50_000)
      const profileId = this.profileId(args.profileId)
      const extensionId = this.deps.extensions.runtimeId('aipdd-enterprise')
      if (!extensionId) throw new BrowserServiceError('The bundled AIPDD browser extension is not installed.', 'BROWSER_EXTENSION_MISSING')
      const jobId = randomUUID()
      const ack = await callExtension(this.deps, profileId, extensionId, 'sidepanel.html', {
        type: 'AIPDD_DISTRIBUTE',
        jobId,
        payload: { platformCodes: codes, title, content, images: [], autoPublish: true },
      }, signal)
      if (ack.ok !== true) {
        throw new BrowserServiceError(strOf(ack.errorMsg) || 'The browser extension rejected the publish task.', strOf(ack.code) || 'BROWSER_EXTENSION_REJECTED')
      }
      const timeoutMs = Math.max(5_000, Math.min(900_000, Math.floor(num(args.timeoutMs) || 600_000)))
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        throwIfAborted(signal)
        await abortableSleep(1_000, signal)
        const pending = await callExtension(this.deps, profileId, extensionId, 'sidepanel.html', { type: 'AIPDD_PENDING_RECEIPTS' }, signal)
        const items: unknown[] = Array.isArray(pending.items) ? pending.items : []
        const found = items.find(item => record(item).jobId === jobId)
        if (!found) continue
        const item = record(found)
        const logs = (Array.isArray(item.logs) ? item.logs : []).map((rawLog) => {
          const log = record(rawLog)
          return {
            platformCode: strOf(log.platformCode),
            status: strOf(log.status) || 'FAILED',
            publishedUrl: strOf(log.publishedUrl),
            errorMsg: strOf(log.errorMsg),
          }
        })
        await callExtension(this.deps, profileId, extensionId, 'sidepanel.html', { type: 'AIPDD_RECEIPTS_ACK', jobIds: [jobId] }, signal).catch(() => undefined)
        return { jobId, logs }
      }
      throw new BrowserServiceError('Timed out waiting for the browser extension to publish.', 'BROWSER_PUBLISH_TIMEOUT')
    })
  }

  /** 扩展不可用或发布失败时的 CDP 兜底：开平台发布页、填标题与正文、点发布。 */
  cdpPublish(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    signal = this.operationSignal(signal)
    return this.exclusive(signal, async () => {
      const code = strOf(args.platformCode).trim()
      const url = PUBLISH_URLS[code]
      if (!url) throw new BrowserServiceError(`Unsupported publish platform: ${code}`, 'BROWSER_PLATFORM_UNSUPPORTED')
      const title = strOf(args.title).trim().slice(0, 200)
      const text = strOf(args.text).slice(0, 50_000)
      const profileId = this.profileId(args.profileId)
      const state = await this.opened(profileId, signal)
      const discovery = await this.deps.wsClient.browserSession(state.cdpPort, 10_000, '', signal)
      let targetId = ''
      try {
        const created = await discovery.browserCall('Target.createTarget', { url }, 15_000, signal)
        targetId = strOf(created.targetId)
      } finally {
        discovery.close()
      }
      if (!targetId) throw new BrowserServiceError('The browser did not create a publish tab.', 'BROWSER_TAB_MISSING')
      const session = await this.deps.wsClient.browserSession(state.cdpPort, 10_000, targetId, signal)
      try {
        const input = JSON.stringify({ title, text })
        const evaluated = await session.call(
          'Runtime.evaluate',
          { expression: `${CDP_PUBLISH_SCRIPT}(${input})`, awaitPromise: true, returnByValue: true },
          120_000,
          signal,
        )
        if (evaluated.exceptionDetails) throw new BrowserServiceError('The publish page rejected the CDP automation script.', 'BROWSER_CDP_FAILED')
        let outcome: Record<string, unknown> = {}
        const raw = record(evaluated.result).value
        if (typeof raw === 'string') {
          try { outcome = record(JSON.parse(raw)) } catch { outcome = {} }
        } else {
          outcome = record(raw)
        }
        const ok = outcome.ok === true
        return {
          platformCode: code,
          status: ok ? 'SUCCESS' : 'FAILED',
          publishedUrl: strOf(outcome.publishedUrl),
          errorMsg: strOf(outcome.errorMsg),
          method: 'cdp',
        }
      } finally {
        session.close()
      }
    })
  }

  async shutdown(): Promise<void> {
    this.lifecycle.abort()
    await this.queue.catch(() => undefined)
    await this.deps.launch.shutdown()
  }
}
