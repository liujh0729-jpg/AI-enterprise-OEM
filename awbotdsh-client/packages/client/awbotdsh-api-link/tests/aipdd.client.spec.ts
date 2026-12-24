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
const requests: Array<{ method: string; path: string; search: string; authorization: string; body: string }> = []
const failures = new Map<string, { status: number; remaining: number }>()

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let text = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => { text += chunk })
    request.on('end', () => { resolve(text) })
  })
}

function send(
  response: ServerResponse,
  status: number,
  body: unknown,
  contentType = 'application/json',
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, { 'content-type': contentType, ...headers })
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
  const url = new URL(request.url || '/', 'http://local')
  const path = url.pathname.replace(/^\/v1/, '')
  const body = await readBody(request)
  requests.push({ method: request.method || '', path, search: url.search, authorization: request.headers.authorization || '', body })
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
  if (path === '/images/edits') {
    // JSON images（多张公网 URL）请求直接返回产物 URL；multipart 单图仍用 base64 验证本地落盘。
    if (body.includes('"images"')) {
      send(response, 200, { data: [{ url: 'https://cdn.example/multi-edit.png' }] }); return
    }
    send(response, 200, { data: [{ b64_json: Buffer.from('image-bytes').toString('base64') }] }); return
  }
  if (path === '/videos' && request.method === 'POST') { send(response, 200, { task_id: 'video-1', status: 'queued' }); return }
  if (path === '/videos/video-1') { send(response, 200, { task_id: 'video-1', status: 'completed', url: 'https://cdn.example/video.mp4' }); return }
  if (path === '/audio/speech') { send(response, 200, Buffer.from('wav-bytes'), 'audio/wav'); return }
  if (path === '/embeddings') { send(response, 200, { data: [{ embedding: [0.1, 0.2] }, { embedding: [0.3, 0.4] }] }); return }
  if (path === '/systemone') { send(response, 200, { answer: 42 }); return }
  if (path === '/audio/transcriptions') {
    // 用包含 async-transcribe 的文件名模拟官方共享算力异步转写（202 + {id,status}）。
    if (body.includes('async-transcribe')) {
      send(response, 202, { id: 'cmp_1', status: 'queued' }); return
    }
    send(response, 200, { text: '识别结果' }); return
  }
  if (path === '/audio/transcriptions/cmp_1') {
    send(response, 200, { id: 'cmp_1', status: 'succeeded', text: '异步识别结果' }); return
  }
  if (path === '/balance') {
    const cny = (amount: string) => ({ currency: 'CNY', amount })
    send(response, 200, { data: { key: { limit: cny('10.00'), used: cny('2.50'), reserved: cny('0.00'), remaining: cny('7.50'), unlimited: false }, account: { available: cny('100.00'), reserved: cny('0.00') }, snapshot_at: '2026-12-24T00:00:00Z' } }); return
  }
  if (path === '/logs') {
    send(response, 200, { data: {
      items: [
        { id: 'log-1', status: 'succeeded', category: 'image', kind: 'async', model_name: 'aipdd-image', public_id: 'pub-1', created_at: '2026-12-24T00:00:00Z', completed_at: '2026-12-24T00:00:05Z', duration_ms: 5000, outputs: [{ url: 'https://cdn.example/out.png' }], fee: '0.10', fee_state: 'settled', error: null },
        { id: 'log-2', status: 'failed', category: 'video', kind: 'async', model_name: 'aipdd-video', public_id: 'pub-2', created_at: '2026-12-24T00:00:00Z', completed_at: null, duration_ms: null, outputs: [], fee: null, fee_state: '', error: { code: 'upstream_error', message: '模型超时' } },
      ],
      page: 1, page_size: 25, total: '2', summary: { total: '2' },
    } }); return
  }
  if (path === '/logs/log-1') {
    send(response, 200, { data: {
      id: 'log-1', status: 'succeeded', category: 'image', kind: 'async',
      content: { output: [{ url: 'https://cdn.example/out.png' }] },
      outputs: [{ url: 'https://cdn.example/out.png' }],
      usage: [{ model: 'aipdd-image', total_tokens: 0 }],
      fee: '0.10', fee_state: 'settled', error: null,
    } }); return
  }
  if (path === '/videos' && request.method === 'GET') {
    send(response, 200, { data: [
      { id: 'video-1', model: 'aipdd-video', status: 'completed', url: 'https://cdn.example/video.mp4', progress: 100, seconds: '5', size: '1280x720', created_at: '2026-12-24T00:00:00Z', completed_at: '2026-12-24T00:01:00Z', expires_at: null, error: null, last_frame_url: null, draft: false },
    ], first_id: 'video-1', last_id: 'video-1', has_more: false }); return
  }
  if (path === '/audio/speech/voices') {
    send(response, 200, { data: [{ voice_id: 'zh_female_cancan', name: '俊男', language: 'ZH' }] }); return
  }
  if (path === '/audio/speech/jobs' && request.method === 'POST') {
    // input=location 时模拟官方 202：body 无 id，只给 Location 头，验证兜底取 id。
    if (body.includes('location-id')) {
      send(response, 202, { model: 'indextts2.5', status: 'queued' }, 'application/json', {
        location: '/v1/audio/speech/jobs/speech-1',
      })
      return
    }
    send(response, 202, { id: 'speech-1', model: 'indextts2.5', status: 'queued' }); return
  }
  if (path === '/audio/speech/jobs/speech-1') {
    send(response, 200, { id: 'speech-1', model: 'indextts2.5', status: 'succeeded', url: 'https://cdn.example/speech.wav' }); return
  }
  if (path === '/images/generations/img-gen-1') {
    send(response, 200, { id: 'img-gen-1', model: 'aipdd-image', status: 'SUCCEEDED', data: [{ url: 'https://cdn.example/async-gen.png' }] }); return
  }
  if (path === '/images/edits/img-edit-1') {
    send(response, 200, { id: 'img-edit-1', model: 'aipdd-image', status: 'SUCCEEDED', data: [{ url: 'https://cdn.example/async-edit.png' }] }); return
  }
  if (path === '/images/edits/202-img-edit') {
    send(response, 200, { id: '202-img-edit', status: 'SUCCEEDED', data: [{ url: 'https://cdn.example/from-location.png' }] }); return
  }
  if (path === '/images/generations/202-img') {
    send(response, 200, { id: '202-img', status: 'SUCCEEDED', data: [{ url: 'https://cdn.example/from-location-gen.png' }] }); return
  }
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
    expect(names).toHaveLength(58)
    for (const expected of [
      'aipdd_chat', 'aipdd_image_generate', 'aipdd_image_edit', 'aipdd_video_generate',
      'aipdd_balance', 'aipdd_logs', 'aipdd_video_list', 'aipdd_speech_voices', 'aipdd_speech_job',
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
    const result = await run('aipdd_audio_speech', { input: '你好世界', voice: 'zh_female_cancan' })
    const speech = strOf(result.path)
    expect(speech).toBeTruthy()
    expect((await readFile(speech)).toString()).toBe('wav-bytes')
  })

  it('sends the documented speech fields (response_format=wav, voice required)', async () => {
    const result = await run('aipdd_audio_speech', { input: '你好世界', voice: 'zh_female_cancan', format: 'mp3' })
    expect(strOf(result.path)).toBeTruthy()
    const sent = requests.filter(request => request.path === '/audio/speech').at(-1)
    expect(sent?.body).toContain('"response_format":"wav"')
    expect(sent?.body).toContain('"voice":"zh_female_cancan"')
    await expect(run('aipdd_audio_speech', { input: '你好世界' })).rejects.toThrow(/voice/)
    // 文档上限 100 字符：超出时给出可操作提示，不发请求。
    const before = requests.filter(request => request.path === '/audio/speech').length
    await expect(run('aipdd_audio_speech', { input: '字'.repeat(101), voice: 'zh_female_cancan' }))
      .rejects.toThrow(/100 字符/)
    expect(requests.filter(request => request.path === '/audio/speech').length).toBe(before)
  })

  it('reads balance and call logs', async () => {
    const balance = await run('aipdd_balance')
    expect(obj(balance.key)).toMatchObject({ limit: { currency: 'CNY', amount: '10.00' }, remaining: { currency: 'CNY', amount: '7.50' } })
    expect(obj(balance.account)).toMatchObject({ available: { currency: 'CNY', amount: '100.00' } })
    expect(balance.snapshotAt).toBe('2026-12-24T00:00:00Z')
    const logs = await run('aipdd_logs', {
      page: 1, pageSize: 25, status: 'succeeded', modelId: 'model-uuid-1', timezone: 'Asia/Shanghai',
    })
    const items = arr(logs.items)
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ id: 'log-1', status: 'succeeded', outputs: ['https://cdn.example/out.png'] })
    const detail = await run('aipdd_logs', { id: 'log-1' })
    expect(detail).toMatchObject({ id: 'log-1', status: 'succeeded', outputs: ['https://cdn.example/out.png'] })
    const listRequest = requests.filter(request => request.path === '/logs').at(-1)
    expect(listRequest?.method).toBe('GET')
    expect(listRequest?.search).toContain('model_id=model-uuid-1')
    expect(listRequest?.search).toContain('timezone=Asia%2FShanghai')
  })

  it('lists video tasks, voices and submits speech jobs', async () => {
    const videos = await run('aipdd_video_list', { limit: 10, order: 'desc' })
    expect(videos.items).toHaveLength(1)
    expect(videos.lastId).toBe('video-1')
    expect(videos.hasMore).toBe(false)
    const voices = await run('aipdd_speech_voices')
    expect(voices.voices).toHaveLength(1)
    const job = await run('aipdd_speech_job', { action: 'create', input: '你好世界', voice: 'zh_female_cancan' })
    expect(job).toMatchObject({ id: 'speech-1', model: 'indextts2.5', status: 'queued' })
    expect(strOf(job.idempotencyKey)).toBeTruthy()
    const queried = await run('aipdd_speech_job', { action: 'query', taskId: 'speech-1' })
    expect(queried).toMatchObject({ id: 'speech-1', status: 'succeeded', url: 'https://cdn.example/speech.wav', terminal: true })
  })

  it('queries image generation, image edit and video tasks at their own paths', async () => {
    const generated = await run('aipdd_task_status', { kind: 'image', taskId: 'img-gen-1' })
    expect(generated).toMatchObject({ kind: 'image', taskId: 'img-gen-1', status: 'succeeded', url: 'https://cdn.example/async-gen.png' })
    expect(requests.some(request => request.path === '/images/generations/img-gen-1')).toBe(true)
    const edited = await run('aipdd_task_status', { kind: 'image-edit', taskId: 'img-edit-1' })
    expect(edited).toMatchObject({ kind: 'image-edit', taskId: 'img-edit-1', status: 'succeeded', url: 'https://cdn.example/async-edit.png' })
    expect(requests.some(request => request.path === '/images/edits/img-edit-1')).toBe(true)
    const video = await run('aipdd_task_status', { kind: 'video', taskId: 'video-1' })
    expect(video).toMatchObject({ kind: 'video', taskId: 'video-1', status: 'completed', url: 'https://cdn.example/video.mp4' })
    await expect(run('aipdd_task_status', { kind: 'other', taskId: 'x' })).rejects.toThrow(/image-edit/)
  })

  it('fills the task id from a 202 Location header when the body has none', async () => {
    // /audio/speech/jobs 收到 location-id 时返回 202 且 body 无 id，只有 Location 头。
    const speech = await run('aipdd_speech_job', {
      action: 'create', input: 'location-id', voice: 'zh_female_cancan', waitMs: 5000,
    })
    expect(strOf(speech.id)).toBe('speech-1')
    expect(requests.some(request => request.path === '/audio/speech/jobs/speech-1')).toBe(true)
  })

  it('validates speech job input before calling upstream', async () => {
    const before = requests.filter(request => request.path === '/audio/speech/jobs').length
    await expect(run('aipdd_speech_job', { input: '你好世界' })).rejects.toThrow(/voice/)
    await expect(run('aipdd_speech_job', { input: '字'.repeat(2001), voice: 'zh_female_cancan' })).rejects.toThrow(/2000/)
    await expect(run('aipdd_speech_job', { action: 'query' })).rejects.toThrow(/taskId/)
    expect(requests.filter(request => request.path === '/audio/speech/jobs')).toHaveLength(before)
  })

  it('transcribes local audio and calls systemone', async () => {
    const audio = join(home, 'voice.mp3')
    await writeFile(audio, Buffer.from('audio'))
    const asr = await run('aipdd_transcribe', { path: audio, language: 'zh' })
    expect(asr.response).toEqual({ text: '识别结果' })
    const decision = await run('aipdd_systemone', { input: '判断' })
    expect(decision.response).toEqual({ answer: 42 })
  })

  it('polls asynchronous transcription tasks (funasr-c 202 -> GET /audio/transcriptions/{id})', async () => {
    const audio = join(home, 'async-transcribe.wav')
    await writeFile(audio, Buffer.from('audio'))
    const asr = await run('aipdd_transcribe', { path: audio, language: 'zh', waitMs: 5000 })
    expect(asr).toMatchObject({ taskId: 'cmp_1', status: 'succeeded', text: '异步识别结果' })
    expect(requests.some(request => request.path === '/audio/transcriptions/cmp_1')).toBe(true)
  })

  it('rejects multiple local files for official multipart /images/edits and allows public imageUrls JSON', async () => {
    const first = join(home, 'a.png')
    const second = join(home, 'b.png')
    await writeFile(first, Buffer.from('png-a'))
    await writeFile(second, Buffer.from('png-b'))
    await expect(run('aipdd_image_edit', { images: [first, second], prompt: '改成水彩' }))
      .rejects.toThrow(/只接收一个 image 文件/)
    const edited = await run('aipdd_image_edit', {
      imageUrls: ['https://cdn.example/a.png', 'https://cdn.example/b.png'],
      prompt: '改成水彩',
    })
    expect(obj(arr(edited.images)[0]).url).toBe('https://cdn.example/multi-edit.png')
    const sent = requests.filter(request => request.path === '/images/edits').at(-1)
    expect(sent?.body).toContain('"images":["https://cdn.example/a.png","https://cdn.example/b.png"]')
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
