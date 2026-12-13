import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { Runtime } from './runtime.js'
import { detectHostCapabilities } from './media.js'
export { Runtime }
export const name = 'aiworkin-small-world'
const VIEW = JSON.parse(await readFile(new URL('../view.json', import.meta.url), 'utf8'))

function hostService(ctx, name) { try { return ctx.get?.(name, false) || null } catch { return null } }

function createPetAdapter(ctx) {
  const llm = hostService(ctx, 'llm')
  const cuaAccess = hostService(ctx, 'cuaAccess')
  const tools = hostService(ctx, 'tools')
  const resolve = async () => {
    const provider = process.env.AWBOT_PET_MODEL_PROVIDER?.trim()
    const model = process.env.AWBOT_PET_MODEL?.trim()
    if (provider && model) return { provider, model }
    let providers = []
    try { providers = llm?.listConfigurableProviders?.() || [] } catch { providers = [] }
    for (const entry of providers) {
      try {
        const models = await llm?.listModels?.(entry.provider)
        if (models?.[0]) return { provider: models[0].provider || entry.provider, model: models[0].id }
      } catch {}
    }
    return null
  }
  return {
    computerUse: typeof cuaAccess?.systemStatus === 'function',
    sky: false,
    listTools() {
      try { return (tools?.schemas?.() || []).map((schema) => ({ name: schema.name, description: schema.description, parameters: schema.parameters })) } catch { return [] }
    },
    async runHostTool(name, args, signal) {
      if (typeof tools?.execute !== 'function') return { ok: false, text: '宿主工具执行器未接入' }
      try {
        const batch = await tools.execute({ calls: [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(args || {}) }], signal: signal || new AbortController().signal })
        const result = batch?.results?.[0]?.result
        if (!result) return { ok: false, text: '宿主没有返回结果' }
        const text = (result.content || []).map((block) => block.type === 'text' ? block.text || '' : '').join('\n').trim()
        return { ok: !result.isError, text: text || (result.isError ? '工具执行失败' : '完成') }
      } catch (error) { return { ok: false, text: error.message } }
    },
    async askApproval() { const error = new Error('宿主审批通道不可用，请在灵宠页面手动确认'); error.code = 'PET_APPROVAL_UNAVAILABLE'; throw error },
    async *chat(request) {
      if (typeof llm?.stream !== 'function') { yield { type: 'error', code: 'PET_NO_GATEWAY', message: '宿主模型网关未接入' }; return }
      const target = await resolve()
      if (!target) { yield { type: 'error', code: 'PET_NO_GATEWAY', message: '没有可用的模型提供方' }; return }
      let input = 0; let output = 0; let failure = null
      const entries = request.history?.length ? request.history : [{ role: 'user', text: request.userText }]
      const messages = entries.map((entry) => {
        if (entry.role === 'user') return { id: randomUUID(), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: entry.text }] }
        if (entry.role === 'assistant') {
          return {
            id: randomUUID(), role: 'assistant', source: { kind: 'model', provider: target.provider, model: target.model },
            content: [
              ...(entry.text ? [{ type: 'text', text: entry.text }] : []),
              ...(entry.toolCalls || []).map((call) => ({ type: 'tool-call', id: call.id, name: call.name, arguments: call.arguments || '{}' })),
            ],
          }
        }
        return { id: randomUUID(), role: 'tool', toolCallId: entry.toolCallId, isError: !!entry.isError, source: { kind: 'tool', callId: entry.toolCallId }, content: [{ type: 'text', text: entry.text }] }
      })
      try {
        const options = { provider: target.provider, model: target.model, system: request.context, messages, signal: request.signal }
        if (request.tools?.length) options.tools = request.tools
        for await (const chunk of llm.stream(options)) {
          if (request.signal.aborted) return
          if (chunk.type === 'text-delta') { if (chunk.text) yield { type: 'delta', text: chunk.text } }
          else if (chunk.type === 'block-end') { if (chunk.block?.type === 'tool-call' && chunk.block.name) yield { type: 'tool_call', id: chunk.block.id || randomUUID(), name: chunk.block.name, arguments: chunk.block.arguments || '{}' } }
          else if (chunk.type === 'usage') { input += Math.max(0, Math.floor(chunk.usage?.inputTokens || 0)); output += Math.max(0, Math.floor(chunk.usage?.outputTokens || 0)) }
          else if (chunk.type === 'finish') {
            const kind = chunk.reason?.kind
            if (kind && !['stop', 'length', 'tool-calls', 'stop-sequence', 'max-tokens'].includes(kind)) failure = { code: kind === 'aborted' ? 'PET_CANCELLED' : 'PET_MODEL_FAILED', message: chunk.reason?.failure?.message || '模型返回失败' }
          }
        }
      } catch (error) { failure = { code: request.signal.aborted ? 'PET_CANCELLED' : 'PET_MODEL_FAILED', message: error.message } }
      if (input || output) yield { type: 'usage', usage: { input, output } }
      if (failure) yield { type: 'error', code: failure.code, message: failure.message }
    },
  }
}

const SKY_TOOL_BY_OP = { search_users: 'sns_search_users', discover_suppliers_for_demand: 'discover_suppliers_for_demand', start_match: 'start_match', get_match_status: 'get_match_status' }

function createSkyClient(config) {
  async function mcp(tool, args) {
    try {
      const key = await config.mcpKey?.()
      const token = key ? null : await config.token?.()
      const headers = { 'content-type': 'application/json' }
      if (key) headers.authorization = `Bearer ${key}`
      else if (token) headers.authorization = `Bearer ${token}`
      const response = await fetch(`${String(config.baseUrl).replace(/\/$/, '')}/mcp`, {
        method: 'POST', headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name: tool, arguments: args } }),
        signal: AbortSignal.timeout(20000),
      })
      if (!response.ok) return { ok: false, error: response.status === 401 || response.status === 403 ? '平台拒绝了当前凭据：需要配置 sk- Key 或允许设备令牌（P-01）' : `HTTP ${response.status}` }
      const body = await response.json().catch(() => null)
      if (body?.error) return { ok: false, error: typeof body.error === 'string' ? body.error : body.error.message || '平台返回错误' }
      const content = body?.result?.content
      if (Array.isArray(content)) {
        const text = content.filter((block) => block.type === 'text').map((block) => block.text || '').join('\n').trim()
        if (text) { try { return { ok: true, data: JSON.parse(text) } } catch { return { ok: true, data: text } } }
      }
      return { ok: true, data: body?.result }
    } catch (error) { return { ok: false, error: error.message } }
  }
  return {
    call(op, args) { return mcp(SKY_TOOL_BY_OP[op] || op, args) },
    async poll(op, remoteId, params) {
      const reply = await mcp(SKY_TOOL_BY_OP[op] || op, { ...params, matchRunId: remoteId })
      if (!reply.ok) return null
      const status = String(reply.data?.status || reply.data?.state || '').toUpperCase()
      return {
        state: ['DONE', 'SUCCEEDED', 'COMPLETED'].includes(status) ? 'DONE' : ['FAILED', 'ERROR'].includes(status) ? 'FAILED' : 'RUNNING',
        progress: typeof reply.data?.progress === 'number' ? reply.data.progress : undefined,
        data: reply.data,
      }
    },
  }
}

let mediaPeerConnection = null
async function loadMediaPeerConnection() {
  // werift is pure JavaScript; load it lazily so a host without the runtime still boots.
  if (mediaPeerConnection === null) mediaPeerConnection = (await import('werift')).RTCPeerConnection
  return mediaPeerConnection
}

export function apply(ctx) {
  ctx.inject(['dshGo'], (injected) => {
    const capabilities = detectHostCapabilities(injected)
    const credentials = injected.get?.('credentials')
    const media = injected.get?.('awbotMedia') || injected.get?.('media')
    const repair = injected.get?.('networkRepair')
    const adapter = {
      getCredential: credentials?.get?.bind(credentials),
      setCredential: credentials?.set?.bind(credentials),
      media,
      executeStructuredAction: repair?.executeStructuredAction?.bind(repair),
      inspectNetwork: repair?.inspectNetwork?.bind(repair),
      pet: createPetAdapter(injected),
    }
    adapter.pet.skyClient = createSkyClient({
      baseUrl: process.env.AIWORKIN_BASE_URL || 'https://api.aiworkin.com',
      token: async () => credentials?.get?.('aiworkin-owner-token') ?? null,
      mcpKey: async () => process.env.AIWORKIN_MCP_KEY?.trim() || null,
    })
    adapter.pet.sky = true
    if (media) {
      if (typeof media.startSession === 'function') adapter.startSession = media.startSession.bind(media)
      if (typeof media.pollViewerSignals === 'function') adapter.pollViewerSignals = media.pollViewerSignals.bind(media)
      if (typeof media.sendChatSignal === 'function') adapter.sendChatSignal = media.sendChatSignal.bind(media)
    }
    const runtime = new Runtime({ ctx: injected, adapter, capabilities })
    runtime.init().catch((error) => { console.error('[small-world] initialization failed:', error.message) })
    loadMediaPeerConnection().then((PeerConnection) => { runtime.whip.PeerConnection = PeerConnection }).catch((error) => { console.warn('[small-world] OBS media forwarding unavailable:', error.message) })
    injected.smallWorld = runtime
    if (typeof injected.dshGo.panel === 'function') injected.dshGo.panel('small-world', { view: VIEW })
    else console.warn('[small-world] dshGo.panel unavailable; panel not registered')
    const actions = {
      'small-world:status': () => runtime.status(),
      'small-world:pair': (input = {}) => runtime.pair(input.code, input.name),
      'small-world:open': () => runtime.open(),
      'small-world:close': () => runtime.close(),
      'small-world:visibility': (input = {}) => runtime.setVisibility(input.visibility),
      'small-world:backup': (input = {}) => runtime.backup(input.destination, input.password),
      'small-world:restore': (input = {}) => runtime.restore(input.filename, input.password, input.confirmation),
      'small-world:ipv6': () => runtime.network(),
      'small-world:source-state': () => import('./source.js').then((m) => m.sourceState(runtime.sourceDir)),
      'small-world:source-export': (input = {}) => runtime.exportSource(input.destination),
      'small-world:dht': () => runtime.localDht?.info(),
      'small-world:dht-publish': () => runtime.localDht?.publishWorld(),
      'small-world:live-obs': (input = {}) => runtime.obsSetup(input),
      'small-world:whip-state': () => runtime.whipState(),
      'small-world:whip-stop': () => runtime.whipStop(),
    }
    for (const [id, fn] of Object.entries(actions)) if (typeof injected.dshGo.on === 'function') injected.dshGo.on(id, fn)
    ctx.effect(() => () => runtime.shutdown())
  })
}
