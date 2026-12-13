#!/usr/bin/env node
import { createInterface } from 'node:readline'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

const BASE = (process.env.AWBOT_SMALL_WORLD_CONTROL_URL || 'http://127.0.0.1:17631').replace(/\/$/, '')
const DATA = process.env.AWBOT_SMALL_WORLD_DATA_DIR || path.join(process.env.APPDATA || process.env.HOME || process.cwd(), 'AWBotDSH', 'data', 'plugins', 'xiaoshijie')

/** One JSON Schema property map entry; the control API validates the real shape. */
type SchemaProperties = Record<string, Record<string, unknown>>
type ToolRow = [name: string, description: string, properties: SchemaProperties, required?: string[]]
interface ToolDefinition {
  name: string
  description: string
  inputSchema: { type: 'object', properties: SchemaProperties, required?: string[], additionalProperties: false }
}
const tools: ToolDefinition[] = ([
  ['small_world.pair', 'Pair with a six-digit code. Stores the token securely; never returns it.', { code:{type:'string',pattern:'^[0-9]{6}$'}, name:{type:'string',maxLength:80} }, ['code','name']],
  ['small_world.status', 'Report actual local world and host capabilities.', {}],
  ['small_world.open', 'Open only after a global-unicast IPv6 is configured.', {}],
  ['small_world.close', 'Close the local Small World service and heartbeat.', {}],
  ['small_world.visibility.set', 'Set the owner platform visibility and revoke local visitor sessions.', { visibility:{type:'string',enum:['PUBLIC','FOLLOWERS','FRIENDS']} }, ['visibility']],
  ['small_world.content.create', 'Create a local blog, page, gallery or video record. Content never goes to the platform.', { kind:{type:'string',enum:['blog','page','gallery','video']}, title:{type:'string',minLength:1,maxLength:200}, body:{type:'string',maxLength:1000000}, visibility:{type:'string',enum:['PUBLIC','FOLLOWERS','FRIENDS']} }, ['kind','title']],
  ['small_world.content.update', 'Update an existing local content record by ID.', { id:{type:'string',maxLength:80}, title:{type:'string',minLength:1,maxLength:200}, body:{type:'string',maxLength:1000000}, visibility:{type:'string',enum:['PUBLIC','FOLLOWERS','FRIENDS']} }, ['id']],
  ['small_world.asset.import', 'Import a local regular file into the deduplicated local file store, optionally attaching it to content.', { sourcePath:{type:'string',minLength:1}, mime:{type:'string',maxLength:120}, contentId:{type:'string',maxLength:80}, position:{type:'integer',minimum:0} }, ['sourcePath']],
  ['small_world.channel.manage', 'Create, update or delete a custom channel, or manage its local entities.', { action:{type:'string',enum:['create','update','delete','entity.create','entity.delete']}, id:{type:'string',maxLength:80}, entityId:{type:'string',maxLength:80}, name:{type:'string',maxLength:80}, icon:{type:'string',maxLength:40}, position:{type:'integer',minimum:0}, schema:{type:'object'}, data:{type:'object'} }, ['action']],
  ['small_world.chat.list', 'List local chat threads or the latest 200 messages in one local thread.', { threadId:{type:'string',maxLength:80} }],
  ['small_world.live.start', 'Start a real host LIVE session. Requires the host media adapter and platform lease.', { title:{type:'string',maxLength:120}, bitrateKbps:{type:'integer',minimum:1,maximum:20000}, upstreamKbps:{type:'integer',minimum:0,maximum:1000000}, options:{type:'object'} }],
  ['small_world.live.stop', 'Stop only the current LIVE session and release its lease.', {}],
  ['small_world.call.start', 'Start a real host 1v1 call with exactly one participant user ID.', { participantUserId:{type:'string',minLength:1,maxLength:80}, options:{type:'object'} }, ['participantUserId']],
  ['small_world.meeting.start', 'Start a real host meeting with 1–19 participant user IDs.', { participantUserIds:{type:'array',minItems:1,maxItems:19,items:{type:'string',minLength:1,maxLength:80}}, options:{type:'object'} }, ['participantUserIds']],
  ['small_world.media.start', 'Start a real host media session. Requires the host media adapter.', { mode:{type:'string',enum:['CALL','MEETING','LIVE']}, options:{type:'object'} }, ['mode']],
  ['small_world.media.join', 'Join an existing meeting using a real host media adapter.', { meetingId:{type:'string',minLength:1,maxLength:80}, options:{type:'object'} }, ['meetingId']],
  ['small_world.media.stop', 'Stop the current real media session and release its lease.', {}],
  ['small_world.config', 'Read platform ticket configuration.', {}],
  ['small_world.backup.create', 'Create an AES-256-GCM encrypted local backup.', { destination:{type:'string'}, password:{type:'string',minLength:10} }, ['destination','password']],
  ['small_world.backup.inspect', 'Authenticate and inspect a backup before restore.', { filename:{type:'string'}, password:{type:'string',minLength:10} }, ['filename','password']],
  ['small_world.backup.restore', 'Restore only after exact confirmation of world ID and file count.', { filename:{type:'string'}, password:{type:'string',minLength:10}, confirmation:{type:'string'} }, ['filename','password','confirmation']],
  ['small_world.source.state', 'Report editable source modifications.', {}],
  ['small_world.source.export', 'Export plugin source to a new local directory outside the source tree; secrets and dependencies are excluded.', { destination:{type:'string',minLength:1} }, ['destination']],
  ['small_world.network.inspect', 'Inspect global IPv6 and route information.', {}],
  ['small_world.network.diagnose', 'Diagnose global IPv6, default route and host repair capability.', {}],
  ['small_world.network.preview', 'Preview one structured IPv6/firewall/service action. Never executes shell.', { action:{type:'string',enum:['enable_ipv6','prefer_ipv6','allow_tcp_port','restart_small_world']}, port:{type:'integer',minimum:1,maximum:65535} }, ['action']],
  ['small_world.network.plan_fix', 'Preview one structured repair without executing it.', { action:{type:'string',enum:['enable_ipv6','prefer_ipv6','allow_tcp_port','restart_small_world']}, port:{type:'integer',minimum:1,maximum:65535} }, ['action']],
  ['small_world.network.apply', 'Apply an exact previously previewed action after user confirmation.', { previewId:{type:'string'}, confirmation:{type:'string'} }, ['previewId','confirmation']],
  ['small_world.network.apply_fix', 'Apply an exact previously previewed repair after explicit user confirmation.', { previewId:{type:'string'}, confirmation:{type:'string'} }, ['previewId','confirmation']],
  ['small_world.network.rollback', 'Roll back one action after explicit confirmation.', { action:{type:'string'}, confirmation:{type:'string',const:'ROLLBACK'} }, ['action','confirmation']],
] satisfies ToolRow[]).map(([name, description, properties, required = []]) => ({ name, description, inputSchema:{ type:'object', properties, ...(required.length ? { required } : {}), additionalProperties:false } }))

/** Arguments arrive as untrusted JSON from the MCP client. */
type ToolArgs = Record<string, unknown>
type JsonRpcId = string | number | null
interface JsonRpcParams {
  protocolVersion?: string
  name?: string
  arguments?: ToolArgs
}
interface JsonRpcMessage {
  id?: JsonRpcId
  method?: string
  params?: JsonRpcParams
}

const send = (value: unknown): void => { process.stdout.write(`${JSON.stringify(value)}\n`) }
function response (id: JsonRpcId | undefined, value: unknown, isError = false): void { send({ jsonrpc:'2.0', id, result:{ content:[{type:'text',text:typeof value === 'string' ? value : JSON.stringify(value,null,2)}], isError } }) }
interface ApiOptions { method?: string, body?: string, headers?: Record<string, string> }
async function api (route: string, options: ApiOptions = {}): Promise<unknown> {
  let session: string
  try { session = (await readFile(path.join(DATA, 'keys', 'control-session'), 'utf8')).trim() } catch { throw new Error('小世界控制服务未启动 / Small World control runtime is not running') }
  const result = await fetch(`${BASE}${route}`, { ...options, headers:{ 'content-type':'application/json', 'x-awbot-session-token':session, ...options.headers }, signal:AbortSignal.timeout(15000) })
  const data = await result.json().catch(() => null) as { error?: string } | null
  if (!result.ok) throw new Error(data?.error || `control API ${result.status}`)
  return data
}
function redact (value: unknown): unknown { if (value && typeof value === 'object') { const { token, password, ...safe } = value as Record<string, unknown>; return { ...safe, ...(token ? {tokenStored:true} : {}), ...(password ? {passwordRedacted:true} : {}) } } return value }
function optionObject (value: unknown): Record<string, unknown> { return value && typeof value === 'object' ? { ...value as Record<string, unknown> } : {} }
async function invoke (name: string, args: ToolArgs): Promise<unknown> {
  const method = (route: string, body: unknown): Promise<unknown> => api(route, { method:'POST', body:JSON.stringify(body) })
  switch (name) {
    case 'small_world.pair': return redact(await method('/api/control/pair', args))
    case 'small_world.status': return api('/api/control/status')
    case 'small_world.open': return method('/api/control/open', {})
    case 'small_world.close': return method('/api/control/close', {})
    case 'small_world.visibility.set': return method('/api/control/visibility', args)
    case 'small_world.content.create': return method('/api/control/contents', args)
    case 'small_world.content.update': return method('/api/control/contents/update', args)
    case 'small_world.asset.import': return method('/api/control/assets/import', args)
    case 'small_world.channel.manage': return method('/api/control/channels/manage', args)
    case 'small_world.chat.list': return api(`/api/control/chats${args.threadId ? `?threadId=${encodeURIComponent(String(args.threadId))}` : ''}`)
    case 'small_world.live.start': {
      const options = optionObject(args.options)
      for (const key of ['title','bitrateKbps','upstreamKbps']) if (args[key] !== undefined) options[key] = args[key]
      return method('/api/control/media/start', { mode:'LIVE', options })
    }
    case 'small_world.live.stop': return method('/api/control/media/stop', { mode:'LIVE' })
    case 'small_world.call.start': return method('/api/control/media/start', { mode:'CALL', options:{ ...optionObject(args.options), participants:[args.participantUserId] } })
    case 'small_world.meeting.start': return method('/api/control/media/start', { mode:'MEETING', options:{ ...optionObject(args.options), participants:args.participantUserIds } })
    case 'small_world.media.start': return method('/api/control/media/start', args)
    case 'small_world.media.join': return method('/api/control/media/join', args)
    case 'small_world.media.stop': return method('/api/control/media/stop', {})
    case 'small_world.config': return api('/api/control/config')
    case 'small_world.backup.create': return redact(await method('/api/control/backup', args))
    case 'small_world.backup.inspect': return method('/api/control/restore/inspect', args)
    case 'small_world.backup.restore': return redact(await method('/api/control/restore', args))
    case 'small_world.source.state': return api('/api/control/source-state')
    case 'small_world.source.export': return method('/api/control/source/export', args)
    case 'small_world.network.inspect': return api('/api/control/network')
    case 'small_world.network.diagnose': return api('/api/control/network')
    case 'small_world.network.preview': return method('/api/control/network/preview', args)
    case 'small_world.network.plan_fix': return method('/api/control/network/preview', args)
    case 'small_world.network.apply': return method('/api/control/network/apply', args)
    case 'small_world.network.apply_fix': return method('/api/control/network/apply', args)
    case 'small_world.network.rollback': return method('/api/control/network/rollback', args)
    default: throw new Error('unknown tool')
  }
}
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)
const reader = createInterface({ input:process.stdin })
reader.on('line', async (line: string) => {
  let message: JsonRpcMessage
  try { message = JSON.parse(line) as JsonRpcMessage } catch { send({jsonrpc:'2.0',id:null,error:{code:-32700,message:'parse error'}}); return }
  const { id, method, params } = message
  try {
    if (method === 'initialize') return response(id, {protocolVersion:params?.protocolVersion || '2025-06-18',capabilities:{tools:{}},serverInfo:{name:'aiworkin-small-world',version:'0.1.0'}})
    if (method === 'notifications/initialized') return
    if (method === 'ping') return response(id,{})
    if (method === 'tools/list') return response(id,{tools})
    if (method === 'tools/call') {
      const name = params?.name
      if (!name || !tools.some((t) => t.name === name)) throw new Error('unknown tool')
      try { response(id, redact(await invoke(name, params?.arguments || {}))) } catch (error) { response(id, errorText(error), true) }
      return
    }
    if (id !== undefined) send({jsonrpc:'2.0',id,error:{code:-32601,message:'method not found'}})
  } catch (error) { if (id !== undefined) send({jsonrpc:'2.0',id,error:{code:-32603,message:errorText(error)}}) }
})
