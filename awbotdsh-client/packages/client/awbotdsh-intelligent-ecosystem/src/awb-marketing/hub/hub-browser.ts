/**
 * 内置浏览器桥：复用 AWBotDSH 内置的指纹 Chromium（awbotdsh-api-link 持有）。
 *
 * 接入方式（见调研结论）：通过宿主工具面执行已注册的 `awbotdsh_browser_*` 工具，
 * - `awbotdsh_browser_manage`：open / open_tab / navigate / list_tabs / close_tab
 * - `awbotdsh_browser_read`：text / html / markdown / snapshot 等
 * - `awbotdsh_browser_act`：click / fill / press / scroll / wait 等
 * - `awbotdsh_browser_screenshot`
 * 登录态保存在内置浏览器的 profile 目录里，跨次运行保留。
 * 工具不可用（未安装 awbotdsh-api-link / 内核缺失）时抛出可行动错误，绝不静默伪造。
 */
import type { Context } from '@deepseek-ai/cordis'

interface ToolCallInput {
  calls: Array<{ type: 'tool-call'; id: string; name: string; arguments: string }>
  signal?: AbortSignal
}

interface ToolRegistry {
  execute?: (input: ToolCallInput, context?: { agent?: unknown }) => Promise<unknown>
}

export interface BrowserTab {
  profileId: string
  targetId: string
  url?: string
  title?: string
}

export class HubBrowser {
  constructor (private readonly ctx: Context) {}

  private registry (): ToolRegistry | undefined {
    return this.ctx.get('tools') as ToolRegistry | undefined
  }

  /** 宿主是否提供浏览器自动化工具（awbotdsh-api-link 已安装且启用）。 */
  available (): boolean {
    return typeof this.registry()?.execute === 'function'
  }

  /** 执行一个已注册的宿主工具并解包它的文本结果。 */
  private async call (name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    const registry = this.registry()
    if (typeof registry?.execute !== 'function') {
      throw new Error('内置浏览器不可用：请先安装并启用「接口能力」插件（awbotdsh-api-link），再在「应用基础设置 → 浏览器」确认内核已就绪')
    }
    const input: ToolCallInput = { calls: [{ type: 'tool-call', id: `${name}-${Date.now()}`, name, arguments: JSON.stringify(args) }] }
    if (signal) input.signal = signal
    const raw = await registry.execute(input)
    return textOf(raw)
  }

  /** 打开浏览器窗口（必要时启动），返回 profile 与 CDP 端口信息。 */
  async open (url?: string): Promise<string> {
    return this.call('awbotdsh_browser_manage', url ? { action: 'open', url } : { action: 'open' }, AbortSignal.timeout(60_000))
  }

  /**
   * 打开一个新标签页并切到前台。
   *
   * 内置 Chromium 首次加载随包 Automa 扩展时会自动弹出 `chrome-extension://…/newtab.html#/welcome`
   * 窗口，盖住平台登录页；这里在打开后关掉这类扩展欢迎页，并激活刚打开的标签页。
   */
  async openTab (url: string): Promise<string> {
    const opened = await this.call('awbotdsh_browser_manage', { action: 'open_tab', url }, AbortSignal.timeout(60_000))
    const targetId = parseTargetId(opened)
    // 首次启动时 onInstalled 触发的欢迎页可能稍晚出现：清理两次并留出时间。
    await this.closeExtensionWelcomeTabs()
    await new Promise(resolve => setTimeout(resolve, 250))
    await this.closeExtensionWelcomeTabs()
    if (targetId) {
      await this.call('awbotdsh_browser_manage', { action: 'activate_tab', targetId }, AbortSignal.timeout(10_000)).catch(() => undefined)
    }
    return opened
  }

  /** 关闭扩展自动弹出的欢迎 / 仪表盘标签页（Automa 的 newtab.html#/welcome 等）。 */
  private async closeExtensionWelcomeTabs (): Promise<void> {
    const listed = await this.call('awbotdsh_browser_manage', { action: 'list_tabs' }, AbortSignal.timeout(20_000)).catch(() => '')
    const payload = parseJsonObject(listed)
    const items = Array.isArray(payload?.items) ? payload.items : []
    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      const targetId = String(row.targetId ?? '').trim()
      const url = String(row.url ?? '')
      if (!targetId || !/^chrome-extension:\/\//iu.test(url)) continue
      if (/(newtab\.html|welcome|automa)/iu.test(url)) {
        await this.call('awbotdsh_browser_manage', { action: 'close_tab', targetId }, AbortSignal.timeout(10_000)).catch(() => undefined)
      }
    }
  }

  async navigate (targetId: string, url: string): Promise<string> {
    return this.call('awbotdsh_browser_manage', { action: 'navigate', targetId, url }, AbortSignal.timeout(60_000))
  }

  async listTabs (): Promise<string> {
    return this.call('awbotdsh_browser_manage', { action: 'list_tabs' }, AbortSignal.timeout(30_000))
  }

  async closeTab (targetId: string): Promise<string> {
    return this.call('awbotdsh_browser_manage', { action: 'close_tab', targetId }, AbortSignal.timeout(30_000))
  }

  /** 读取页面正文/HTML 等：mode 与 selector 同宿主工具。 */
  async read (options: { targetId?: string; mode?: string; selector?: string; maxChars?: number }): Promise<string> {
    const args: Record<string, unknown> = { mode: options.mode || 'markdown' }
    if (options.targetId) args.targetId = options.targetId
    if (options.selector) args.selector = options.selector
    if (options.maxChars) args.maxChars = options.maxChars
    return this.call('awbotdsh_browser_read', args, AbortSignal.timeout(60_000))
  }

  /** 页面交互：click / fill / press / scroll / wait 等。 */
  async act (options: { action: string; targetId?: string; selector?: string; value?: string; key?: string; ms?: number }): Promise<string> {
    const args: Record<string, unknown> = { action: options.action }
    for (const key of ['targetId', 'selector', 'value', 'key', 'ms'] as const) {
      if (options[key] !== undefined) args[key] = options[key]
    }
    return this.call('awbotdsh_browser_act', args, AbortSignal.timeout(60_000))
  }

  async screenshot (targetId?: string): Promise<string> {
    return this.call('awbotdsh_browser_screenshot', targetId ? { targetId } : {}, AbortSignal.timeout(60_000))
  }
}

/** 工具执行结果一般是内容块数组或文本；统一压成文本。 */
function textOf(raw: unknown): string {
  // 宿主 tools.execute 的批结果：{ results: [{ result: { value } }] }。
  const results = raw && typeof raw === 'object' ? (raw as { results?: unknown }).results : undefined
  if (Array.isArray(results)) {
    const value = (results[0] as { result?: { value?: unknown } } | undefined)?.result?.value
    if (typeof value === 'string') return value
  }
  if (typeof raw === 'string') return raw
  const rows = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' && Array.isArray((raw as { content?: unknown }).content)
    ? (raw as { content: unknown[] }).content
    : [raw])
  return rows.map((item) => {
    if (typeof item === 'string') return item
    if (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string') return (item as { text: string }).text
    try { return JSON.stringify(item) } catch { return String(item) }
  }).join('\n')
}

/** 解析宿主工具返回的 JSON 字符串；解析失败返回 null。 */
function parseJsonObject (value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

/** 从 open_tab 的回执里取新标签页的 targetId。 */
function parseTargetId (value: string): string {
  const payload = parseJsonObject(value)
  if (!payload) return ''
  const direct = String(payload.targetId ?? '').trim()
  if (direct) return direct
  const data = payload.data
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const nested = String((data as Record<string, unknown>).targetId ?? '').trim()
    if (nested) return nested
  }
  return ''
}
