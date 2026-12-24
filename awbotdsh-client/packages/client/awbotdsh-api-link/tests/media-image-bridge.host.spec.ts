/**
 * `awbotdshMediaApi.imageGenerate/imageEdit` 图片桥：按官方 https://app.aipdd.work/docs 的同步/异步口径。
 * - POST /v1/images/generations 同步返回 data[].url；异步返回任务对象，按 GET /v1/images/generations/{id} 轮询。
 * - POST /v1/images/edits 同步返回；异步按 GET /v1/images/edits/{id} 轮询；URL 参考图用 JSON 的 images 数组。
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { apply } from '../src/multimodal/index.js'
import { bridgeImageEdit, bridgeImageGenerate } from '../src/media-api/image-bridge.js'

interface Recorded { method: string; path: string; body: string }
const requests: Recorded[] = []

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let text = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => { text += chunk })
    request.on('end', () => { resolve(text) })
  })
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const path = new URL(request.url || '/', 'http://local').pathname.replace(/^\/v1/, '')
  const body = await readBody(request)
  requests.push({ method: request.method || '', path, body })
  if (path === '/models') { send(response, 200, { data: [{ id: 'aipdd-image', aipdd: { kind: 'image' } }] }); return }
  if (path === '/images/generations' && request.method === 'POST') {
    // prompt=sync → 同步出图；其它 → 202 异步任务
    if (body.includes('sync')) { send(response, 200, { data: [{ url: 'https://cdn.example/sync.png' }] }); return }
    send(response, 202, { id: 'img-gen-1', model: 'aipdd-image', status: 'QUEUED', data: [] }); return
  }
  if (path === '/images/generations/img-gen-1') {
    send(response, 200, { id: 'img-gen-1', model: 'aipdd-image', status: 'SUCCEEDED', data: [{ url: 'https://cdn.example/async-gen.png' }] }); return
  }
  if (path === '/images/edits' && request.method === 'POST') {
    send(response, 202, { id: 'img-edit-1', model: 'aipdd-image', status: 'QUEUED', data: [] }); return
  }
  if (path === '/images/edits/img-edit-1') {
    send(response, 200, { id: 'img-edit-1', model: 'aipdd-image', status: 'SUCCEEDED', data: [{ url: 'https://cdn.example/async-edit.png' }] }); return
  }
  send(response, 404, { error: { message: `unknown ${path}` } })
}

let server: ReturnType<typeof createServer>
let home = ''
let ctx: Context

beforeAll(async () => {
  server = createServer((request, response) => { void handleRequest(request, response) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('server did not bind')
  process.env.AIPDD_BASE_URL = `http://127.0.0.1:${address.port}/v1`
})

afterAll(async () => {
  delete process.env.AIPDD_BASE_URL
  await new Promise<void>(resolve => server.close(() => { resolve() }))
})

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-image-bridge-'))
  process.env.DSH_HOME = home
  requests.length = 0
  ctx = new Context()
  ctx.provide('tools', { register: () => () => {} } as never)
  ctx.provide('skills', { register: () => () => {} } as never)
  ctx.provide('credentials', { resolve: async () => ({ value: 'test-key' }) } as never)
  apply(ctx)
})

afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

describe('awbotdshMediaApi image bridge', () => {
  it('returns synchronous image generation results directly', async () => {
    const result = await bridgeImageGenerate(ctx, { prompt: 'sync 一只猫' }, new AbortController().signal)
    expect(result).toEqual({ model: 'aipdd-image', images: [{ url: 'https://cdn.example/sync.png' }] })
    expect(requests.some(request => request.path === '/images/generations' && request.method === 'POST')).toBe(true)
  })

  it('polls an asynchronous image generation task at /images/generations/{id}', async () => {
    const result = await bridgeImageGenerate(ctx, { prompt: '一只猫' }, new AbortController().signal)
    expect(result).toMatchObject({
      model: 'aipdd-image',
      taskId: 'img-gen-1',
      status: 'succeeded',
      images: [{ url: 'https://cdn.example/async-gen.png' }],
    })
    expect(requests.some(request => request.path === '/images/generations/img-gen-1' && request.method === 'GET')).toBe(true)
  })

  it('sends local files as multipart and polls the edit task at /images/edits/{id}', async () => {
    const image = join(home, 'source.png')
    await writeFile(image, Buffer.from('png'))
    const result = await bridgeImageEdit(ctx, { prompt: '改成水彩', images: [image] }, new AbortController().signal)
    expect(result).toMatchObject({
      taskId: 'img-edit-1',
      status: 'succeeded',
      images: [{ url: 'https://cdn.example/async-edit.png' }],
    })
    const submit = requests.find(request => request.path === '/images/edits' && request.method === 'POST')
    expect(submit?.body).toContain('name="image"')
    expect(requests.some(request => request.path === '/images/edits/img-edit-1' && request.method === 'GET')).toBe(true)
  })

  it('sends remote reference URLs as a JSON images array', async () => {
    await bridgeImageEdit(
      ctx,
      { prompt: '参考图改稿', images: ['https://cdn.example/ref.png'] },
      new AbortController().signal,
    )
    const submit = requests.find(request => request.path === '/images/edits' && request.method === 'POST')
    const payload = JSON.parse(submit?.body || '{}') as Record<string, unknown>
    expect(payload).toMatchObject({ prompt: '参考图改稿', images: ['https://cdn.example/ref.png'] })
    expect(payload.image).toBeUndefined()
  })

  it('rejects an empty prompt and missing references before calling upstream', async () => {
    await expect(bridgeImageGenerate(ctx, { prompt: '  ' }, new AbortController().signal)).rejects.toThrow(/提示词/)
    await expect(bridgeImageEdit(ctx, { prompt: 'x', images: [] }, new AbortController().signal)).rejects.toThrow(/参考图片/)
    expect(requests.filter(request => request.path.startsWith('/images/'))).toHaveLength(0)
  })
})
