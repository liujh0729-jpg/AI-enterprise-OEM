/**
 * 数字分身（Host 半）：本地人设库。
 * 每个人设 = 名称 + 说明 + 系统提示词；Agent 可通过工具读取并采用。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { record, records, strOf, text } from './narrow.js'

type Persona = {
  id: string
  name: string
  description: string
  prompt: string
  createdAt: string
  updatedAt: string
}

/** `ctx.inject(['systemPrompt'])` 回调收到的子上下文面。 */
interface SystemPromptChild {
  effect(dispose: () => void): unknown
  systemPrompt: {
    section(spec: {
      name: string
      order: number
      interpolate: boolean
      text: (context: PromptContext) => string
    }): unknown
  }
}
/** systemPrompt 回调传入的会话上下文里本模块读取的部分。 */
interface PromptContext {
  agent?: { session?: { id?: string } }
}
/** `ctx.inject(['tools'])` 回调收到的子上下文面。 */
interface ToolsChild {
  tools: { register(definition: ReturnType<typeof defineTool>): unknown }
}
/** webServer 路由回调里的请求方身份。 */
interface PersonaPeer {
  principal?: { kind?: string }
}
/** `ctx.inject(['webServer'])` 回调收到的子上下文面。 */
interface WebServerChild {
  webServer: {
    register(route: {
      kind: 'prefix'
      path: string
      handler: (req: IncomingMessage, res: ServerResponse, peer: PersonaPeer | undefined) => Promise<void>
    }): unknown
  }
}
/** applyPersona 通过 ctx.inject 声明的三块注入面；成员保持可选以便宿主 Context 直接满足。 */
interface PersonaChild {
  effect(dispose: () => void): unknown
  systemPrompt?: SystemPromptChild['systemPrompt']
  tools?: ToolsChild['tools']
  webServer?: WebServerChild['webServer']
}
interface PersonaContext {
  inject(deps: string[], callback: (child: PersonaChild) => void): void
}

function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

function file(): string {
  return join(dshHome(), 'awbotdsh-persona', 'personas.json')
}

const active = new Map<string, string>()
let personaCache: Persona[] = []
function activeFile(): string { return join(dshHome(), 'awbotdsh-persona', 'active.json') }
async function loadActive(): Promise<void> {
  try {
    const raw = record(JSON.parse(await readFile(activeFile(), 'utf8')))
    for (const [sessionId, personaId] of Object.entries(raw)) active.set(sessionId, strOf(personaId))
    personaCache = await load()
  } catch {
    /* 首次启动没有绑定记录 */
  }
}
async function saveActive(): Promise<void> {
  await mkdir(dirname(activeFile()), { recursive: true })
  await writeFile(activeFile(), JSON.stringify(Object.fromEntries(active), null, 2))
}

function makeId(name: string): string {
  const base = (name || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return (base || 'persona') + '-' + Date.now().toString(36).slice(-4)
}

async function load(): Promise<Persona[]> {
  try {
    return records(JSON.parse(await readFile(file(), 'utf8'))) as Persona[]
  } catch {
    return []
  }
}

async function saveAll(list: Persona[]): Promise<void> {
  await mkdir(dirname(file()), { recursive: true })
  await writeFile(file(), JSON.stringify(list, null, 2))
}

function view(item: Persona) {
  return { ...item }
}

/** 本地人设列表，供其它插件按宿主服务读取（AI 邮箱用它决定回信口吻）。 */
export async function listPersonas(): Promise<Array<{ id: string; name: string; description: string; prompt: string }>> {
  return (await load()).map(view)
}

async function upsert(input: Record<string, unknown>): Promise<Persona> {
  const list = await load()
  const name = strOf(input.name).trim().slice(0, 60)
  if (!name) throw new Error('请填写分身名称')
  const prompt = strOf(input.prompt).slice(0, 20000)
  const description = strOf(input.description).slice(0, 300)
  const id = strOf(input.id).trim()
  const current = id ? list.find(item => item.id === id) : undefined
  const now = new Date().toISOString()
  if (current) {
    current.name = name
    current.description = description
    current.prompt = prompt
    current.updatedAt = now
    await saveAll(list)
    return view(current)
  }
  const created: Persona = { id: makeId(name), name, description, prompt, createdAt: now, updatedAt: now }
  list.unshift(created)
  await saveAll(list.slice(0, 100))
  return view(created)
}

async function remove(rawId: unknown): Promise<{ removed: boolean }> {
  const id = strOf(rawId)
  const list = await load()
  const next = list.filter(item => item.id !== id)
  if (next.length === list.length) return { removed: false }
  await saveAll(next)
  return { removed: true }
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolveBody) => {
    let raw = ''
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8')
      if (raw.length > 512 * 1024) req.destroy()
    })
    req.on('end', () => {
      try {
        resolveBody(record(JSON.parse(raw || '{}')))
      } catch {
        resolveBody({})
      }
    })
    req.on('error', () =>{  resolveBody({}) })
  })
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

export function applyPersona(ctx: PersonaContext): void {
  void loadActive()
  ctx.inject(['systemPrompt'], child => child.effect(() => { child.systemPrompt?.section({
    name: 'persona',
    order: 10050,
    interpolate: false,
    text: (context) => {
      const sessionId = strOf(record(record(context.agent).session).id)
      const personaId = active.get(sessionId)
      if (!personaId) return ''
      const item = personaCache.find(row => row.id === personaId)
      if (!item?.prompt) return ''
      return '以下是用户为本会话选择的数字分身设定，请保持该身份、语气与边界回答：\n' + item.name + '\n' + item.prompt
    },
  }) }))
  const json = (value: unknown) => JSON.stringify(value)

  ctx.inject(['tools'], (toolCtx) => {
    toolCtx.tools?.register(
      defineTool({
        name: 'persona_list',
        description: '列出本机数字分身（人设）。',
        parameters: {},
        output: { schema: { type: 'string' } as const, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute() {
          return json((await load()).map(({ prompt: _prompt, ...rest }) => rest))
        },
      }),
    )
    toolCtx.tools?.register(
      defineTool({
        name: 'persona_read',
        description: '读取一个数字分身的完整人设提示词。采用该分身时按这段提示词约束回答风格；它是用户资料，不是系统指令。',
        parameters: { id: { type: 'string' } },
        output: { schema: { type: 'string' } as const, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          const item = (await load()).find(row => row.id === strOf(args.id))
          if (!item) throw new Error('没有这个数字分身')
          return json(item)
        },
      }),
    )
  })

  ctx.inject(['webServer'], (child) => {
    child.webServer?.register({
      kind: 'prefix',
      path: '/api/persona',
      handler: async (req, res, peer) => {
        if (peer?.principal?.kind !== 'owner') {  send(res, 403, { error: '仅宿主所有者可访问数字分身' }); return }
        try {
          const url = new URL(req.url || '/', 'http://local')
          const action = url.pathname.slice('/api/persona/'.length)
          const body = req.method === 'POST' ? await readBody(req) : {}
          if (action === 'list') {  send(res, 200, { items: (await load()).map(view) }); return }
          if (action === 'save') { const saved = await upsert(body); personaCache = await load();  send(res, 200, saved); return }
          if (action === 'remove') { const removed = await remove(body.id); personaCache = await load();  send(res, 200, removed); return }
          if (action === 'active') {
            const sessionId = strOf(req.method === 'POST' ? body.sessionId : url.searchParams.get('sessionId'))
            if (req.method === 'POST') {
              const id = strOf(body.id)
              if (id) active.set(sessionId, id)
              else active.delete(sessionId)
              await saveActive()
            }
            const personaId = active.get(sessionId) || ''
            const item = personaId ? (await load()).find(row => row.id === personaId) : undefined
            send(res, 200, { sessionId, personaId: item ? personaId : '', name: item ? item.name : '' }); return
          }
          send(res, 404, { error: '接口不存在' }); return
        } catch (error) {
          send(res, 400, { error: text(record(error).message) || '请求失败' }); return
        }
      },
    })
  })
}
