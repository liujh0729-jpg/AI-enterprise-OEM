/**
 * MCP 服务（JSON-RPC 子集）：把本插件的 Agent 工具以 MCP 形式暴露。
 *
 * - `initialize`：服务器信息与协议版本；
 * - `tools/list`：工具清单（名字、描述、JSON Schema 参数）；
 * - `tools/call`：按名字调用同一份工具实现，参数原样转发；
 * - `ping`：存活探测；`notifications/*`：通知，无响应。
 *
 * 工具实现只有一份：复用 `tools.ts` 的 `dramaTools`，与 Agent 在宿主里拿到的完全一致。
 */



/** MCP 服务器名：工具命名空间 `mcp__awbotdsh-media__*`。 */
export const MCP_SERVER_NAME = 'awbotdsh-media'
export const MCP_PROTOCOL_VERSION = '2025-06-18'

/** 一条已解析的 JSON-RPC 请求（也可能是通知）。 */
export interface McpRequest {
  readonly jsonrpc?: string
  readonly id?: string | number
  readonly method?: string
  readonly params?: Record<string, unknown>
}

/** MCP 需要的最小工具形状（与 dsh-tools 的 ToolDefinition 结构兼容）。 */
export interface McpTool {
  readonly name: string
  readonly description?: string
  readonly parameters?: Record<string, unknown>
  execute(args: Record<string, unknown>, exec: never): Promise<unknown>
}

/** 工具参数里的 JSON Schema；`parameters: {}` 视为无参数。 */
function inputSchema(definition: McpTool): Record<string, unknown> {
  const parameters = definition.parameters ?? {}
  const properties: Record<string, unknown> = {}
  const required: string[] = []
  for (const [key, spec] of Object.entries(parameters)) {
    if (spec === null || typeof spec !== 'object') continue
    const raw = spec as Record<string, unknown>
    const { required: isRequired, ...rest } = raw
    properties[key] = rest
    if (isRequired === true) required.push(key)
  }
  return { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false }
}

/** 工具结果统一成 MCP 的 text content。 */
function asContent(value: unknown): Array<{ type: 'text'; text: string }> {
  if (typeof value === 'string') return [{ type: 'text', text: value }]
  return [{ type: 'text', text: JSON.stringify(value ?? null) }]
}

/**
 * 处理一条 JSON-RPC 消息。
 * @param message - 已解析的请求。
 * @param tools - 本次的工具表（每次请求读取，避免缓存过期）。
 * @returns 响应对象；通知返回 null。
 */
export async function handleMcpMessage(
  message: McpRequest,
  tools: readonly McpTool[],
  signal: AbortSignal = AbortSignal.timeout(30 * 60_000),
): Promise<Record<string, unknown> | null> {
  const id = message.id
  const method = typeof message.method === 'string' ? message.method : ''
  const reply = (result: unknown): Record<string, unknown> => ({ jsonrpc: '2.0', id, result })
  const fail = (code: number, text: string): Record<string, unknown> => ({ jsonrpc: '2.0', id, error: { code, message: text } })
  if (id === undefined) {
    // 通知（initialized、cancelled 等）不需要响应。
    return null
  }
  if (method === 'initialize') {
    return reply({
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: MCP_SERVER_NAME, version: '1.0.0' },
    })
  }
  if (method === 'ping') return reply({})
  if (method === 'tools/list') {
    return reply({
      tools: tools.map(definition => ({
        name: definition.name,
        description: definition.description ?? '',
        inputSchema: inputSchema(definition),
      })),
    })
  }
  if (method === 'tools/call') {
    const name = typeof message.params?.name === 'string' ? message.params.name : ''
    const definition = tools.find(tool => tool.name === name)
    if (!definition) return fail(-32602, `未知工具：${name}`)
    const rawArgs = message.params?.arguments
    const args = rawArgs !== null && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
      ? rawArgs as Record<string, unknown>
      : {}
    try {
      // 最小执行上下文：无 agent 身份（HTTP 调用方不是模型），但仍满足 ToolRunContext 的必填字段。
      // signal 跟随调用方断开（或 30 分钟上限）取消执行。
      const exec = {
        callId: `mcp-${String(Date.now())}`,
        name,
        arguments: args,
        signal,
        token: { kind: 'exclusive' },
        environment: undefined,
      } as unknown as Parameters<typeof definition.execute>[1]
      const output = await definition.execute(args, exec)
      return reply({ content: asContent(output), isError: false })
    } catch (error) {
      return reply({ content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true })
    }
  }
  return fail(-32601, `不支持的方法：${method}`)
}
