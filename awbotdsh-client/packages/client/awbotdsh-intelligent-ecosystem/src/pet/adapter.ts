/**
 * 灵宠适配层（并入自小世界 `src/pet-adapter.ts`）：只经宿主服务说话，不直连模型网关。
 *
 * 每个宿主能力都是可选的：缺席就是少一条肢体，不是权限。R2/R3 动作的审批必须由宿主 UI
 * 完成，没有可寻址的 Agent 时 {@link PetAdapter.askApproval} 如实报 `PET_APPROVAL_UNAVAILABLE`。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/pet/adapter
 */
import type { Context } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'

/** 宿主工具声明在本适配层读取的字段。 */
interface PetToolSchema {
  name: string
  description: string
  parameters: Record<string, unknown>
}

/** 宿主工具回执里的内容块。 */
interface PetToolContentBlock {
  type: string
  text?: string
}

/** 宿主工具单条执行结果。 */
interface PetToolOutcome {
  isError?: boolean
  content?: PetToolContentBlock[]
}

/** 宿主批量执行回执里的一行。 */
interface PetToolExecutionRow {
  result?: PetToolOutcome
}

/** 宿主 tools.execute() 的返回值。 */
interface PetToolExecution {
  results?: PetToolExecutionRow[]
}

/** 宿主工具服务在本适配层读取的声明与执行面。 */
interface PetToolsSeam {
  getAll?(): PetToolSchema[]
  execute?(input: Record<string, unknown>): Promise<PetToolExecution>
}

/** Sky 轮询返回的任务状态。 */
interface PetSkyPollResult {
  state: string
  progress?: number | undefined
  data?: unknown
  error?: string | undefined
}

/** MCP JSON-RPC 响应体里本客户端读取的字段。 */
interface McpReply {
  error?: { message?: string } | string
  result?: { content?: PetToolContentBlock[]; [key: string]: unknown }
}

/** Host services the pet lane may reach. Each is optional: a missing service is a missing limb, not a permission. */
export interface PetHostSeams {
  llm?: {
    stream(options: {
      provider: string
      model: string
      system?: string
      messages: unknown[]
      tools?: unknown[]
      signal?: AbortSignal
      maxTokens?: number
    }): AsyncIterable<PetStreamChunk>
    listConfigurableProviders?(): { provider: string; displayName: string }[]
    listModels?(provider: string): Promise<{ provider: string; id: string; name?: string; inputModalities?: readonly string[] }[]>
  } | undefined
  cuaAccess?: { systemStatus?(): unknown } | undefined
  userQuestions?: { ask?(request: Record<string, unknown>): Promise<unknown> } | undefined
  tokenMeter?: { measure?(session: unknown): unknown } | undefined
  tools?: PetToolsSeam | undefined
  skills?: Record<string, unknown> | undefined
  schedule?: Record<string, unknown> | undefined
  workspaceFiles?: Record<string, unknown> | undefined
  agents?: Record<string, unknown> | undefined
}

type PetStreamChunk =
  | { type: 'text-delta'; text: string }
  | { type: 'block-end'; block: { type: string; id?: string; name?: string; arguments?: string } }
  | { type: 'usage'; usage?: { inputTokens?: number; outputTokens?: number } }
  | { type: 'finish'; reason?: { kind?: string; failure?: { code?: string; message?: string } } }

export type PetTranscriptEntry =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text?: string; toolCalls?: { id: string; name: string; arguments?: string }[] }
  | { role: 'tool'; toolCallId: string; text: string; isError?: boolean }

export type PetChatEvent =
  | { type: 'delta'; text: string }
  | { type: 'usage'; usage: { input: number; output: number } }
  | { type: 'tool_call'; id: string; name: string; arguments: unknown }
  | { type: 'error'; code: string; message: string }

export interface PetChatRequest {
  persona: { id: string; name: string; language?: string | null }
  userText: string
  context: string
  signal: AbortSignal
  language?: string
  tools?: PetToolSchema[]
  history?: PetTranscriptEntry[]
}

export interface PetSkyClient {
  call(op: string, args: Record<string, unknown>): Promise<{ ok: boolean; data?: unknown; error?: string }>
  poll(op: string, remoteId: string | null, params: Record<string, unknown>): Promise<PetSkyPollResult | null>
}

export interface PetAdapterOptions {
  /** Explicit provider/model override; otherwise the first configured provider and its first model are used. */
  resolveModel?(): Promise<{ provider: string; model: string } | null> | { provider: string; model: string } | null
  /** Platform base URL and credential readers for the Sky lane. Omit to keep the lane unbound. */
  sky?: { baseUrl: string; token?: () => Promise<string | null>; mcpKey?: () => Promise<string | null> }
}

const SKY_TOOL_BY_OP: Record<string, string> = {
  search_users: 'sns_search_users',
  discover_suppliers_for_demand: 'discover_suppliers_for_demand',
  start_match: 'start_match',
  get_match_status: 'get_match_status',
}

/**
 * MCP JSON-RPC client for the Sky lane. A platform API key takes precedence;
 * otherwise the owner token is sent as a bearer credential.
 */
function createSkyClient(config: NonNullable<PetAdapterOptions['sky']>): PetSkyClient {
  async function mcp(tool: string, args: Record<string, unknown>): Promise<{ ok: boolean; data?: unknown; error?: string }> {
    const key = await config.mcpKey?.().catch(() => null)
    const token = key ? null : await config.token?.().catch(() => null)
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (key) headers.authorization = `Bearer ${key}`
    else if (token) headers.authorization = `Bearer ${token}`
    try {
      const response = await fetch(`${config.baseUrl.replace(/\/$/, '')}/mcp`, {
        method: 'POST', headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name: tool, arguments: args } }),
        signal: AbortSignal.timeout(20_000),
      })
      if (!response.ok) return { ok: false, error: response.status === 401 || response.status === 403 ? '平台拒绝了当前凭据：需要配置 sk- Key 或允许设备令牌（P-01）' : `HTTP ${response.status}` }
      const body = await response.json() as McpReply
      if (body.error) return { ok: false, error: typeof body.error === 'string' ? body.error : body.error.message || '平台返回错误' }
      const content = body.result?.content
      if (Array.isArray(content)) {
        const text = content.filter(block => block.type === 'text').map(block => block.text || '').join('\n').trim()
        if (text) { try { return { ok: true, data: JSON.parse(text) } } catch { return { ok: true, data: text } } }
      }
      return { ok: true, data: body.result }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '平台调用失败' }
    }
  }
  return {
    call(op, args) { return mcp(SKY_TOOL_BY_OP[op] || op, args) },
    async poll(op, remoteId, params) {
      const reply = await mcp(SKY_TOOL_BY_OP[op] || op, { ...params, matchRunId: remoteId })
      if (!reply.ok) return null
      const data = reply.data as { status?: string; state?: string; progress?: number } | null
      const status = (data?.status || data?.state || '').toUpperCase()
      return {
        state: ['DONE', 'SUCCEEDED', 'COMPLETED'].includes(status) ? 'DONE' : ['FAILED', 'ERROR'].includes(status) ? 'FAILED' : 'RUNNING',
        ...(typeof data?.progress === 'number' ? { progress: data.progress } : {}),
        data,
      }
    },
  }
}

export interface PetAdapter {
  chat(request: PetChatRequest): AsyncIterable<PetChatEvent>
  listTools(): PetToolSchema[]
  runHostTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ ok: boolean; text: string }>
  askApproval(): Promise<never>
  computerUse: boolean
  sky: boolean
  skyClient?: PetSkyClient | undefined
  seams: Record<'llm' | 'cuaAccess' | 'userQuestions' | 'tokenMeter' | 'tools' | 'skills' | 'schedule' | 'workspaceFiles' | 'agents', boolean>
}

/**
 * 读取宿主上可能缺席的服务：读取失败与服务不存在都按没有这条能力处理。
 * @param ctx - 宿主上下文。
 * @param name - PetHostSeams 中的服务键。
 * @returns 宿主服务对象，缺席时为 undefined。
 */
function seam<K extends keyof PetHostSeams>(ctx: Context, name: K): PetHostSeams[K] | undefined {
  try { return ctx.get(name, false) as PetHostSeams[K] } catch { return undefined }
}

export function detectPetHost(ctx: Context): PetHostSeams {
  return {
    llm: seam(ctx, 'llm'),
    cuaAccess: seam(ctx, 'cuaAccess'),
    userQuestions: seam(ctx, 'userQuestions'),
    tokenMeter: seam(ctx, 'tokenMeter'),
    tools: seam(ctx, 'tools'),
    skills: seam(ctx, 'skills'),
    schedule: seam(ctx, 'schedule'),
    workspaceFiles: seam(ctx, 'workspaceFiles'),
    agents: seam(ctx, 'agents'),
  }
}

async function defaultModel(llm: NonNullable<PetHostSeams['llm']>): Promise<{ provider: string; model: string } | null> {
  let providers: { provider: string }[] = []
  try { providers = llm.listConfigurableProviders?.() ?? [] } catch { return null }
  for (const entry of providers) {
    try {
      const models = await llm.listModels?.(entry.provider)
      // 灵宠对话是纯文本任务：跳过图片、视频、语音等媒体模型。
      const first = models?.find((item) => {
        const modalities = item.inputModalities ?? []
        const value = item.id.toLowerCase()
        if (modalities.length > 0 && !modalities.includes('text')) return false
        return !/image|video|veo|sora|kling|seedream|flux|dall|whisper|tts|speech|audio|music|suno|embed|upscale/i.test(value)
      })
      if (first) return { provider: first.provider || entry.provider, model: first.id }
    } catch {
      // A provider that cannot list models is not usable for a one-shot call; try the next one.
    }
  }
  return null
}

/**
 * Build the pet lane over host services. Approval requests must bubble through
 * the host UI; without a live agent to address, this adapter reports the action
 * as unavailable rather than approving silently.
 */
export function createPetAdapter(ctx: Context, options: PetAdapterOptions = {}): PetAdapter {
  const seams = detectPetHost(ctx)
  const flags = {
    llm: typeof seams.llm?.stream === 'function',
    cuaAccess: typeof seams.cuaAccess?.systemStatus === 'function',
    userQuestions: typeof seams.userQuestions?.ask === 'function',
    tokenMeter: typeof seams.tokenMeter?.measure === 'function',
    tools: !!seams.tools,
    skills: !!seams.skills,
    schedule: !!seams.schedule,
    workspaceFiles: !!seams.workspaceFiles,
    agents: !!seams.agents,
  }

  async function resolveModel(): Promise<{ provider: string; model: string } | null> {
    if (options.resolveModel) return await options.resolveModel()
    const overrideProvider = process.env.AWBOT_PET_MODEL_PROVIDER?.trim()
    const overrideModel = process.env.AWBOT_PET_MODEL?.trim()
    if (overrideProvider && overrideModel) return { provider: overrideProvider, model: overrideModel }
    return seams.llm ? defaultModel(seams.llm) : null
  }

  let skyClient: PetSkyClient | undefined
  if (options.sky) skyClient = createSkyClient(options.sky)

  return {
    computerUse: flags.cuaAccess,
    sky: !!skyClient,
    ...(skyClient ? { skyClient } : {}),
    seams: flags,
    listTools() {
      const tools = seams.tools
      if (typeof tools?.getAll !== 'function') return []
      try {
        return tools.getAll().map(schema => ({ name: schema.name, description: schema.description, parameters: schema.parameters }))
      } catch { return [] }
    },
    async runHostTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ ok: boolean; text: string }> {
      const tools = seams.tools
      if (typeof tools?.execute !== 'function') return { ok: false, text: '宿主工具执行器未接入' }
      try {
        // runtime/pet-agent.js 是未类型化调用方，args 可能缺失，保留空对象兜底
        const received: unknown = args
        const batch = await tools.execute({
          calls: [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(received || {}) }],
          signal: signal ?? new AbortController().signal,
        })
        const result = batch.results?.[0]?.result
        if (!result) return { ok: false, text: '宿主没有返回结果' }
        const text = (result.content ?? []).map(block => block.type === 'text' ? block.text ?? '' : '').join('\n').trim()
        return { ok: !result.isError, text: text || (result.isError ? '工具执行失败' : '完成') }
      } catch (error) {
        return { ok: false, text: error instanceof Error ? error.message : '工具执行失败' }
      }
    },
    askApproval(): Promise<never> {
      const error = new Error('宿主审批通道不可用，请在灵宠页面手动确认')
      Object.assign(error, { code: 'PET_APPROVAL_UNAVAILABLE' })
      return Promise.reject(error)
    },
    async *chat(request: PetChatRequest): AsyncIterable<PetChatEvent> {
      const llm = seams.llm
      if (!llm?.stream) {
        yield { type: 'error', code: 'PET_NO_GATEWAY', message: '宿主模型网关未接入' }
        return
      }
      const target = await resolveModel()
      if (!target) {
        yield { type: 'error', code: 'PET_NO_GATEWAY', message: '没有可用的模型提供方，请先在客户端配置模型' }
        return
      }
      let input = 0
      let output = 0
      let failure: { code: string; message: string } | null = null
      const entries: PetTranscriptEntry[] = request.history?.length ? request.history : [{ role: 'user', text: request.userText }]
      const messages = entries.map((entry) => {
        if (entry.role === 'user') return { id: randomUUID(), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: entry.text }] }
        if (entry.role === 'assistant') {
          return {
            id: randomUUID(), role: 'assistant', source: { kind: 'model', provider: target.provider, model: target.model },
            content: [
              ...(entry.text ? [{ type: 'text', text: entry.text }] : []),
              ...(entry.toolCalls || []).map(call => ({ type: 'tool-call', id: call.id, name: call.name, arguments: call.arguments || '{}' })),
            ],
          }
        }
        return { id: randomUUID(), role: 'tool', toolCallId: entry.toolCallId, isError: !!entry.isError, source: { kind: 'tool', callId: entry.toolCallId }, content: [{ type: 'text', text: entry.text }] }
      })
      try {
        const stream = llm.stream({
          provider: target.provider,
          model: target.model,
          system: request.context,
          messages,
          ...(request.tools?.length ? { tools: request.tools } : {}),
          signal: request.signal,
        })
        for await (const chunk of stream) {
          if (request.signal.aborted) return
          if (chunk.type === 'text-delta') {
            if (chunk.text) yield { type: 'delta', text: chunk.text }
          } else if (chunk.type === 'block-end') {
            if (chunk.block.type === 'tool-call' && chunk.block.name) {
              yield { type: 'tool_call', id: chunk.block.id || randomUUID(), name: chunk.block.name, arguments: chunk.block.arguments || '{}' }
            }
          } else if (chunk.type === 'usage') {
            input += Math.max(0, Math.floor(chunk.usage?.inputTokens ?? 0))
            output += Math.max(0, Math.floor(chunk.usage?.outputTokens ?? 0))
          } else {
            // PetStreamChunk 是闭集，前面分支已排除其余类型，这里只剩 'finish'
            const kind = chunk.reason?.kind
            if (kind && kind !== 'stop' && kind !== 'length' && kind !== 'tool-calls' && kind !== 'stop-sequence' && kind !== 'max-tokens') {
              failure = { code: kind === 'aborted' ? 'PET_CANCELLED' : 'PET_MODEL_FAILED', message: chunk.reason?.failure?.message || '模型返回失败' }
            }
          }
        }
      } catch (error) {
        failure = { code: request.signal.aborted ? 'PET_CANCELLED' : 'PET_MODEL_FAILED', message: error instanceof Error ? error.message : '模型调用失败' }
      }
      if (input || output) yield { type: 'usage', usage: { input, output } }
      if (failure) yield { type: 'error', code: failure.code, message: failure.message }
    },
  }
}
