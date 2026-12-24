/**
 * 平台数字资产服务（PlatformAssetStore）：上传请求、413 可操作错误与 401 配对失效。
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformAssetStore } from '../src/assets/platform.ts'
import type { AccountStore, PlatformSession } from '../src/account/store.ts'

const BASE = 'https://platform.example.test'
const TOKEN = 'token-abc'
const UPLOAD_URL = `${BASE}/api/backend/enterprise/content/digital-assets/upload`

const SESSION: PlatformSession = {
  baseUrl: BASE,
  username: 'admin',
  userToken: TOKEN,
  hostToken: 'host-token',
  hostId: 1,
  hostName: '测试主机',
  siteName: '测试站点',
}

interface FakeAccount {
  invalidated: number
  session(): PlatformSession
  invalidateProfile(): Promise<void>
}

function fakeAccount(session: Partial<PlatformSession> = {}): FakeAccount {
  const account: FakeAccount = {
    invalidated: 0,
    session: () => ({ ...SESSION, ...session }),
    invalidateProfile: async () => { account.invalidated += 1 },
  }
  return account
}

function store(account: FakeAccount = fakeAccount()): PlatformAssetStore {
  return new PlatformAssetStore(account as unknown as AccountStore)
}

let dir = ''

async function sampleFile(name = 'clip.mp4'): Promise<string> {
  dir = await mkdtemp(join(tmpdir(), 'awbotdsh-platform-assets-'))
  const path = join(dir, name)
  await writeFile(path, new Uint8Array([0x67, 0x6c, 0x54, 0x46]))
  return path
}

afterEach(async () => {
  vi.unstubAllGlobals()
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = ''
})

describe('PlatformAssetStore.upload', () => {
  it('带用户令牌 POST multipart 到平台上传接口，并返回资产 id 与地址', async () => {
    const path = await sampleFile()
    let capturedUrl = ''
    let capturedAuth = ''
    let capturedBody: FormData | undefined
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      capturedUrl = input
      capturedAuth = new Headers(init?.headers).get('authorization') ?? ''
      capturedBody = init?.body as FormData
      return new Response(JSON.stringify({ code: 0, data: { id: 42, url: 'https://cdn.example.test/42.mp4' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    const result = await store().upload({ path })
    expect(result).toEqual({ id: 42, url: 'https://cdn.example.test/42.mp4' })
    expect(capturedUrl).toBe(UPLOAD_URL)
    expect(capturedAuth).toBe(`Bearer ${TOKEN}`)
    expect(capturedBody?.get('type')).toBe('video')
    expect(capturedBody?.get('file')).toBeInstanceOf(Blob)
  })

  it('413（Nginx HTML 无 message）给出可操作提示：说明 1GB 上限与 client_max_body_size 配置', async () => {
    const path = await sampleFile()
    const html = '<html><head><title>413 Request Entity Too Large</title></head><body><center><h1>413 Request Entity Too Large</h1></center><hr><center>nginx</center></body></html>'
    vi.stubGlobal('fetch', async () => new Response(html, { status: 413, headers: { 'content-type': 'text/html; charset=utf-8' } }))
    const error = await store().upload({ path }).then(() => undefined, (cause: unknown) => cause)
    expect(error).toBeInstanceOf(Error)
    const message = (error as Error).message
    expect(message).toContain('HTTP 413')
    expect(message).toContain('1GB')
    expect(message).toContain('client_max_body_size 1g')
    expect(message).toContain('/api/backend/enterprise/content/digital-assets/upload')
  })

  it('413（后端 JSON 带 message）同时包含平台原因与上限指引', async () => {
    const path = await sampleFile()
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ code: 413, message: '请求内容过大，请减少单次上传的文件数量后重试', data: null }), {
      status: 413,
      headers: { 'content-type': 'application/json' },
    }))
    const error = await store().upload({ path }).then(() => undefined, (cause: unknown) => cause)
    expect((error as Error).message).toContain('请求内容过大，请减少单次上传的文件数量后重试')
    expect((error as Error).message).toContain('HTTP 413')
    expect((error as Error).message).toContain('1GB')
  })

  it('401 时清除配对资料并提示重新绑定', async () => {
    const path = await sampleFile()
    const account = fakeAccount()
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ code: 401, message: 'expired' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    }))
    await expect(store(account).upload({ path })).rejects.toThrow(/重新完成设备绑定/)
    expect(account.invalidated).toBe(1)
  })

  it('其它非 2xx 优先展示平台 message，否则给出通用提示', async () => {
    const path = await sampleFile()
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ code: 500, message: 'OSS 未配置' }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    }))
    await expect(store().upload({ path })).rejects.toThrow('OSS 未配置')
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ code: 500, message: '' }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    }))
    await expect(store().upload({ path })).rejects.toThrow(/HTTP 500/)
  })

  it('未绑定平台或缺少令牌时给出可操作错误', async () => {
    const path = await sampleFile()
    await expect(store(fakeAccount({ baseUrl: '' })).upload({ path })).rejects.toThrow(/还没有绑定平台/)
    await expect(store(fakeAccount({ userToken: '' })).upload({ path })).rejects.toThrow(/平台登录已失效/)
  })
})
