import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { apply } from '../src/multimodal/index.js'
import { strOf } from '../src/core/json.js'

/** 工具回执里的 JSON 对象成员。 */
interface JsonRecord { [key: string]: unknown }

/** 本用例读取的 tool 定义成员：注册表按名字取回后直接 execute 一次调用。 */
interface ToolDefinition {
  name: string
  description: string
  execute: (args: Record<string, unknown>, options: { signal: AbortSignal }) => Promise<string>
}

/** 本用例读取的 skill 定义成员。 */
interface SkillDefinition {
  name: string
  description: string
  content: string
}

/** 把 unknown 收成 JSON 对象：非对象一律空对象。 */
function obj(value: unknown): JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonRecord : {}
}

/** 把 unknown 收成数组：非数组一律空数组。 */
function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

let server: ReturnType<typeof createServer>
let baseUrl = ''
let home = ''
let definitions: ToolDefinition[] = []
const skills: SkillDefinition[] = []
const requests: Array<{ method: string; path: string; authorization: string; body: string }> = []
const failures = new Map<string, { status: number; remaining: number }>()

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let text = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => { text += chunk })
    request.on('end', () => { resolve(text) })
  })
}

function send(response: ServerResponse, status: number, body: unknown, contentType = 'application/json'): void {
  response.writeHead(status, { 'content-type': contentType })
  if (body instanceof Uint8Array) {
    response.end(body)
    return
  }
  response.end(typeof body === 'string' ? body : JSON.stringify(body))
}

/** 打桩宿主上下文：只提供 apply 实际读到的 tools / skills / credentials / logger。 */
function context(key?: string): Context {
  const stub = {
    effect: (callback: () => unknown) => callback(),
    provide: (name: string, value: unknown) => { void name; void value; return () => {} },
    tools: { register: (definition: ToolDefinition) => { definitions.push(definition); return () => {} } },
    skills: { register: (definition: SkillDefinition) => { skills.push(definition); return () => {} } },
    credentials: {
      resolve: async () => key === undefined ? undefined : { value: key },
    },
    logger: { info: () => {} },
  }
  // 真实 Context 的成员由 cordis 代理注入，测试替身只需覆盖上面这几项。
  return stub as unknown as Context
}

function tool(name: string): ToolDefinition {
  const definition = definitions.find(item => item.name === name)
  if (!definition) throw new Error(`missing tool ${name}`)
  return definition
}

async function run(name: string, args: Record<string, unknown> = {}): Promise<JsonRecord> {
  const result = await tool(name).execute(args, { signal: new AbortController().signal })
  return obj(JSON.parse(result) as JsonRecord)
}

/** 记录每个入站请求并按固定应答表返回上游结果。 */
async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const path = new URL(request.url || '/', 'http://local').pathname.replace(/^\/v1/, '')
  const body = await readBody(request)
  requests.push({ method: request.method || '', path, authorization: request.headers.authorization || '', body })
  const failure = failures.get(path)
  if (failure) {
    if (failure.remaining <= 1) failures.delete(path)
    else failure.remaining -= 1
    send(response, failure.status, { error: { message: 'temporary upstream failure' } }); return
  }
  if (path === '/models') {
    send(response, 200, { data: [
      { id: 'aipdd-text', aipdd: { kind: 'llm' } },
      { id: 'aipdd-image', aipdd: { kind: 'image' } },
      { id: 'aipdd-video', aipdd: { kind: 'video' } },
      { id: 'aipdd-speech', aipdd: { kind: 'audio' } },
      { id: 'aipdd-asr', aipdd: { kind: 'asr' } },
      { id: 'aipdd-embed', aipdd: { kind: 'embedding' } },
      { id: 'aipdd-decision', aipdd: { kind: 'decision' } },
    ] }); return
  }
  if (path === '/chat/completions') { send(response, 200, { choices: [{ message: { content: 'AIPDD 回答' } }], usage: { total_tokens: 3 } }); return }
  if (path === '/images/generations') { send(response, 200, { data: [{ url: 'https://cdn.example/image.png' }] }); return }
  if (path === '/images/edits') { send(response, 200, { data: [{ b64_json: Buffer.from('image-bytes').toString('base64') }] }); return }
  if (path === '/videos') { send(response, 200, { task_id: 'video-1', status: 'queued' }); return }
  if (path === '/videos/video-1') { send(response, 200, { task_id: 'video-1', status: 'completed', url: 'https://cdn.example/video.mp4' }); return }
  if (path === '/audio/speech') { send(response, 200, Buffer.from('mp3-bytes'), 'audio/mpeg'); return }
  if (path === '/embeddings') { send(response, 200, { data: [{ embedding: [0.1, 0.2] }, { embedding: [0.3, 0.4] }] }); return }
  if (path === '/systemone') { send(response, 200, { answer: 42 }); return }
  if (path === '/audio/transcriptions') { send(response, 200, { text: '识别结果' }); return }
  send(response, 404, { error: { message: `unknown ${path}` } })
}

beforeAll(async () => {
  server = createServer((request, response) => {
    void handleRequest(request, response)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('test server did not bind a port')
  baseUrl = `http://127.0.0.1:${address.port}/v1`
  process.env.AIPDD_BASE_URL = baseUrl
  const ctx = context('test-key')
  apply(ctx)
})

afterAll(async () => {
  delete process.env.AIPDD_BASE_URL
  await new Promise<void>(resolve => server.close(() => { resolve() }))
})

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-aipdd-'))
  process.env.DSH_HOME = home
  requests.length = 0
  failures.clear()
})

afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

describe('AIPDD multimodal tools', () => {
  it('registers the complete AIPDD, MediaKit and Ark capability surface', () => {
    const names = definitions.map(item => item.name)
    expect(names).toHaveLength(53)
    for (const expected of [
      'aipdd_chat', 'aipdd_image_generate', 'aipdd_image_edit', 'aipdd_video_generate',
      'volc_mediakit_catalog', 'volc_mediakit_call', 'volc_video_enhance',
      'volc_erase_subtitle_pro', 'volc_segment_scenes', 'volc_matte_portrait',
      'volc_seedance_generate', 'volc_seedream_generate', 'volc_ark_video_task',
      'compute_sources', 'compute_models', 'compute_chat', 'compute_image_generate',
      'compute_image_edit', 'compute_audio_speech', 'compute_transcribe',
      'compute_embeddings', 'compute_video_generate', 'compute_request',
    ]) expect(names).toContain(expected)
    expect(tool('aipdd_image_edit').description).toContain('/images/edits')
    expect(tool('volc_mediakit_catalog').description).toContain('98')
    expect(tool('volc_erase_subtitle_pro').description).toContain('官方文档')
  })

  it('registers a routing skill for model discovery', () => {
    const skill = skills.find(item => item.name === 'aipdd-multimodal')
    if (skill === undefined) throw new Error('missing skill aipdd-multimodal')
    expect(skill.description).toContain('98')
    expect(skill.content).toContain('volc_mediakit_catalog')
    expect(skill.content).toContain('ARK_API_KEY')
    expect(skill.content).toContain('compute_sources')
    expect(skill.content).toContain('本系统算力广场')
  })

  it('discovers models and exposes capability groups', async () => {
    const result = await run('aipdd_capabilities')
    expect(result.configured).toBe(true)
    const models = obj(result.models)
    expect(models.text).toEqual(['aipdd-text'])
    expect(models.image).toEqual(['aipdd-image'])
    expect(models.video).toEqual(['aipdd-video'])
    expect(models.audio).toEqual(['aipdd-speech'])
    expect(models.asr).toEqual(['aipdd-asr'])
    expect(models.embedding).toEqual(['aipdd-embed'])
    expect(models.decision).toEqual(['aipdd-decision'])
  })

  it('calls text and embeddings with the same key', async () => {
    const chat = await run('aipdd_chat', { prompt: '你好' })
    expect(chat).toMatchObject({ model: 'aipdd-text', text: 'AIPDD 回答' })
    const embed = await run('aipdd_embeddings', { texts: ['a', 'b'] })
    expect(embed.vectors).toEqual([[0.1, 0.2], [0.3, 0.4]])
    expect(requests.every(request => request.authorization === 'Bearer test-key')).toBe(true)
  })

  it('generates and edits images', async () => {
    const generated = await run('aipdd_image_generate', { prompt: '一只猫' })
    expect(generated.images).toEqual([{ url: 'https://cdn.example/image.png' }])
    const image = join(home, 'source.png')
    await writeFile(image, Buffer.from('png'))
    const edited = await run('aipdd_image_edit', { images: [image], prompt: '改成水彩' })
    const saved = strOf(obj(arr(edited.images)[0]).path)
    expect(saved).toBeTruthy()
    expect((await stat(saved)).isFile()).toBe(true)
    expect(requests.some(request => request.path === '/images/edits')).toBe(true)
  })

  it('submits and polls video tasks', async () => {
    const result = await run('aipdd_video_generate', { prompt: '海边日落' })
    expect(result).toMatchObject({ model: 'aipdd-video', taskId: 'video-1', status: 'completed', url: 'https://cdn.example/video.mp4' })
  })

  it('synthesizes speech to a local file', async () => {
    const result = await run('aipdd_audio_speech', { input: '你好世界' })
    const speech = strOf(result.path)
    expect(speech).toBeTruthy()
    expect((await readFile(speech)).toString()).toBe('mp3-bytes')
  })

  it('transcribes local audio and calls systemone', async () => {
    const audio = join(home, 'voice.mp3')
    await writeFile(audio, Buffer.from('audio'))
    const asr = await run('aipdd_transcribe', { path: audio, language: 'zh' })
    expect(asr.response).toEqual({ text: '识别结果' })
    const decision = await run('aipdd_systemone', { input: '判断' })
    expect(decision.response).toEqual({ answer: 42 })
  })

  it('self heals transient model discovery and explicit rate limits', async () => {
    failures.set('/models', { status: 503, remaining: 1 })
    failures.set('/chat/completions', { status: 429, remaining: 1 })
    const capabilities = await run('aipdd_capabilities')
    expect(obj(capabilities.models).text).toEqual(['aipdd-text'])
    const chat = await run('aipdd_chat', { model: 'aipdd-text', prompt: '你好' })
    expect(chat.text).toBe('AIPDD 回答')
    expect(requests.filter(request => request.path === '/models')).toHaveLength(2)
    expect(requests.filter(request => request.path === '/chat/completions')).toHaveLength(2)
  })

  it('does not repeat a paid generation after an ambiguous server error', async () => {
    failures.set('/images/generations', { status: 503, remaining: 2 })
    await expect(run('aipdd_image_generate', { model: 'aipdd-image', prompt: '一只猫' }))
      .rejects.toThrow('HTTP 503')
    expect(requests.filter(request => request.path === '/images/generations')).toHaveLength(1)
  })

  it('reports missing credentials without leaking a key', async () => {
    definitions = []
    apply(context(undefined))
    await expect(run('aipdd_chat', { prompt: 'hi' })).rejects.toThrow('AIPDD API Key')
  })
})
