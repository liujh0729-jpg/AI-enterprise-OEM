import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { apply } from '../src/multimodal/index.js'
import { strOf } from '../src/core/json.js'

/** Lossless JSON value, so tool results stay readable without `any`. */
type Json = string | number | boolean | null | Json[] | JsonObject
/** Plain JSON object with recursively typed members. */
interface JsonObject { readonly [key: string]: Json }

let server: ReturnType<typeof createServer>
let baseUrl = ''
let home = ''
let previousHome: string | undefined
const definitions: ToolDefinition[] = []
const requests: Array<{ method: string; path: string; authorization: string; apiKey: string; body: Buffer }> = []
const failures = new Map<string, { status: number; remaining: number }>()
const redirects = new Map<string, string>()

function bodyOf(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => { resolve(Buffer.concat(chunks)) })
  })
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

/** Tool registrations recorded from the context, with their declared names. */
function context(): Context {
  const ctx = new Context()
  ctx.provide('tools', {
    register: (definition: ToolDefinition) => { definitions.push(definition); return () => {} },
  } as never)
  ctx.provide('skills', { register: () => () => {} } as never)
  ctx.provide('credentials', { resolve: async () => ({ value: 'test-key' }) } as never)
  return ctx
}

/** 按对象读取 Json 成员：非对象一律得到空对象。 */
function obj(value: Json | undefined): JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}
}

/** 按数组读取 Json 成员：非数组一律得到空数组。 */
function arr(value: Json | undefined): Json[] {
  return Array.isArray(value) ? value : []
}

/** 解析被拦截请求体的 JSON 文本。 */
function jsonOf(text: string): JsonObject {
  return obj(JSON.parse(text) as Json)
}

/** Run one registered tool and parse its JSON result. */
async function run(name: string, args: Record<string, unknown>): Promise<JsonObject> {
  const definition = definitions.find(item => item.name === name)
  if (definition === undefined) throw new Error(`missing tool ${name}`)
  const exec = { signal: new AbortController().signal } as ToolRunContext
  return obj(JSON.parse(await definition.execute(args, exec) as string) as Json)
}

/** Serve the fixed upstream responses this suite's tools expect, after recording each request. */
async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const path = new URL(request.url || '/', 'http://local').pathname
  const body = await bodyOf(request)
  requests.push({
    method: request.method || '',
    path,
    authorization: request.headers.authorization || '',
    apiKey: String(request.headers['x-api-key'] || ''),
    body,
  })
  const redirect = redirects.get(path)
  if (redirect) {
    redirects.delete(path)
    response.writeHead(302, { location: redirect })
    response.end()
    return
  }
  const failure = failures.get(path)
  if (failure) {
    if (failure.remaining <= 1) failures.delete(path)
    else failure.remaining -= 1
    send(response, failure.status, { success: false, error: { code: 'Temporary', message: 'temporary upstream failure' } }); return
  }
  if (path === '/ark/v3/contents/generations/tasks') {  send(response, 200, { id: 'cgt-1' }); return }
  if (path === '/ark/v3/contents/generations/tasks/cgt-1') {
    send(response, 200, { id: 'cgt-1', status: 'succeeded', content: { video_url: 'https://cdn.example/seedance.mp4' } }); return
  }
  if (path === '/ark/v3/images/generations') {  send(response, 200, { data: [{ url: 'https://cdn.example/seedream.png' }] }); return }
  const normalized = path.replace(/^\/v1/, '')
  if (normalized === '/tools-sync/request-media-upload-url') {
    send(response, 200, {
      success: true,
      task_id: 'upload-task',
      result: {
        file_id: 'file-123',
        method: 'PUT',
        upload_headers: [{ key: 'Content-Type', value: 'video/mp4' }],
        upload_url: `${baseUrl.replace(/\/v1$/, '')}/upload/file-123`,
      },
    }); return
  }
  if (normalized === '/upload/file-123') {  send(response, 200, { ok: true }); return }
  if (normalized === '/newapi/v1/models' || normalized === '/plaza/v1/models') {
    const plaza = normalized.startsWith('/plaza')
    send(response, 200, {
      object: 'list',
      data: [
        { id: 'gpt-test', object: 'model', owned_by: 'openai', ...(plaza ? { display_name: 'GPT Test', endpoints: ['/chat/completions'], billing_unit: 'token' } : {}) },
        { id: 'flux-test', object: 'model', owned_by: 'flux', ...(plaza ? { display_name: 'Flux Test', endpoints: ['/images/generations'], billing_unit: 'image', discount_rate: 0.8 } : {}) },
        { id: 'text-embedding-test', object: 'model', owned_by: 'openai', ...(plaza ? { endpoints: ['/embeddings'], billing_unit: 'token' } : {}) },
        { id: 'whisper-test', object: 'model', owned_by: 'openai', ...(plaza ? { endpoints: ['/audio/transcriptions'], billing_unit: 'second' } : {}) },
        { id: 'tts-test', object: 'model', owned_by: 'openai', ...(plaza ? { endpoints: ['/audio/speech'], billing_unit: 'call' } : {}) },
        { id: 'sora-test', object: 'model', owned_by: 'openai', ...(plaza ? { endpoints: ['/videos'], billing_unit: 'second' } : {}) },
      ],
    }); return
  }
  if (normalized === '/newapi/v1/chat/completions') {  send(response, 200, { choices: [{ message: { content: 'NewAPI 回答' } }], usage: { total_tokens: 4 } }); return }
  if (normalized === '/plaza/v1/chat/completions') {  send(response, 200, { choices: [{ message: { content: '算力广场回答' } }], usage: { total_tokens: 5 } }); return }
  if (normalized === '/plaza/v1/images/generations') {  send(response, 200, { data: [{ url: 'https://cdn.example/plaza.png' }] }); return }
  if (normalized === '/newapi/v1/embeddings') {  send(response, 200, { data: [{ embedding: [0.5, 0.6] }] }); return }
  if (normalized === '/newapi/v1/rerank') {  send(response, 200, { results: [{ index: 0, relevance_score: 0.9 }] }); return }
  if (normalized === '/newapi/v1/videos') {
    if (body.toString('utf8').includes('失败视频')) {
      send(response, 200, { id: 'failed-video', object: 'video', status: 'queued' }); return
    }
    send(response, 200, { task_id: 'newapi-video-1', status: 'queued' }); return
  }
  if (normalized === '/newapi/v1/videos/newapi-video-1') {  send(response, 200, { task_id: 'newapi-video-1', status: 'completed', video_url: 'https://cdn.example/newapi.mp4' }); return }
  if (normalized === '/newapi/v1/videos/failed-video') {
    send(response, 200, { id: 'failed-video', object: 'video', status: 'failed', error: { code: 'upstream_error', message: '模型超时' } }); return
  }
  if (normalized === '/plaza/v1/audio/speech') {
    response.writeHead(200, { 'content-type': 'audio/wav' })
    response.end(Buffer.from('plaza-wav'))
    return
  }
  if (normalized === '/newapi/v1/images/generations') {
    send(response, 202, { id: 'img-gen-async', model: 'flux-test', status: 'QUEUED', created: 1766500000, billing_unit: 'image', actual_quantity: 1 }); return
  }
  if (normalized === '/newapi/v1/images/generations/img-gen-async') {
    send(response, 200, { id: 'img-gen-async', status: 'SUCCEEDED', data: [{ url: 'https://cdn.example/async-gen.png' }] }); return
  }
  if (normalized === '/newapi/v1/images/edits') {
    // JSON 的 images 数组（公网参考图）同步返回；multipart 本机文件返回 202 异步任务。
    if (body.toString('utf8').includes('"images"')) {
      send(response, 200, { data: [{ url: 'https://cdn.example/newapi-edit.png' }] }); return
    }
    send(response, 202, { id: 'img-edit-async', model: 'flux-test', status: 'QUEUED', created: 1766500000, billing_unit: 'image', actual_quantity: 1 }); return
  }
  if (normalized === '/newapi/v1/images/edits/img-edit-async') {
    send(response, 200, { id: 'img-edit-async', status: 'SUCCEEDED', data: [{ url: 'https://cdn.example/async-edit.png' }] }); return
  }
  if (normalized === '/newapi/v1/audio/speech') {
    response.writeHead(200, { 'content-type': 'audio/mpeg' })
    response.end(Buffer.from('newapi-mp3'))
    return
  }
  if (normalized === '/newapi/v1/audio/transcriptions') {  send(response, 200, { text: 'NewAPI 识别结果' }); return }
  if (normalized === '/plaza/v1/audio/transcriptions') {
    if (body.includes('async-transcribe')) {
      send(response, 202, { id: 'cmp_plaza_1', status: 'queued' }); return
    }
    send(response, 200, { text: '算力广场识别结果' }); return
  }
  if (normalized === '/plaza/v1/audio/transcriptions/cmp_plaza_1') {
    send(response, 200, { id: 'cmp_plaza_1', status: 'succeeded', text: '算力广场异步识别结果' }); return
  }
  if (normalized === '/tools/enhance-video' || normalized === '/tools/segment-scenes') {
    send(response, 200, { success: true, task_id: 'enhance-1', request_id: 'request-1' }); return
  }
  if (normalized === '/tools/enhance-video-generative') {
    send(response, 200, { success: true, task_id: 'gen-1', request_id: 'request-2' }); return
  }
  if (normalized === '/tasks/enhance-1') {
    send(response, 200, { success: true, task_id: 'enhance-1', status: 'completed', result: { video_url: 'https://cdn.example/enhanced.mp4' } }); return
  }
  if (normalized === '/tasks/gen-1') {
    send(response, 200, { success: true, task_id: 'gen-1', status: 'completed', result: { video_url: 'https://cdn.example/generative.mp4' } }); return
  }
  send(response, 404, { success: false, error: { code: 'NotFound', message: path } })
}

beforeAll(async () => {
  server = createServer((request, response) => {
    void handleRequest(request, response)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('test server did not bind a port')
  baseUrl = `http://127.0.0.1:${address.port}/v1`
  process.env.VOLCENGINE_MEDIAKIT_BASE_URL = baseUrl
  process.env.ARK_BASE_URL = `http://127.0.0.1:${address.port}/ark/v3`
  process.env.PLATFORM_API_BASE = `http://127.0.0.1:${address.port}/plaza/v1`
  process.env.PLATFORM_API_KEY = 'ek_test'
  process.env.NEWAPI_BASE_URL = `http://127.0.0.1:${address.port}/newapi`
  process.env.NEWAPI_API_KEY = 'newapi-test-key'
  apply(context())
})

afterAll(async () => {
  delete process.env.VOLCENGINE_MEDIAKIT_BASE_URL
  delete process.env.ARK_BASE_URL
  delete process.env.PLATFORM_API_BASE
  delete process.env.PLATFORM_API_KEY
  delete process.env.NEWAPI_BASE_URL
  delete process.env.NEWAPI_API_KEY
  await new Promise<void>(resolve => server.close(() => { resolve() }))
})

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-volc-'))
  previousHome ??= process.env.DSH_HOME
  process.env.DSH_HOME = home
  requests.length = 0
  failures.clear()
  redirects.clear()
})

afterEach(async () => {
  // 还原而非删除：同一进程里后续 spec 不能退回真实用户目录。
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(home, { recursive: true, force: true })
})

describe('Volcengine MediaKit enhancement tools', () => {
  it('reports configured capabilities', async () => {
    const result = await run('volc_mediakit_capabilities', {})
    expect(result.configured).toBe(true)
    expect(obj(result.versions).generative).toContain('1080p')
    expect(obj(result.endpoints).enhanceVideo).toContain('/tools/enhance-video')
  })

  it('uploads local video and returns a mediakit reference', async () => {
    const video = join(home, 'source.mp4')
    await writeFile(video, Buffer.from('video-bytes'))
    const result = await run('volc_mediakit_upload', { video })
    expect(result.videoUrl).toBe('mediakit://file-123')
    expect(result.bytes).toBe(11)
    expect(requests.some(request => request.method === 'PUT' && request.path === '/upload/file-123')).toBe(true)
    expect(requests.every(request => request.authorization === 'Bearer test-key' || request.path === '/upload/file-123')).toBe(true)
  })

  it('submits a professional enhancement and polls to completion', async () => {
    const video = join(home, 'source.mp4')
    await writeFile(video, Buffer.from('video-bytes'))
    const result = await run('volc_video_enhance', {
      video,
      toolVersion: 'professional',
      scene: 'short_series',
      resolution: '1080p',
      bitDepth: 10,
      codec: 'h265',
      waitMs: 5000,
    })
    expect(result).toMatchObject({ taskId: 'enhance-1', status: 'completed', outputUrl: 'https://cdn.example/enhanced.mp4' })
    const submit = requests.find(request => request.path === '/v1/tools/enhance-video')
    const payload = jsonOf(submit!.body.toString())
    expect(payload).toMatchObject({ video_url: 'mediakit://file-123', tool_version: 'professional', scene: 'short_series', resolution: '1080p', bit_depth: 10, codec: 'h265' })
  })

  it('submits generative enhancement for a remote URL', async () => {
    const result = await run('volc_video_enhance_generative', {
      video: 'https://cdn.example/source.mp4',
      resolution: '1080p',
    })
    expect(result).toMatchObject({ taskId: 'gen-1', status: 'submitted', uploaded: false })
    const submit = requests.find(request => request.path === '/v1/tools/enhance-video-generative')
    expect(jsonOf(submit!.body.toString())).toMatchObject({ video_url: 'https://cdn.example/source.mp4', resolution: '1080p' })
  })

  it('queries an enhancement task', async () => {
    const result = await run('volc_mediakit_task', { taskId: 'enhance-1' })
    expect(result).toMatchObject({ taskId: 'enhance-1', status: 'completed', videoUrl: 'https://cdn.example/enhanced.mp4' })
  })

  it('queries and calls the full MediaKit catalog', async () => {
    const capabilities = await run('volc_mediakit_capabilities', {})
    expect(obj(capabilities.catalog).total).toBe(98)
    const catalog = await run('volc_mediakit_catalog', { query: '语义切片' })
    expect(catalog.total).toBe(98)
    expect(catalog.categories).toEqual(expect.arrayContaining([{ id: 'understanding', label: '理解、识别与质检', count: 10 }]))
    expect(arr(catalog.endpoints).map(entry => obj(entry).slug)).toEqual(expect.arrayContaining(['semantic-segment', 'semantic-segment-pro']))
    const semantic = obj(arr(catalog.endpoints).find(entry => obj(entry).slug === 'semantic-segment'))
    expect(semantic.summary).toContain('语义')
    expect(semantic.categoryLabel).toBe('理解、识别与质检')
    expect(semantic.callWith).toBe('volc_semantic_segment')
    const subtitle = await run('volc_mediakit_catalog', { query: '字幕擦除', category: 'cleanup' })
    expect(arr(subtitle.endpoints).map(entry => obj(entry).slug)).toContain('erase-video-subtitle-pro')
    const erase = obj(arr(subtitle.endpoints).find(entry => obj(entry).slug === 'erase-video-subtitle-pro'))
    expect(erase.namedTool).toBe('volc_erase_subtitle_pro')
    const generic = await run('volc_mediakit_catalog', { query: '图像压缩' })
    expect(obj(arr(generic.endpoints).find(entry => obj(entry).slug === 'compress-image'))).toMatchObject({
      category: 'image',
      mediaArg: 'image',
      namedTool: null,
      callWith: 'volc_mediakit_call',
    })
    const result = await run('volc_mediakit_call', {
      endpoint: 'segment-scenes',
      video: 'https://cdn.example/source.mp4',
      waitMs: 0,
    })
    expect(result).toMatchObject({ endpoint: 'segment-scenes', taskId: 'enhance-1', status: 'submitted' })
  })

  it('discovers the platform compute square and NewAPI sources', async () => {
    const sources = await run('compute_sources', {})
    expect(sources.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'plaza', configured: true, modelCount: 6 }),
      expect.objectContaining({ id: 'newapi', configured: true, modelCount: 6 }),
    ]))
    expect(JSON.stringify(sources)).not.toContain('ek_test')
    const plaza = await run('compute_models', { source: 'plaza', query: 'flux' })
    expect(arr(plaza.models)[0]).toMatchObject({ id: 'flux-test', kind: 'image', endpoints: ['/images/generations'], billingUnit: 'image', discountRate: 0.8 })
    const newapi = await run('compute_models', { source: 'newapi', query: 'whisper' })
    expect(arr(newapi.models)[0]).toMatchObject({ id: 'whisper-test', kind: 'asr' })
  })

  it('follows same-origin compute redirects without dropping plaza credentials', async () => {
    redirects.set('/plaza/v1/models', '/plaza/v1/models?redirected=1')
    const models = await run('compute_models', { source: 'plaza' })
    expect(models.total).toBe(6)
    expect(requests.filter(request => request.path === '/plaza/v1/models')).toHaveLength(2)
    expect(requests.filter(request => request.path === '/plaza/v1/models').every(request => request.apiKey === 'ek_test')).toBe(true)
  })

  it('refuses cross-origin compute redirects before sending plaza credentials', async () => {
    redirects.set('/plaza/v1/models', 'http://127.0.0.1:1/steal')
    await expect(run('compute_models', { source: 'plaza' })).rejects.toThrow('已阻止凭据外发')
    expect(requests.filter(request => request.path === '/plaza/v1/models')).toHaveLength(1)
  })

  it('calls text and media through both compute sources', async () => {
    const plaza = await run('compute_chat', { source: 'plaza', prompt: '你好' })
    expect(plaza).toMatchObject({ source: 'plaza', model: 'gpt-test', text: '算力广场回答' })
    const newapi = await run('compute_chat', { source: 'newapi', prompt: '你好' })
    expect(newapi).toMatchObject({ source: 'newapi', model: 'gpt-test', text: 'NewAPI 回答' })
    const image = await run('compute_image_generate', { source: 'plaza', prompt: '一只猫' })
    expect(image).toMatchObject({ source: 'plaza', model: 'flux-test', images: [{ url: 'https://cdn.example/plaza.png' }] })
    // 仅传公网 imageUrls 时不需要 images，走 JSON 的 images 数组。
    const edited = await run('compute_image_edit', {
      source: 'newapi',
      prompt: '改成水彩',
      imageUrls: ['https://cdn.example/ref.png'],
    })
    expect(edited).toMatchObject({ source: 'newapi', images: [{ url: 'https://cdn.example/newapi-edit.png' }] })
    const editRequest = requests.filter(request => request.path === '/newapi/v1/images/edits').at(-1)
    expect(jsonOf(editRequest!.body.toString())).toMatchObject({ prompt: '改成水彩', images: ['https://cdn.example/ref.png'] })
    const embed = await run('compute_embeddings', { source: 'newapi', text: '向量' })
    expect(embed.vectors).toEqual([[0.5, 0.6]])
    const speech = await run('compute_audio_speech', { source: 'newapi', input: '你好' })
    expect((await readFile(strOf(speech.path))).toString()).toBe('newapi-mp3')
    const audio = join(home, 'voice.mp3')
    await writeFile(audio, Buffer.from('audio'))
    const asr = await run('compute_transcribe', { source: 'newapi', path: audio })
    expect(asr.response).toEqual({ text: 'NewAPI 识别结果' })
    expect(requests.filter(request => request.path.startsWith('/plaza/v1/')).every(request => request.authorization === 'Bearer ek_test')).toBe(true)
  })

  it('polls asynchronous compute transcription tasks on the plaza', async () => {
    const audio = join(home, 'async-transcribe.wav')
    await writeFile(audio, Buffer.from('audio'))
    const asr = await run('compute_transcribe', { source: 'plaza', path: audio, waitMs: 5000 })
    expect(asr).toMatchObject({ source: 'plaza', taskId: 'cmp_plaza_1', status: 'succeeded', text: '算力广场异步识别结果' })
    expect(requests.some(request => request.path === '/plaza/v1/audio/transcriptions/cmp_plaza_1')).toBe(true)
  })

  it('reuses the awbotdsh-link platform grant for the compute square', async () => {
    await mkdir(join(home, 'awbotdsh-link'), { recursive: true })
    await writeFile(join(home, 'awbotdsh-link', 'link.json'), JSON.stringify({ baseUrl: baseUrl.replace(/\/v1$/, '').replace(/\/v1$/, '') + '/plaza' }))
    await writeFile(join(home, 'awbotdsh-link', 'model.json'), JSON.stringify({
      baseUrl: 'http://127.0.0.1:1690/v1',
      apiKey: 'lk_from_grant',
      channelId: -1,
      model: 'gpt-test',
      source: 'platform',
    }))
    const savedBase = process.env.PLATFORM_API_BASE
    delete process.env.PLATFORM_API_BASE
    try {
      const sources = await run('compute_sources', {})
      expect(arr(sources.sources)[0]).toMatchObject({
        id: 'plaza',
        configured: true,
        baseUrl: `${baseUrl.replace(/\/v1$/, '')}/plaza/v1`,
        grantedModel: 'gpt-test',
        channelId: -1,
      })
      expect(JSON.stringify(sources)).not.toContain('lk_from_grant')
      const chat = await run('compute_chat', { source: 'plaza', prompt: '你好' })
      expect(chat.text).toBe('算力广场回答')
      const request = requests.find(item => item.path === '/plaza/v1/chat/completions')
      expect(request?.authorization).toBe('Bearer lk_from_grant')
    } finally {
      process.env.PLATFORM_API_BASE = savedBase
    }
  })

  it('submits and polls compute video tasks and reaches extra endpoints', async () => {
    const video = await run('compute_video_generate', { source: 'newapi', prompt: '海边日落', waitMs: 5000 })
    expect(video).toMatchObject({ source: 'newapi', model: 'sora-test', taskId: 'newapi-video-1', status: 'completed', videoUrl: 'https://cdn.example/newapi.mp4' })
    const rerank = await run('compute_request', { source: 'newapi', path: '/rerank', body: { query: 'a', documents: ['b'] } })
    expect(rerank.response).toEqual({ results: [{ index: 0, relevance_score: 0.9 }] })
  })

  it('sends documented speech fields: wav default and voice required on plaza', async () => {
    const plaza = await run('compute_audio_speech', { source: 'plaza', input: '你好', voice: 'zh_female_cancan' })
    expect((await readFile(strOf(plaza.path))).toString()).toBe('plaza-wav')
    const plazaBody = jsonOf(requests.filter(request => request.path === '/plaza/v1/audio/speech').at(-1)!.body.toString())
    expect(plazaBody).toMatchObject({ model: 'tts-test', input: '你好', voice: 'zh_female_cancan', response_format: 'wav' })
    expect(plazaBody.format).toBeUndefined()

    const before = requests.filter(request => request.path === '/plaza/v1/audio/speech').length
    await expect(run('compute_audio_speech', { source: 'plaza', input: '你好' })).rejects.toThrow(/voice/)
    expect(requests.filter(request => request.path === '/plaza/v1/audio/speech')).toHaveLength(before)

    // NewAPI 同样默认 wav，显式传 format 时按传入值发送。
    const speech = await run('compute_audio_speech', { source: 'newapi', input: '你好' })
    expect((await readFile(strOf(speech.path))).toString()).toBe('newapi-mp3')
    const newapiBody = jsonOf(requests.filter(request => request.path === '/newapi/v1/audio/speech').at(-1)!.body.toString())
    expect(newapiBody).toMatchObject({ response_format: 'wav' })
    expect(newapiBody.voice).toBeUndefined()

    await run('compute_audio_speech', { source: 'newapi', input: '你好', format: 'mp3' })
    const mp3Body = jsonOf(requests.filter(request => request.path === '/newapi/v1/audio/speech').at(-1)!.body.toString())
    expect(mp3Body.response_format).toBe('mp3')
  })

  it('sends documented video fields: seconds, top-level resolution/ratio, metadata and image', async () => {
    const video = await run('compute_video_generate', {
      source: 'newapi',
      prompt: '海边日落',
      model: 'sora-test',
      duration: 8,
      resolution: '1080p',
      ratio: '16:9',
      imageUrl: 'https://cdn.example/frame.png',
    })
    expect(video).toMatchObject({ taskId: 'newapi-video-1', status: 'queued' })
    const payload = jsonOf(requests.filter(request => request.path === '/newapi/v1/videos').at(-1)!.body.toString())
    expect(payload).toMatchObject({
      model: 'sora-test',
      prompt: '海边日落',
      seconds: '8',
      resolution: '1080p',
      ratio: '16:9',
      image: 'https://cdn.example/frame.png',
      metadata: { resolution: '1080p', ratio: '16:9' },
    })
    expect(payload).not.toHaveProperty('duration')
    expect(payload).not.toHaveProperty('image_url')
  })

  it('polls async image tasks at their own base paths', async () => {
    const generated = await run('compute_image_generate', { source: 'newapi', model: 'flux-test', prompt: '一只猫', waitMs: 5000 })
    expect(generated).toMatchObject({ taskId: 'img-gen-async', status: 'succeeded', images: [{ url: 'https://cdn.example/async-gen.png' }] })
    expect(requests.some(request => request.path === '/newapi/v1/images/generations/img-gen-async')).toBe(true)
    expect(requests.some(request => request.path === '/newapi/v1/videos/img-gen-async')).toBe(false)

    const source = join(home, 'source.png')
    await writeFile(source, Buffer.from('png'))
    const edited = await run('compute_image_edit', { source: 'newapi', model: 'flux-test', images: [source], prompt: '改成水彩', waitMs: 5000 })
    expect(edited).toMatchObject({ taskId: 'img-edit-async', status: 'succeeded', images: [{ url: 'https://cdn.example/async-edit.png' }] })
    expect(requests.some(request => request.path === '/newapi/v1/images/edits/img-edit-async')).toBe(true)
    expect(requests.some(request => request.path === '/newapi/v1/videos/img-edit-async')).toBe(false)
  })

  it('includes error code and message when a polled video task fails', async () => {
    await expect(run('compute_video_generate', { source: 'newapi', prompt: '失败视频', model: 'sora-test', waitMs: 5000 }))
      .rejects.toThrow(/模型超时（upstream_error）/)
  })

  it('self heals transient read requests across compute, MediaKit and Ark', async () => {
    failures.set('/plaza/v1/models', { status: 503, remaining: 1 })
    failures.set('/v1/tasks/enhance-1', { status: 503, remaining: 1 })
    failures.set('/ark/v3/contents/generations/tasks/cgt-1', { status: 503, remaining: 1 })
    const models = await run('compute_models', { source: 'plaza' })
    expect(models.total).toBe(6)
    const media = await run('volc_mediakit_task', { taskId: 'enhance-1' })
    expect(media).toMatchObject({ status: 'completed', videoUrl: 'https://cdn.example/enhanced.mp4' })
    const ark = await run('volc_ark_video_task', { taskId: 'cgt-1' })
    expect(ark).toMatchObject({ status: 'succeeded', videoUrl: 'https://cdn.example/seedance.mp4' })
    for (const path of ['/plaza/v1/models', '/v1/tasks/enhance-1', '/ark/v3/contents/generations/tasks/cgt-1']) {
      expect(requests.filter(request => request.path === path)).toHaveLength(2)
    }
  })

  it('does not retry billing failures or repeat compute generation', async () => {
    failures.set('/plaza/v1/models', { status: 401, remaining: 2 })
    await expect(run('compute_models', { source: 'plaza' })).rejects.toThrow('HTTP 401')
    expect(requests.filter(request => request.path === '/plaza/v1/models')).toHaveLength(1)
    failures.set('/newapi/v1/chat/completions', { status: 402, remaining: 2 })
    await expect(run('compute_chat', { source: 'newapi', model: 'gpt-test', prompt: '你好' }))
      .rejects.toThrow('HTTP 402')
    expect(requests.filter(request => request.path === '/newapi/v1/chat/completions')).toHaveLength(1)
    failures.set('/newapi/v1/videos', { status: 503, remaining: 2 })
    await expect(run('compute_video_generate', { source: 'newapi', model: 'sora-test', prompt: '海边日落' }))
      .rejects.toThrow('HTTP 503')
    expect(requests.filter(request => request.path === '/newapi/v1/videos')).toHaveLength(1)
  })

  it('uses ARK_API_KEY for Seedance and Seedream directly', async () => {
    const ark = await run('volc_ark_capabilities', {})
    expect(ark.configured).toBe(true)
    expect(obj(ark.models).seedance).toBe('doubao-seedance-2-5-260628')
    const generated = await run('volc_seedance_generate', {
      prompt: '海边日落',
      imageUrl: 'https://cdn.example/frame.png',
      imageRole: 'first_frame',
      generateAudio: true,
      watermark: false,
      returnLastFrame: true,
      waitMs: 5000,
    })
    expect(generated).toMatchObject({ taskId: 'cgt-1', status: 'succeeded', videoUrl: 'https://cdn.example/seedance.mp4' })
    const seedanceRequest = requests.find(request => request.path === '/ark/v3/contents/generations/tasks')
    const payload = jsonOf(seedanceRequest!.body.toString())
    expect(payload.model).toBe('doubao-seedance-2-5-260628')
    expect(payload.generate_audio).toBe(true)
    expect(payload.return_last_frame).toBe(true)
    expect(payload.content).toEqual([
      { type: 'text', text: '海边日落' },
      { type: 'image_url', image_url: { url: 'https://cdn.example/frame.png' }, role: 'first_frame' },
    ])

    const seedream = await run('volc_seedream_generate', { prompt: '赛博朋克海报', size: '1024x1024' })
    expect(seedream).toMatchObject({ images: [{ url: 'https://cdn.example/seedream.png' }] })
    const query = await run('volc_ark_video_task', { taskId: 'cgt-1' })
    expect(query).toMatchObject({ taskId: 'cgt-1', status: 'succeeded', videoUrl: 'https://cdn.example/seedance.mp4' })
  })
})
