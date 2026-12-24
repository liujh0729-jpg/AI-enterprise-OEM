/**
 * MCP 管理工具（Host 半）：每个动作一个独立、语义明确的 Agent 工具。
 *
 * 数据源与 MCP Hub 界面相同，不新增接口：
 *   - 配置读写：宿主 `settings` 服务的 MCP 命名空间（mcp-manager 的 config.servers）；
 *   - 运行状态 / 连接测试 / 重启：宿主 `mcpManager` 服务。
 *
 * 安全：env / headers 的值可能是 `${credential:…}` 模板。工具只回显纯模板本身，
 * 其余值一律掩码，绝不解析凭据明文；删除要求 confirmed=true，停用是显式 enabled=false。
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'

/** 与 MCP client 的 `serverName` 规则一致：工具命名空间 `mcp__<name>__<tool>` 依赖它。 */
const SERVER_NAME = /^[A-Za-z0-9_-]{1,32}$/

/** 单个工具返回文本的上限，避免把整份配置灌进上下文。 */
const MAX_OUTPUT = 4000

type JsonObject = Record<string, unknown>

/** 路径寻址写操作，与 settings mutate 的线格式一致。 */
type PathOp =
  | { op: 'set'; path: string[]; value: unknown }
  | { op: 'unset'; path: string[] }

/** settings 命名空间视图（只声明本文件读取的字段）。 */
interface SettingsNamespace {
  readonly ns: string
  readonly value: unknown
  readonly revision?: number
}

/** 宿主 settings 服务的最小面。 */
interface SettingsService {
  describe(): SettingsNamespace[]
  mutate(ns: string, ops: readonly PathOp[], expectedRevision?: number): Promise<unknown>
}

/** 一条 MCP 服务器运行视图（只声明本文件读取的字段）。 */
interface McpServerView {
  readonly name: string
  readonly configured?: boolean
  readonly status?: unknown
}

/** 一次 OAuth 授权的进度视图（只声明本文件读取的字段）。 */
interface McpOAuthAttempt {
  readonly id: string
  readonly phase: string
  readonly authorizationUrl?: string
  readonly lastError?: string
}

/** 宿主 mcpManager 服务的最小面。 */
interface McpManagerService {
  list(): McpServerView[]
  probe(name: string, options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<unknown>
  restart(name: string): Promise<void>
  startAuthorization(name: string): Promise<McpOAuthAttempt>
  signOut(name: string): Promise<void>
}

/** 一次调用可用的宿主服务；缺席的为 undefined。 */
interface McpToolDeps {
  readonly settings: SettingsService | undefined
  readonly manager: McpManagerService | undefined
}

/** 读到的 MCP 配置命名空间。 */
interface McpNamespace {
  readonly ns: string
  readonly servers: Record<string, JsonObject>
  readonly revision: number | undefined
}

/** mcp_server_save 接受的显式字段。 */
interface SaveInput {
  name: string
  transport?: 'stdio' | 'streamable-http'
  command?: string
  args?: string[]
  url?: string
  cwd?: string
  env?: Record<string, unknown>
  headers?: Record<string, unknown>
  enabled?: boolean
  toolLoading?: 'eager' | 'on-demand'
  startupTimeoutMs?: number
  toolCallTimeoutMs?: number
  closeTimeoutMs?: number
}

/** 非数组对象收窄。 */
function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 读成对象：非对象一律得到空对象。 */
function record(value: unknown): JsonObject {
  return isObject(value) ? value : {}
}

/** 标量转文本：假值得到空串，对象与数组得不到文本。 */
function strOf(value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

/** 有界纯文本：超出上限时截断并标注。 */
function bounded(text: string): string {
  return text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n…（已截断 / truncated）` : text
}

/** 敏感值处理：完整的模板引用原样保留，其它值一律掩码。 */
function maskSensitive(value: string): string {
  return /^\$\{[^}]+\}$/.test(value.trim()) ? value.trim() : '***'
}

/** 把 env / headers 映射渲染成有界行。 */
function pairLines(label: string, value: unknown): string[] {
  if (!isObject(value)) return []
  const keys = Object.keys(value).sort()
  if (keys.length === 0) return [`${label}: (none)`]
  return [`${label}:`, ...keys.map(key => `  ${key} = ${maskSensitive(strOf(value[key]) || JSON.stringify(value[key]))}`)]
}

/** 运行状态一行摘要。 */
function statusText(status: unknown): string {
  const view = record(status)
  const state = strOf(view.state) || 'unknown'
  const detail = strOf(view.reason) || strOf(view.lastError)
  const tools = typeof view.toolCount === 'number' ? ` tools=${String(view.toolCount)}` : ''
  return detail ? `${state}${tools}: ${detail}` : `${state}${tools}`
}

/** 一个服务器条目的完整可读详情（敏感值已掩码）。 */
function entryLines(name: string, entry: JsonObject, status?: string): string[] {
  const transport = strOf(entry.transport) || 'stdio'
  const lines = [
    `name: ${name}`,
    `transport: ${transport}`,
    `enabled: ${entry.enabled !== false}`,
  ]
  if (transport === 'stdio') {
    const args = Array.isArray(entry.args) ? entry.args.map(strOf).filter(Boolean) : []
    lines.push(`command: ${strOf(entry.command) || '(unset)'}`)
    lines.push(`args: ${args.length ? args.join(' ') : '(none)'}`)
    lines.push(`cwd: ${strOf(entry.cwd) || '(default)'}`)
    lines.push(...pairLines('env', entry.env))
  } else {
    lines.push(`url: ${strOf(entry.url) || '(unset)'}`)
    lines.push(...pairLines('headers', entry.headers))
  }
  lines.push(`startupTimeoutMs: ${strOf(entry.startupTimeoutMs) || '30000'}`)
  if (entry.toolCallTimeoutMs !== undefined) lines.push(`toolCallTimeoutMs: ${strOf(entry.toolCallTimeoutMs)}`)
  if (entry.closeTimeoutMs !== undefined) lines.push(`closeTimeoutMs: ${strOf(entry.closeTimeoutMs)}`)
  lines.push(`toolLoading: ${strOf(entry.toolLoading) || 'eager'}`)
  if (entry.oauth !== undefined) lines.push('oauth: configured (values hidden)')
  if (status !== undefined) lines.push(`status: ${status}`)
  return lines
}

/** 解析服务器名；不合法时给出可读错误。 */
function serverName(raw: unknown): string {
  const name = strOf(raw).trim()
  if (!SERVER_NAME.test(name)) {
    throw new Error('无效的 MCP 服务器名：需匹配 [A-Za-z0-9_-]{1,32} (invalid MCP server name)')
  }
  return name
}

/** 读宿主服务；缺席时返回 undefined，由各工具给出针对性错误。 */
function depsOf(ctx: Context): McpToolDeps {
  return {
    settings: ctx.get('settings', false) as SettingsService | undefined,
    manager: ctx.get('mcpManager', false) as McpManagerService | undefined,
  }
}

/** 配置类工具要求的 settings 服务。 */
function requireSettings(deps: McpToolDeps): SettingsService {
  if (deps.settings === undefined) {
    throw new Error('MCP 配置服务不可用：宿主未挂载 settings (MCP settings service is not mounted)')
  }
  return deps.settings
}

/** 运行类工具要求的 mcpManager 服务。 */
function requireManager(deps: McpToolDeps): McpManagerService {
  if (deps.manager === undefined) {
    throw new Error('MCP 管理器不可用：宿主未挂载 mcpManager (MCP manager service is not mounted)')
  }
  return deps.manager
}

/**
 * 定位 MCP 配置命名空间：优先 `mcp`，否则第一个以 mcp 开头且带 servers 的命名空间
 * （部署里 mcp-manager 行可能以 `mcp-manager` 作为入口 id）。
 */
function readNamespace(settings: SettingsService): McpNamespace {
  const described = settings.describe()
  const candidates = described.filter(
    (item): item is SettingsNamespace & { value: JsonObject } => isObject(item.value) && isObject(item.value.servers),
  )
  const chosen = candidates.find(item => item.ns === 'mcp') ?? candidates.find(item => /^mcp(?:$|[-_.])/.test(item.ns))
  if (chosen === undefined) {
    throw new Error('找不到 MCP 配置命名空间：settings 中没有带 servers 的 mcp 条目 (no MCP settings namespace with servers)')
  }
  const servers: Record<string, JsonObject> = {}
  for (const [key, entry] of Object.entries(record(chosen.value.servers))) {
    if (isObject(entry)) servers[key] = entry
  }
  return { ns: chosen.ns, servers, revision: chosen.revision }
}

/**
 * 读一次 revision 后写入；失败时说明是并发冲突还是被拒绝。
 * @param settings - 宿主 settings 服务。
 * @param build - 基于当前配置生成写操作；返回空数组表示无需写入。
 * @returns 写入后的一句话结果。
 */
async function mutateMcp(
  settings: SettingsService,
  build: (state: McpNamespace) => { ops: PathOp[]; done: string },
): Promise<string> {
  const state = readNamespace(settings)
  const { ops, done } = build(state)
  if (ops.length === 0) return done
  try {
    await settings.mutate(state.ns, ops, state.revision)
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`写入 MCP 配置失败（settings.${state.ns}）：${message}；配置可能已被并发修改，请重新读取后重试 (MCP configuration write failed; re-read and retry)`)
  }
  return done
}

/** 字符串映射入参：只接受标量值，键名保持原样。 */
function stringMap(value: Record<string, unknown> | undefined, field: string): Record<string, string> | undefined {
  if (value === undefined) return undefined
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') out[key] = item
    else if (typeof item === 'number' || typeof item === 'boolean') out[key] = String(item)
    else throw new Error(`${field}.${key} 必须是字符串 (must be a string)`)
  }
  return out
}

/** 从粘贴文本解析出的一条服务器（尚未校验，交由 entryFromInput 收口）。 */
interface ParsedServer {
  readonly name: string
  readonly input: Omit<SaveInput, 'name'>
  /** 解析中发现、需要提示但不致命的问题。 */
  readonly warnings: readonly string[]
}

/** 粗略按空白切分命令行（支持单双引号）。 */
function splitCommand(text: string): string[] {
  const parts: string[] = []
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g
  for (const match of text.matchAll(pattern)) parts.push(match[1] ?? match[2] ?? match[3] ?? '')
  return parts
}

/**
 * 把一段粘贴文本解析成若干服务器定义，兼容常见格式：
 * `mcpServers` JSON 块（Claude/Cursor）、裸 JSON 条目、`claude mcp add` / `codex mcp add` 命令、
 * `npx …` / `node …` 启动命令、以及 `https://…` 端点 URL。
 * @param raw - 用户粘贴的原文本。
 * @param hintName - 文本未携带名称时使用的名称（来自表单的名称字段）。
 * @returns 解析出的服务器列表；无法识别时抛出可读错误。
 */
export function parseServerImport(raw: string, hintName = ''): ParsedServer[] {
  const text = raw.trim()
  if (!text) throw new Error('没有可导入的内容 (nothing to import)')

  const fromEntry = (name: string, entry: JsonObject): ParsedServer => {
    const warnings: string[] = []
    const transport = strOf(entry.type) === 'http' || strOf(entry.transport) === 'streamable-http' ? 'streamable-http' : 'stdio'
    const url = strOf(entry.url)
    const effective = transport === 'stdio' && url !== '' ? 'streamable-http' : transport
    const input: Omit<SaveInput, 'name'> = { transport: effective }
    if (effective === 'stdio') {
      const parts = splitCommand(strOf(entry.command))
      const args = Array.isArray(entry.args) ? entry.args.map(strOf) : []
      input.command = parts[0] ?? ''
      input.args = [...parts.slice(1), ...args]
      if (isObject(entry.env)) input.env = entry.env
      if (strOf(entry.cwd)) input.cwd = strOf(entry.cwd)
    } else {
      input.url = url
      if (isObject(entry.headers)) input.headers = entry.headers
    }
    if (strOf(entry.disabled) === 'true' || entry.disabled === true || entry.enabled === false) input.enabled = false
    if (entry.type !== undefined && !['stdio', 'http', 'sse', 'streamable-http'].includes(strOf(entry.type))) {
      warnings.push(`未知传输类型 "${strOf(entry.type)}"，按 ${effective} 处理`)
    }
    return { name, input, warnings }
  }

  if (text.startsWith('{') || text.startsWith('[')) {
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { throw new Error('JSON 格式不合法 (invalid JSON)') }
    const block = record(parsed)
    const entries: Array<[string, JsonObject]> = isObject(block.mcpServers)
      ? Object.entries(block.mcpServers).filter((pair): pair is [string, JsonObject] => isObject(pair[1]))
      : isObject(parsed)
        ? Object.entries(parsed).filter(
          (pair): pair is [string, JsonObject] =>
            isObject(pair[1]) && (pair[1].command !== undefined || pair[1].url !== undefined),
        )
        : []
    if (entries.length === 0) throw new Error('JSON 里没有可识别的服务器条目 (no server entries found)')
    return entries.map(([name, entry]) => fromEntry(name, entry))
  }

  const add = /^(?:claude|codex|dsh)\s+mcp\s+add\s+(.+)$/s.exec(text)
  if (add) {
    const tokens = splitCommand(add[1] ?? '')
    const flagsWithValue = new Set(['-e', '--env', '-H', '--header', '-s', '--scope', '-t', '--transport'])
    let name = ''
    let transport = ''
    const env: Record<string, string> = {}
    const headers: Record<string, string> = {}
    const rest: string[] = []
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index] ?? ''
      // `--` 结束选项：其后全是启动命令。
      if (token === '--') continue
      if (flagsWithValue.has(token)) {
        const key = token === '-e' || token === '--env' ? 'env' : token === '-H' || token === '--header' ? 'headers' : 'other'
        const pair = tokens[index + 1] ?? ''
        index += 1
        if (key === 'other') { if (token === '-t' || token === '--transport') transport = pair; continue }
        const equals = pair.indexOf('=')
        if (equals > 0) (key === 'env' ? env : headers)[pair.slice(0, equals)] = pair.slice(equals + 1)
        continue
      }
      if (name === '') name = token
      else rest.push(token)
    }
    const target = rest.join(' ')
    if (!name || !target) throw new Error('mcp add 命令缺少服务器名或启动命令 (missing name or command)')
    if (/^https?:\/\//.test(target) || transport === 'http' || transport === 'sse') {
      return [{ name, input: { transport: 'streamable-http', url: target, ...(Object.keys(headers).length ? { headers } : {}) }, warnings: transport === 'sse' ? ['sse 已按 streamable-http 处理'] : [] }]
    }
    const parts = splitCommand(target)
    return [{ name, input: { transport: 'stdio', command: parts[0] ?? '', args: parts.slice(1), ...(Object.keys(env).length ? { env } : {}) }, warnings: [] }]
  }

  if (/^https?:\/\/\S+$/.test(text)) {
    const name = hintName.trim()
    if (!name) throw new Error('URL 需要服务器名称：请先填写名称再导入 (a URL needs a server name)')
    return [{ name, input: { transport: 'streamable-http', url: text }, warnings: [] }]
  }

  if (/^[\w@./-]+\s/.test(text)) {
    const name = hintName.trim()
    if (!name) throw new Error('启动命令需要服务器名称：请先填写名称再导入 (a command needs a server name)')
    const parts = splitCommand(text)
    return [{ name, input: { transport: 'stdio', command: parts[0] ?? '', args: parts.slice(1) }, warnings: [] }]
  }

  throw new Error('无法识别的格式：支持 mcpServers JSON、mcp add 命令、启动命令或 URL (unrecognized format)')
}

/**
 * 由显式参数得到条目：保留未提及的既有字段，切换传输方式时清除另一侧字段。
 * @param input - 工具参数。
 * @param existing - 既有配置（新增时为空对象）。
 * @returns 待写入的完整条目。
 */
function entryFromInput(input: SaveInput, existing: JsonObject): JsonObject {
  const declared = strOf(existing.transport)
  const transport = input.transport ?? (declared === '' ? 'stdio' : declared)
  if (transport !== 'stdio' && transport !== 'streamable-http') {
    throw new Error('transport 只能是 stdio 或 streamable-http (transport must be stdio or streamable-http)')
  }
  const entry: JsonObject = { ...existing, transport }
  if (input.command !== undefined) entry.command = input.command
  if (input.args !== undefined) entry.args = [...input.args]
  if (input.url !== undefined) entry.url = input.url
  if (input.cwd !== undefined) entry.cwd = input.cwd
  const env = stringMap(input.env, 'env')
  if (env !== undefined) entry.env = env
  const headers = stringMap(input.headers, 'headers')
  if (headers !== undefined) entry.headers = headers
  if (input.enabled !== undefined) entry.enabled = input.enabled
  if (input.toolLoading !== undefined) entry.toolLoading = input.toolLoading
  if (input.startupTimeoutMs !== undefined) entry.startupTimeoutMs = input.startupTimeoutMs
  if (input.toolCallTimeoutMs !== undefined) entry.toolCallTimeoutMs = input.toolCallTimeoutMs
  if (input.closeTimeoutMs !== undefined) entry.closeTimeoutMs = input.closeTimeoutMs
  if (transport === 'stdio') {
    delete entry.url
    delete entry.headers
    delete entry.oauth
  } else {
    delete entry.command
    delete entry.args
    delete entry.env
    delete entry.cwd
  }
  if (transport === 'stdio' && strOf(entry.command) === '') {
    throw new Error('stdio 服务器必须提供 command (a stdio server requires command)')
  }
  if (transport === 'streamable-http' && strOf(entry.url) === '') {
    throw new Error('streamable-http 服务器必须提供 url (a streamable-http server requires url)')
  }
  entry.enabled ??= true
  entry.startupTimeoutMs ??= 30_000
  entry.toolLoading ??= 'eager'
  return entry
}

/** 统一的纯文本输出声明。 */
const textOutput = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

/**
 * 注册全部 MCP 管理工具。工具在执行时解析宿主服务，因此服务晚于插件挂载也能工作。
 * @param ctx - 已注入 tools 的宿主上下文。
 */
export function registerMcpTools(ctx: Context): void {
  const deps = (): McpToolDeps => depsOf(ctx)

  ctx.tools.register(defineTool({
    name: 'mcp_server_list',
    description: '列出已配置与运行中的 MCP 服务器（名称、传输方式、目标、启用、状态）。List configured and running MCP servers with name, transport, target, enabled flag, and runtime status.',
    parameters: {},
    output: textOutput,
    // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；同步错误由异步包装转成拒绝
    async execute() {
      const state = readNamespace(requireSettings(deps()))
      const statuses = new Map<string, string>()
      for (const view of deps().manager?.list() ?? []) statuses.set(view.name, statusText(view.status))
      const names = [...new Set([...Object.keys(state.servers), ...statuses.keys()])].sort()
      const rows = names.map((name) => {
        const entry = state.servers[name] ?? {}
        const transport = strOf(entry.transport) || 'stdio'
        const target = transport === 'stdio'
          ? [strOf(entry.command), ...(Array.isArray(entry.args) ? entry.args.map(strOf) : [])].filter(Boolean).join(' ')
          : strOf(entry.url)
        const configured = state.servers[name] !== undefined
        const status = statuses.get(name) ?? (configured ? 'not-reported' : 'runtime-only')
        return `- ${name} [${transport}, ${entry.enabled === false ? 'disabled' : 'enabled'}${configured ? '' : ', unconfigured'}] ${target || '(no target)'} | ${status}`
      })
      return bounded(`MCP 服务器 ${String(names.length)} 个 / MCP servers (${String(names.length)}), settings namespace: ${state.ns}\n${rows.join('\n') || '(none)'}`)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'mcp_server_get',
    description: '按名称返回一个 MCP 服务器的配置详情（stdio: command/args/env/cwd；http: url/headers；enabled、超时、toolLoading）。Get one MCP server\'s configuration details by name; env and header values are masked except pure credential templates.',
    parameters: {
      name: { type: 'string', required: true, description: '服务器名称 (server name)' },
    },
    output: textOutput,
    // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；同步错误由异步包装转成拒绝
    async execute(args) {
      const name = serverName(args.name)
      const state = readNamespace(requireSettings(deps()))
      const entry = state.servers[name]
      if (entry === undefined) throw new Error(`未找到 MCP 服务器 "${name}" (no such MCP server)`)
      const status = (deps().manager?.list() ?? []).find(view => view.name === name)
      return bounded(entryLines(name, entry, status === undefined ? undefined : statusText(status.status)).join('\n'))
    },
  }))

  ctx.tools.register(defineTool({
    name: 'mcp_server_save',
    description: '新增或更新一个 MCP 服务器；只写显式给出的字段，未给出的字段保持原值。Create or update one MCP server; only explicit fields are written, omitted fields keep their current value. env/headers 值按原样保存，可用 ${credential:NAME} 模板而不写明文。',
    parameters: {
      name: { type: 'string', required: true, description: '服务器名称，匹配 [A-Za-z0-9_-]{1,32} (server name)' },
      transport: { type: 'string', enum: ['stdio', 'streamable-http'], description: '传输方式；更新时省略则沿用原值 (transport)' },
      command: { type: 'string', description: 'stdio 启动命令 (stdio command)' },
      args: { type: 'array', items: { type: 'string' }, description: 'stdio 参数数组 (stdio args)' },
      url: { type: 'string', description: 'streamable-http 端点 URL (http url)' },
      cwd: { type: 'string', description: 'stdio 工作目录 (stdio cwd)' },
      env: { type: 'object', additionalProperties: true, description: 'stdio 环境变量；值可为 ${credential:NAME} 模板 (stdio env)' },
      headers: { type: 'object', additionalProperties: true, description: 'http 请求头；值可为 ${credential:NAME} 模板 (http headers)' },
      enabled: { type: 'boolean', description: '保存后是否启用 (enable after save)' },
      toolLoading: { type: 'string', enum: ['eager', 'on-demand'], description: '工具加载策略 (tool loading)' },
      startupTimeoutMs: { type: 'number', description: '启动超时毫秒 (startup timeout)' },
      toolCallTimeoutMs: { type: 'number', description: '单次工具调用超时毫秒 (tool call timeout)' },
      closeTimeoutMs: { type: 'number', description: '关闭/清理超时毫秒 (close timeout)' },
    },
    output: textOutput,
    async execute(args) {
      const input = args as SaveInput
      const name = serverName(input.name)
      return mutateMcp(requireSettings(deps()), (state) => {
        const existing = state.servers[name] ?? {}
        const entry = entryFromInput(input, existing)
        const created = state.servers[name] === undefined
        return {
          ops: [{ op: 'set', path: ['servers', name], value: entry }],
          done: `${created ? '已新增' : '已更新'} MCP 服务器 "${name}"（${strOf(entry.transport)}，${entry.enabled === false ? 'disabled' : 'enabled'}）\n${created ? 'Created' : 'Updated'} MCP server "${name}".`,
        }
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'mcp_server_remove',
    description: '删除一个 MCP 服务器；必须显式确认。Remove one MCP server; requires confirmed=true.',
    parameters: {
      name: { type: 'string', required: true, description: '服务器名称 (server name)' },
      confirmed: { type: 'boolean', required: true, description: '确认删除，必须为 true (must be true to delete)' },
    },
    output: textOutput,
    async execute(args) {
      const name = serverName(args.name)
      if (!args.confirmed) {
        throw new Error('删除 MCP 服务器需要 confirmed=true (deleting an MCP server requires confirmed=true)')
      }
      return mutateMcp(requireSettings(deps()), (state) => {
        if (state.servers[name] === undefined) throw new Error(`未找到 MCP 服务器 "${name}" (no such MCP server)`)
        return {
          ops: [{ op: 'unset', path: ['servers', name] }],
          done: `已删除 MCP 服务器 "${name}"\nRemoved MCP server "${name}".`,
        }
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'mcp_server_enable',
    description: '启用一个 MCP 服务器（enabled=true），由 MCP 管理器立即挂载。Enable one MCP server by setting enabled=true; the MCP manager mounts it immediately.',
    parameters: {
      name: { type: 'string', required: true, description: '服务器名称 (server name)' },
    },
    output: textOutput,
    async execute(args) {
      const name = serverName(args.name)
      return mutateMcp(requireSettings(deps()), (state) => {
        if (state.servers[name] === undefined) throw new Error(`未找到 MCP 服务器 "${name}" (no such MCP server)`)
        return {
          ops: [{ op: 'set', path: ['servers', name, 'enabled'], value: true }],
          done: `已启用 MCP 服务器 "${name}"\nEnabled MCP server "${name}".`,
        }
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'mcp_server_disable',
    description: '停用一个 MCP 服务器（enabled=false），保留配置但不再连接。Disable one MCP server by setting enabled=false; its configuration is kept but it stops connecting.',
    parameters: {
      name: { type: 'string', required: true, description: '服务器名称 (server name)' },
    },
    output: textOutput,
    async execute(args) {
      const name = serverName(args.name)
      return mutateMcp(requireSettings(deps()), (state) => {
        if (state.servers[name] === undefined) throw new Error(`未找到 MCP 服务器 "${name}" (no such MCP server)`)
        return {
          ops: [{ op: 'set', path: ['servers', name, 'enabled'], value: false }],
          done: `已停用 MCP 服务器 "${name}"\nDisabled MCP server "${name}".`,
        }
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'mcp_server_probe',
    description: '连接测试一个 MCP 服务器：解析模板、连接、列出工具后关闭，不影响运行中的实例。Probe one MCP server: resolve templates, connect, list tools, then close without touching the live instance.',
    parameters: {
      name: { type: 'string', required: true, description: '服务器名称 (server name)' },
      timeoutMs: { type: 'number', description: '整次测试预算毫秒，默认 30000 (probe budget, default 30000)' },
    },
    output: textOutput,
    async execute(args, exec) {
      const name = serverName(args.name)
      const manager = requireManager(deps())
      const timeoutMs = Math.max(1_000, Math.min(args.timeoutMs ?? 30_000, 120_000))
      const result = await manager.probe(name, { timeoutMs, signal: exec.signal })
      return bounded(`probe ${name}: ${JSON.stringify(result, null, 2)}`)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'mcp_server_restart',
    description: '重启一个 MCP 服务器：销毁现有实例并用当前配置重新挂载，同时重置重连预算。Restart one MCP server: dispose the live instance, mount it again from the current configuration, and reset its reconnect budget.',
    parameters: {
      name: { type: 'string', required: true, description: '服务器名称 (server name)' },
    },
    output: textOutput,
    async execute(args) {
      const name = serverName(args.name)
      await requireManager(deps()).restart(name)
      return `已请求重启 MCP 服务器 "${name}"\nRestart requested for MCP server "${name}".`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'mcp_server_import',
    description: '从粘贴的配置文本一次导入多个 MCP 服务器：支持 mcpServers JSON 块（Claude/Cursor）、mcp add 命令（claude/codex/dsh）、npx/node 启动命令或端点 URL。Import MCP servers from pasted configuration text: mcpServers JSON blocks, mcp add commands, launch commands, or endpoint URLs. 同名条目默认跳过，overwrite=true 时覆盖。',
    parameters: {
      text: { type: 'string', required: true, description: '粘贴的配置文本 (pasted configuration text)' },
      name: { type: 'string', description: '文本未携带名称时（URL 或裸命令）使用的服务器名 (fallback server name)' },
      overwrite: { type: 'boolean', description: '已存在同名服务器时是否覆盖，默认 false (overwrite existing, default false)' },
      enabled: { type: 'boolean', description: '导入后是否启用，默认跟随条目/true (enable after import)' },
    },
    output: textOutput,
    async execute(args) {
      const parsed = parseServerImport(strOf(args.text), strOf(args.name))
      const overwrite = args.overwrite === true
      const enabledOverride = typeof args.enabled === 'boolean' ? args.enabled : undefined
      return mutateMcp(requireSettings(deps()), (state) => {
        const ops: PathOp[] = []
        const lines: string[] = []
        for (const item of parsed) {
          const name = serverName(item.name)
          const exists = state.servers[name] !== undefined
          if (exists && !overwrite) {
            lines.push(`- ${name}：已存在，跳过（overwrite=true 可覆盖）`)
            continue
          }
          const input = { ...item.input, name, ...(enabledOverride === undefined ? {} : { enabled: enabledOverride }) }
          const entry = entryFromInput(input, exists ? state.servers[name] ?? {} : {})
          ops.push({ op: 'set', path: ['servers', name], value: entry })
          lines.push(`- ${name}：${exists ? '已覆盖' : '已新增'}（${strOf(entry.transport)}，${entry.enabled === false ? 'disabled' : 'enabled'}）`)
          for (const warning of item.warnings) lines.push(`  ! ${warning}`)
        }
        return {
          ops,
          done: bounded(`导入 ${String(ops.length)} 个 MCP 服务器 / imported ${String(ops.length)} MCP servers\n${lines.join('\n') || '(nothing changed)'}`),
        }
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'mcp_server_authorize',
    description: '为一个已配置 OAuth 的 MCP 服务器开始 OAuth 授权，返回授权进度与授权页 URL（等待浏览器回调时给出）。Start OAuth authorization for a configured MCP server and return the attempt progress with the authorization URL while it waits for the browser callback. 退出授权用 mcp_server_sign_out。',
    parameters: {
      name: { type: 'string', required: true, description: '服务器名称 (server name)' },
    },
    output: textOutput,
    async execute(args) {
      const name = serverName(args.name)
      const attempt = await requireManager(deps()).startAuthorization(name)
      const lines = [`${name}: ${attempt.phase}`]
      if (attempt.authorizationUrl !== undefined) lines.push(`在浏览器打开 / open in browser: ${attempt.authorizationUrl}`)
      if (attempt.lastError !== undefined) lines.push(`错误 / error: ${attempt.lastError}`)
      lines.push(`attemptId: ${attempt.id}`)
      return bounded(lines.join('\n'))
    },
  }))

  ctx.tools.register(defineTool({
    name: 'mcp_server_sign_out',
    description: '退出一个 MCP 服务器的 OAuth 授权并删除本地授权凭据；必须显式确认。Sign out of an MCP server\'s OAuth authorization and delete the local grant; requires confirmed=true.',
    parameters: {
      name: { type: 'string', required: true, description: '服务器名称 (server name)' },
      confirmed: { type: 'boolean', required: true, description: '确认退出，必须为 true (must be true)' },
    },
    output: textOutput,
    async execute(args) {
      const name = serverName(args.name)
      if (!args.confirmed) throw new Error('退出授权需要 confirmed=true (signing out requires confirmed=true)')
      await requireManager(deps()).signOut(name)
      return `已退出 MCP 服务器 "${name}" 的授权\nSigned out of MCP server "${name}".`
    },
  }))
}
