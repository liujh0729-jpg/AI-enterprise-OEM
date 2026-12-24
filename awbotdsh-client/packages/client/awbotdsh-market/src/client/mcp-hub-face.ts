/**
 * MCP Hub 的数据面：把宿主既有 Remote 能力收成 McpHubFace。
 *
 * - 配置读写：settings Remote 的 MCP 配置命名空间（`mcp` 或 `mcp-manager` 等 mcp 前缀条目）；
 * - 运行状态 / 测试 / 重启：mcpManager Remote。
 *
 * 只在 apply 闭包里构造；读不到服务时给出可读错误，界面照常渲染。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { McpHubFace, McpServerInput, McpServerRow } from './mcp-hub.tsx'

/** Remote 调用的统一结果信封。 */
type RemoteResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error?: { readonly message?: string } }

/** 设置命名空间视图（只声明本文件读取的字段）。 */
interface SettingsNamespaceView {
  readonly ns: string
  readonly value: unknown
  readonly revision: number
}

/** settings Remote 的最小读取面。 */
interface SettingsRemote {
  describe(): Promise<RemoteResult<{ readonly namespaces: readonly SettingsNamespaceView[] }>>
  mutate(ns: string, ops: readonly unknown[], expectedRevision: number | undefined): Promise<RemoteResult<unknown>>
}

/** 一次 OAuth 授权的进度视图（只声明本文件读取的字段）。 */
interface McpOAuthAttemptView {
  readonly id: string
  readonly phase: string
  readonly authorizationUrl?: string
  readonly lastError?: string
}

/** 一条 MCP 服务器运行视图（只声明本文件读取的字段）。 */
interface McpServerStatusView {
  readonly state: string
  readonly reason?: string
  readonly lastError?: string
  /** connected 时已注册的工具数。 */
  readonly toolCount?: number
  /** connected 时连接完成的时间（epoch ms）。 */
  readonly connectedAt?: number
  /** connecting/reconnecting 时的尝试次数与上限。 */
  readonly attempt?: number
  readonly maxAttempts?: number
  /** reconnecting 时下一次重试时间（epoch ms）。 */
  readonly nextRetryAtMs?: number
}

interface McpServerView {
  readonly name: string
  readonly status: McpServerStatusView
  readonly authorization?: McpOAuthAttemptView
}

/** mcpManager Remote 的最小读取面。 */
interface McpManagerRemote {
  watch(signal?: AbortSignal): AsyncIterable<readonly McpServerView[]>
  probe(name: string, signal?: AbortSignal): Promise<RemoteResult<unknown>>
  restart(name: string): Promise<RemoteResult<void>>
  startAuthorization(name: string): Promise<RemoteResult<McpOAuthAttemptView>>
  signOut(name: string): Promise<RemoteResult<void>>
}

/** 非数组对象收窄。 */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 把未知值读成安全文本：字符串原样，数字与布尔转文本，对象与数组等得到空串。
 * 用于宽松 JSON 边界，避免 `String(object)` 产出 `[object Object]`。
 */
function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/** 宿主市场路由 `/awbotdsh-market` 上 `mcp.tools` 的返回项（只声明本文件读取的字段）。 */
interface McpToolPayload {
  readonly name?: unknown
  readonly rawName?: unknown
  readonly description?: unknown
  readonly parameters?: unknown
}

/** 解开 Remote 结果；失败时带出服务给出的可读信息。 */
function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw new Error(result.error?.message || 'MCP 服务调用失败')
  return result.value
}

/** 有界转义文本：结果进界面，必须短且纯文本。 */
function bounded(value: unknown, max = 600): string {
  return JSON.stringify(value)
    .replace(/[<>&]/g, (character: string) => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
    .slice(0, max)
}

/** 一次 OAuth 授权进度的可读摘要：阶段、授权链接或失败原因。 */
function authorizationText(attempt: McpOAuthAttemptView): string {
  const phase: Record<string, string> = {
    starting: '正在准备授权',
    'waiting-browser': '等待浏览器完成登录',
    exchanging: '正在换取令牌',
    committing: '正在保存授权',
    authorized: '已授权',
    cancelled: '授权已取消',
    failed: '授权失败',
  }
  const label = phase[attempt.phase] ?? attempt.phase
  const detail = attempt.authorizationUrl !== undefined
    ? `打开 ${attempt.authorizationUrl}`
    : attempt.lastError ?? ''
  return detail === '' ? `授权：${label}` : `授权：${label}（${detail}）`
}

/** 运行状态的一行摘要：带上后端给出的工具数、尝试次数、重试时间等统计。 */
function statusText(status: McpServerStatusView): string {
  const parts: string[] = [status.state]
  if (status.state === 'connected') {
    if (typeof status.toolCount === 'number') parts.push(`${status.toolCount} 个工具`)
    if (typeof status.connectedAt === 'number' && status.connectedAt > 0) {
      parts.push(`连接于 ${new Date(status.connectedAt).toLocaleTimeString()}`)
    }
  } else if (status.state === 'connecting' && typeof status.attempt === 'number') {
    parts.push(`第 ${status.attempt + 1} 次尝试`)
  } else if (status.state === 'reconnecting') {
    if (typeof status.attempt === 'number' && typeof status.maxAttempts === 'number') {
      parts.push(`第 ${status.attempt}/${status.maxAttempts} 次重连`)
    }
    if (typeof status.nextRetryAtMs === 'number' && status.nextRetryAtMs > 0) {
      parts.push(`下次重试 ${new Date(status.nextRetryAtMs).toLocaleTimeString()}`)
    }
  }
  const detail = status.reason ?? status.lastError
  if (detail !== undefined && detail !== '') parts.push(detail)
  return parts.join(' · ')
}

/**
 * 构造 MCP Hub 的数据面。
 * @param ctx - 客户端根上下文（读取 remote 服务）。
 * @returns 普通数据与回调组成的 face。
 */
export function createMcpHubFace(ctx: Context): McpHubFace {
  const services = (): { settings: SettingsRemote; mcpManager: McpManagerRemote } => {
    // 未声明的可选 Remote 服务走 ctx.get，缺失时返回 undefined 而不抛错，界面照常渲染。
    const remote: unknown = ctx.get('remote', false)
    const settings = ctx.get('remote.settings', false) as SettingsRemote | undefined
    const mcpManager = ctx.get('remote.mcpManager', false) as McpManagerRemote | undefined
    if (remote === undefined || settings === undefined || mcpManager === undefined) throw new Error('MCP 服务未挂载：请确认 MCP 管理器已随应用启动')
    return { settings, mcpManager }
  }
  const readNamespace = async (): Promise<{
    ns: string
    servers: Record<string, Record<string, unknown>>
    revision: number | undefined
  }> => {
    const described = unwrap(await services().settings.describe())
    const candidates = described.namespaces
      .map(item => ({ item, servers: isObject(item.value) && isObject(item.value.servers) ? item.value.servers : undefined }))
      .filter((entry): entry is { item: SettingsNamespaceView; servers: Record<string, unknown> } => entry.servers !== undefined)
    // 与宿主 mcp-tools 一致：优先 `mcp`，否则第一个以 mcp 开头的命名空间（如 `mcp-manager`）。
    const chosen = candidates.find(entry => entry.item.ns === 'mcp') ?? candidates.find(entry => /^mcp(?:$|[-_.])/.test(entry.item.ns))
    if (chosen === undefined) throw new Error('找不到 MCP 配置命名空间：settings 中没有带 servers 的 mcp 条目')
    const servers: Record<string, Record<string, unknown>> = {}
    for (const [key, entry] of Object.entries(chosen.servers)) {
      if (isObject(entry)) servers[key] = entry
    }
    return { ns: chosen.item.ns, servers, revision: chosen.item.revision }
  }
  const readRuntime = async (): Promise<{
    statuses: Record<string, string>
    registered: string[]
    authorizations: Record<string, string>
    note: string
  }> => {
    const controller = new AbortController()
    try {
      for await (const servers of services().mcpManager.watch(controller.signal)) {
        const statuses: Record<string, string> = {}
        const authorizations: Record<string, string> = {}
        for (const server of servers) {
          statuses[server.name] = statusText(server.status)
          const attempt = server.authorization
          if (attempt !== undefined) authorizations[server.name] = authorizationText(attempt)
        }
        return { statuses, registered: servers.map(server => server.name), authorizations, note: `${servers.length} 个 MCP 服务器由 MCP 管理器托管` }
      }
      return { statuses: {}, registered: [], authorizations: {}, note: '' }
    } catch {
      return { statuses: {}, registered: [], authorizations: {}, note: '运行状态暂不可用' }
    } finally {
      controller.abort()
    }
  }
  return {
    load: async () => {
      const { servers } = await readNamespace()
      const runtime = await readRuntime()
      const rows: McpServerRow[] = Object.entries(servers).map(([name, entry]) => {
        const transport = textOf(entry.transport) || 'stdio'
        const command = textOf(entry.command)
        const args = Array.isArray(entry.args) ? entry.args.map(item => textOf(item)) : []
        return {
          name,
          transport,
          command,
          args,
          target: transport === 'stdio' ? [command, ...args].filter(Boolean).join(' ') : textOf(entry.url),
          enabled: entry.enabled !== false,
          status: runtime.statuses[name] ?? null,
          ...runtime.authorizations[name] === undefined ? {} : { authorization: runtime.authorizations[name] },
          // 只有配置了 OAuth 的服务器才能授权/退出授权：界面据此隐藏按钮，而不是让人点了必然失败。
          hasOAuth: entry.oauth !== undefined,
        }
      })
      // 插件注册的服务器（例如内置 MCP）不在 settings 里：以「内置」行补上，状态取自管理器。
      for (const name of runtime.registered) {
        if (servers[name] !== undefined) continue
        rows.push({
          name,
          transport: 'stdio',
          command: '',
          args: [],
          target: '由插件注册（内置）',
          enabled: true,
          status: runtime.statuses[name] ?? null,
          managed: true,
        })
      }
      rows.sort((left, right) => left.name.localeCompare(right.name))
      return { servers: rows, note: runtime.note }
    },
    tools: async (server: string) => {
      const res = await fetch('/awbotdsh-market?method=' + encodeURIComponent('mcp.tools'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method: 'mcp.tools', server }),
      })
      const data: unknown = await res.json().catch(() => ({ ok: false, error: '返回不是 JSON' }))
      const body = isObject(data) ? data : {}
      if (body.ok !== true) throw new Error(typeof body.error === 'string' ? body.error : '读取工具列表失败')
      return (Array.isArray(body.items) ? body.items : [])
        .filter(isObject)
        .map((item: McpToolPayload) => ({
          name: typeof item.name === 'string' ? item.name : '',
          description: typeof item.description === 'string' ? item.description : '',
          parameters: isObject(item.parameters) ? item.parameters : {},
        }))
        .filter(item => item.name !== '')
    },
    save: async (input: McpServerInput) => {
      const name = input.name.trim()
      if (!name) throw new Error('请填写服务器名称')
      if (/[\s/]/.test(name)) throw new Error('名称不能包含空白或斜杠')
      if (input.transport === 'stdio' && !input.command.trim()) throw new Error('请填写启动命令')
      if (input.transport === 'streamable-http' && !input.url.trim()) throw new Error('请填写 MCP URL')
      const { ns, servers, revision } = await readNamespace()
      const entry = input.transport === 'stdio'
        ? { transport: 'stdio' as const, command: input.command.trim(), args: [...input.args], enabled: input.enabled }
        : { transport: 'streamable-http' as const, url: input.url.trim(), enabled: input.enabled }
      // 编辑时保留表单未覆盖的字段（env/headers/超时等）。
      const merged: Record<string, unknown> = { ...servers[name], ...entry }
      // 与宿主 entryFromInput 一致：按传输方式清理另一侧遗留字段。
      if (input.transport === 'stdio') {
        delete merged.url
        delete merged.headers
        delete merged.oauth
      } else {
        delete merged.command
        delete merged.args
        delete merged.env
        delete merged.cwd
      }
      unwrap(await services().settings.mutate(ns, [{ op: 'set', path: ['servers', name], value: merged }], revision))
      return `已保存 ${name}`
    },
    remove: async (name: string) => {
      const { ns, revision } = await readNamespace()
      unwrap(await services().settings.mutate(ns, [{ op: 'unset', path: ['servers', name] }], revision))
      return `已删除 ${name}`
    },
    setEnabled: async (name: string, enabled: boolean) => {
      const { ns, revision } = await readNamespace()
      unwrap(await services().settings.mutate(ns, [{ op: 'set', path: ['servers', name, 'enabled'], value: enabled }], revision))
      return `${enabled ? '已启用' : '已停用'} ${name}`
    },
    probe: async (name: string) => {
      const result = unwrap(await services().mcpManager.probe(name, AbortSignal.timeout(30_000)))
      return `${name} 测试结果：${bounded(result)}`
    },
    restart: async (name: string) => {
      unwrap(await services().mcpManager.restart(name))
      return `已请求重启 ${name}`
    },
    importText: async (text: string, options: { readonly fallbackName: string; readonly overwrite: boolean }) => {
      const parsed = parseServerImport(text, options.fallbackName)
      const { ns, servers, revision } = await readNamespace()
      const ops: Array<{ op: 'set'; path: string[]; value: Record<string, unknown> }> = []
      const lines: string[] = []
      for (const item of parsed) {
        const name = item.name.trim()
        if (!name || /[\s/]/.test(name)) {
          lines.push(`- ${name || '(unnamed)'}：名称不合法，跳过`)
          continue
        }
        const exists = servers[name] !== undefined
        if (exists && !options.overwrite) {
          lines.push(`- ${name}：已存在，跳过（勾选覆盖可替换）`)
          continue
        }
        const base: Record<string, unknown> = exists ? { ...servers[name] } : {}
        const entry: Record<string, unknown> = item.transport === 'stdio'
          ? { ...base, transport: 'stdio', command: item.command, args: [...item.args], enabled: item.enabled ?? true }
          : { ...base, transport: 'streamable-http', url: item.url, enabled: item.enabled ?? true }
        if (item.transport === 'stdio') { delete entry.url; delete entry.headers } else { delete entry.command; delete entry.args }
        if (item.env !== undefined) entry.env = item.env
        if (item.headers !== undefined) entry.headers = item.headers
        ops.push({ op: 'set', path: ['servers', name], value: entry })
        lines.push(`- ${name}：${exists ? '已覆盖' : '已导入'}（${String(entry.transport)}）`)
      }
      if (ops.length > 0) unwrap(await services().settings.mutate(ns, ops, revision))
      return `导入完成：${String(ops.length)} 个服务器\n${lines.join('\n')}`
    },
    authorize: async (name: string) => {
      const attempt = unwrap(await services().mcpManager.startAuthorization(name))
      const detail = attempt.authorizationUrl !== undefined
        ? `在浏览器打开：${attempt.authorizationUrl}`
        : attempt.lastError ?? `进度：${attempt.phase}`
      return `${name} 授权：${attempt.phase}\n${detail}`
    },
    signOut: async (name: string) => {
      unwrap(await services().mcpManager.signOut(name))
      return `已退出 ${name} 的授权`
    },
  }
}

/** 从粘贴的配置文本解析服务器，兼容 mcpServers JSON、mcp add 命令、启动命令与 URL。 */
function parseServerImport(raw: string, fallbackName: string): Array<{
  name: string
  transport: 'stdio' | 'streamable-http'
  command: string
  args: string[]
  url: string
  env?: Record<string, string>
  headers?: Record<string, string>
  enabled?: boolean
}> {
  const text = raw.trim()
  if (!text) throw new Error('没有可导入的内容')
  const split = (value: string): string[] => {
    const parts: string[] = []
    for (const match of value.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) parts.push(match[1] ?? match[2] ?? match[3] ?? '')
    return parts
  }
  const stringMap = (value: unknown): Record<string, string> | undefined => isObject(value)
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, String(item)]))
    : undefined
  if (text.startsWith('{') || text.startsWith('[')) {
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { throw new Error('JSON 格式不合法') }
    const block = isObject(parsed) ? parsed : {}
    const source = isObject(block.mcpServers) ? block.mcpServers : block
    const entries = Object.entries(source).filter(
      (pair): pair is [string, Record<string, unknown>] =>
        isObject(pair[1]) && (pair[1].command !== undefined || pair[1].url !== undefined),
    )
    if (entries.length === 0) throw new Error('JSON 里没有可识别的服务器条目')
    return entries.map(([name, entry]) => {
      const parts = split(textOf(entry.command))
      const args = Array.isArray(entry.args) ? entry.args.map(item => textOf(item)) : []
      const url = textOf(entry.url)
      const http = url !== '' || entry.type === 'http' || entry.transport === 'streamable-http'
      const enabled = entry.enabled !== false && entry.disabled !== true
      const headers = stringMap(entry.headers)
      const env = stringMap(entry.env)
      return http
        ? { name, transport: 'streamable-http' as const, command: '', args: [] as string[], url, enabled, ...(headers === undefined ? {} : { headers }) }
        : { name, transport: 'stdio' as const, command: parts[0] ?? '', args: [...parts.slice(1), ...args], url: '', enabled, ...(env === undefined ? {} : { env }) }
    })
  }
  const add = /^(?:claude|codex|dsh)\s+mcp\s+add\s+(.+)$/s.exec(text)
  if (add) {
    const tokens = split(add[1] ?? '')
    const env: Record<string, string> = {}
    const headers: Record<string, string> = {}
    let transport = ''
    let name = ''
    const rest: string[] = []
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index] ?? ''
      // `--` 结束选项：其后全是启动命令。
      if (token === '--') continue
      if (token === '-e' || token === '--env' || token === '-H' || token === '--header' || token === '-t' || token === '--transport' || token === '-s' || token === '--scope') {
        const pair = tokens[index + 1] ?? ''
        index += 1
        if (token === '-t' || token === '--transport') { transport = pair; continue }
        if (token === '-s' || token === '--scope') continue
        const equals = pair.indexOf('=')
        if (equals > 0) (token === '-e' || token === '--env' ? env : headers)[pair.slice(0, equals)] = pair.slice(equals + 1)
        continue
      }
      if (name === '') name = token
      else rest.push(token)
    }
    const target = rest.join(' ')
    if (!name || !target) throw new Error('mcp add 命令缺少服务器名或启动命令')
    if (/^https?:\/\//.test(target) || transport === 'http' || transport === 'sse') {
      return [{ name, transport: 'streamable-http' as const, command: '', args: [] as string[], url: target, ...(Object.keys(headers).length ? { headers } : {}) }]
    }
    const parts = split(target)
    return [{ name, transport: 'stdio' as const, command: parts[0] ?? '', args: parts.slice(1), url: '', ...(Object.keys(env).length ? { env } : {}) }]
  }
  if (/^https?:\/\/\S+$/.test(text)) {
    if (!fallbackName.trim()) throw new Error('URL 需要先填写名称')
    return [{ name: fallbackName.trim(), transport: 'streamable-http', command: '', args: [], url: text }]
  }
  if (/^[\w@./-]+\s/.test(text)) {
    if (!fallbackName.trim()) throw new Error('启动命令需要先填写名称')
    const parts = split(text)
    return [{ name: fallbackName.trim(), transport: 'stdio', command: parts[0] ?? '', args: parts.slice(1), url: '' }]
  }
  throw new Error('无法识别的格式：支持 mcpServers JSON、mcp add 命令、启动命令或 URL')
}
