import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WECHAT_MP_SECRET_REF, WechatMpClient, WechatMpError } from '../../src/awb-marketing/wechat.ts'
import { WechatPublishService, type WechatCredentialStore } from '../../src/daily/wechat-publish.ts'
import type { WordDoc } from '../../src/daily/word-types.ts'

const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

let dir = ''
const previousHome = process.env.DSH_HOME

function sampleDoc(withImage = false): WordDoc {
  return {
    id: 1,
    title: '公众号标题测试',
    blocks: [
      { id: 'b1', type: 'paragraph', style: 'normal', runs: [{ text: '第一段正文内容' }] },
      ...(withImage ? [{ id: 'img1', type: 'image' as const, mime: 'image/png', base64: TINY_PNG, width: 320 }] : []),
    ],
    page: { size: 'a4', marginTop: 72, marginRight: 72, marginBottom: 72, marginLeft: 72 },
    createdAt: '',
    updatedAt: '',
  }
}

function fakeStore(): { store: Map<string, string>; credentials: WechatCredentialStore } {
  const store = new Map<string, string>()
  return {
    store,
    credentials: {
      get: async name => store.get(name) ?? null,
      set: async (name, value) => { store.set(name, value) },
      remove: async (name) => { store.delete(name) },
    },
  }
}

function fakeClient(): {
  client: WechatMpClient
  accessToken: ReturnType<typeof vi.fn>
  uploadImage: ReturnType<typeof vi.fn>
  addDraft: ReturnType<typeof vi.fn>
  submitPublish: ReturnType<typeof vi.fn>
  publishStatus: ReturnType<typeof vi.fn>
} {
  const accessToken = vi.fn(async () => 'wx-token')
  const uploadImage = vi.fn(async () => 'thumb-auto')
  const addDraft = vi.fn(async () => 'media-1')
  const submitPublish = vi.fn(async () => 'publish-1')
  const publishStatus = vi.fn(async () => ({ status: 0, articleUrl: 'https://mp.weixin.qq.com/s/1' }))
  return {
    client: { accessToken, uploadImage, addDraft, submitPublish, publishStatus } as unknown as WechatMpClient,
    accessToken,
    uploadImage,
    addDraft,
    submitPublish,
    publishStatus,
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wechat-word-publish-'))
  process.env.DSH_HOME = dir
})

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(dir, { recursive: true, force: true })
})

describe('wechat publish service', () => {
  it('saves credentials without echoing the secret and tests the connection', async () => {
    const { store, credentials } = fakeStore()
    const fake = fakeClient()
    const service = new WechatPublishService(credentials, fake.client)
    expect((await service.status()).configured).toBe(false)
    const saved = await service.saveConfig({ appId: 'wx123', secret: 'wx-secret', author: '编辑' })
    expect(saved).toMatchObject({ configured: true, appId: 'wx123', secretConfigured: true, author: '编辑' })
    expect(store.get(WECHAT_MP_SECRET_REF)).toBe('wx-secret')
    expect(JSON.stringify(saved)).not.toContain('wx-secret')
    await expect(service.test()).resolves.toMatchObject({ ok: true })
    expect(fake.accessToken).toHaveBeenCalledWith('wx123', 'wx-secret')
  })

  it('creates a draft with an uploaded document cover and submits publishing', async () => {
    const { credentials } = fakeStore()
    const fake = fakeClient()
    const service = new WechatPublishService(credentials, fake.client)
    await service.saveConfig({ appId: 'wx123', secret: 'wx-secret', author: '作者' })
    const result = await service.publish({ doc: sampleDoc(true), title: '发布标题' })
    expect(result).toMatchObject({
      platform: 'weixin',
      status: 'SUCCESS',
      method: 'api',
      publishedUrl: 'https://mp.weixin.qq.com/s/1',
    })
    expect(fake.uploadImage).toHaveBeenCalledWith('wx-token', expect.any(Uint8Array), 'cover.png', 'image/png')
    expect(fake.addDraft).toHaveBeenCalledWith('wx-token', expect.objectContaining({
      title: '发布标题',
      author: '作者',
      digest: expect.stringContaining('第一段正文内容') as string,
      thumbMediaId: 'thumb-auto',
      content: expect.stringContaining('<p>第一段正文内容</p>') as string,
    }))
    expect(fake.submitPublish).toHaveBeenCalledWith('wx-token', 'media-1')
    expect(result.note).toContain('发布成功')
  })

  it('uploads cover material as multipart and reads publish status', async () => {
    const calls: Array<{ url: string; body: unknown; contentType: string }> = []
    const fetchImpl = vi.fn(async (input: URL | string, init?: RequestInit) => {
      const url = String(input)
      const headers = init?.headers as Record<string, string> | undefined
      calls.push({ url, body: init?.body, contentType: headers?.['content-type'] || '' })
      const payload = url.includes('/material/add_material')
        ? { media_id: 'thumb-9' }
        : { publish_status: 0, article_detail: { item: [{ article_url: 'https://mp.weixin.qq.com/s/x' }] } }
      return {
        status: 200,
        ok: true,
        headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? 'application/json' : null },
        text: async () => JSON.stringify(payload),
      } as unknown as Response
    })
    const client = new WechatMpClient({ fetchImpl: fetchImpl as typeof fetch })
    const mediaId = await client.uploadImage('tok', new Uint8Array([1, 2, 3]), 'cover.png', 'image/png')
    expect(mediaId).toBe('thumb-9')
    expect(calls[0]).toMatchObject({ contentType: expect.stringContaining('multipart/form-data; boundary=') as string })
    const body = calls[0]?.body
    expect(body).toBeInstanceOf(Uint8Array)
    const text = new TextDecoder().decode(body as Uint8Array)
    expect(text).toContain('name="media"; filename="cover.png"')
    expect(text).toContain('Content-Type: image/png')
    await expect(client.publishStatus('tok', 'pub-1')).resolves.toEqual({
      status: 0,
      articleUrl: 'https://mp.weixin.qq.com/s/x',
    })
  })

  it('keeps the created draft as FILLED when the account cannot publish via API', async () => {
    const { credentials } = fakeStore()
    const fake = fakeClient()
    const service = new WechatPublishService(credentials, fake.client)
    await service.saveConfig({ appId: 'wx123', secret: 'wx-secret', thumbMediaId: 'thumb-1' })
    fake.submitPublish.mockRejectedValueOnce(new WechatMpError('WECHAT_48001', '发布文章失败：api unauthorized', '公众号没有该接口权限'))
    const result = await service.publish({ doc: sampleDoc(), title: '发布标题' })
    expect(result).toMatchObject({ platform: 'weixin', status: 'FILLED', method: 'api' })
    expect(result.note).toContain('草稿已创建')
    expect(result.note).toContain('手动发布')
    expect(fake.uploadImage).not.toHaveBeenCalled()
  })
})
