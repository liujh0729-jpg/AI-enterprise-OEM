import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerHarnessRoutes } from '../src/api/harness-routes.ts'
import type { ApiContext } from '../src/api/http.ts'
import { DESKTOP_APPS } from '../src/harness/apps.ts'
import { HarnessService } from '../src/app/harness-service.ts'

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, body: Record<string, unknown>) => Promise<void>
type GetHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void>

/** 一次请求的响应：状态码与解析后的 JSON。 */
interface Reply {
  readonly status: number
  readonly body: Record<string, unknown>
}

/** 最小 ApiContext 替身：捕获注册的 handler，send 记录状态与请求体。 */
function capture (collectionsDir: () => string): { api: ApiContext; get: () => GetHandler; post: () => Handler; replies: Reply[] } {
  const gets = new Map<string, GetHandler>()
  const posts = new Map<string, Handler>()
  const replies: Reply[] = []
  const send = (_res: ServerResponse, status: number, body: unknown): void => {
    replies.push({ status, body: JSON.parse(JSON.stringify(body)) as Record<string, unknown> })
  }
  const harness = new HarnessService({ collectionsDir: collectionsDir() })
  const api = {
    ctx: {},
    service: { harness: () => harness },
    host: {},
    send,
    text: (value: unknown) => (typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''),
    readBody: async () => ({}),
    get: (action: string, handler: GetHandler) => { gets.set(action, handler) },
    post: () => undefined,
    postJson: (action: string, handler: Handler) => { posts.set(action, handler) },
    route: () => undefined,
    mount: () => undefined,
  } as unknown as ApiContext
  return {
    api,
    get: () => {
      const handler = gets.get('harness')
      if (handler === undefined) throw new Error('harness GET 未注册')
      return handler
    },
    post: () => {
      const handler = posts.get('harness')
      if (handler === undefined) throw new Error('harness POST 未注册')
      return handler
    },
    replies,
  }
}

const noRequest = {} as IncomingMessage
const noResponse = {} as ServerResponse
const urlOf = (query: string): URL => new URL(`/api/drama/harness${query}`, 'http://local')

/** 一份贴近真实的场景集合：一个场景、摄像头来源，外加未知字段。 */
function fixture (): Record<string, unknown> {
  return {
    name: 'live',
    current_scene: 'Main',
    current_program_scene: 'Main',
    scene_order: [{ name: 'Main' }],
    sources: [
      {
        name: 'Main',
        uuid: 'scene-main-uuid',
        id: 'scene',
        versioned_id: 'scene',
        settings: { items: [{ name: 'Webcam', source_uuid: 'webcam-uuid', visible: true, locked: false, id: 1 }], id_counter: 2 },
      },
      {
        name: 'Webcam',
        uuid: 'webcam-uuid',
        id: 'dshow_input',
        versioned_id: 'dshow_input',
        settings: { video_device_id: 'cam-1' },
        volume: 1,
        muted: false,
        filters: [{ name: 'Color Correction', id: 'color_filter_v2', enabled: true, settings: {} }],
      },
    ],
  }
}

describe('桌面软件 harness 路由', () => {
  let root = ''
  let collectionsDir = ''
  let harness: ReturnType<typeof capture>

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'harness-routes-'))
    collectionsDir = join(root, 'scenes')
    await mkdir(collectionsDir, { recursive: true })
    await writeFile(join(collectionsDir, 'live.json'), JSON.stringify(fixture()))
    harness = capture(() => collectionsDir)
    registerHarnessRoutes(harness.api)
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('apps：每项都有完整形状，且 id 与声明一致', async () => {
    await harness.get()(noRequest, noResponse, urlOf('?op=apps'))
    expect(harness.replies).toHaveLength(1)
    expect(harness.replies[0]?.status).toBe(200)
    const body = harness.replies[0]?.body as { apps: Array<Record<string, unknown>> }
    expect(body.apps.map(app => app.id)).toEqual(DESKTOP_APPS.map(app => app.id))
    for (const app of body.apps) {
      expect(typeof app.title).toBe('string')
      expect(typeof app.available).toBe('boolean')
      expect(typeof app.installHint).toBe('string')
    }
  })

  it('obs-collections：列出目录里的场景集合文件', async () => {
    await harness.get()(noRequest, noResponse, urlOf('?op=obs-collections'))
    const reply = harness.replies[0]
    expect(reply?.status).toBe(200)
    const body = reply?.body as { dir: string; collections: Array<{ file: string; modifiedAt: string }> }
    expect(body.dir).toBe(collectionsDir)
    expect(body.collections.map(item => item.file)).toEqual(['live.json'])
    expect(body.collections[0]?.modifiedAt).not.toBe('')
  })

  it('obs-scenes：读取场景与来源（滤镜名、可见性、音量、静音）', async () => {
    await harness.get()(noRequest, noResponse, urlOf('?op=obs-scenes&collection=live'))
    const reply = harness.replies[0]
    expect(reply?.status).toBe(200)
    expect(reply?.body).toEqual({
      scenes: [
        {
          name: 'Main',
          kind: 'scene',
          current: true,
          sources: [{ name: 'Webcam', filters: ['1 个滤镜'], visible: true, volume: 1, muted: false }],
        },
      ],
    })
  })

  it('obs-edit：执行一个修改并保存到文件', async () => {
    await harness.post()(noRequest, noResponse, urlOf(''), {
      op: 'obs-edit',
      collection: 'live.json',
      action: 'set-visible',
      source: 'Webcam',
      value: false,
    })
    const reply = harness.replies[0]
    expect(reply?.status).toBe(200)
    expect(reply?.body.saved).toBe(true)
    expect(String(reply?.body.description)).toContain('set-visible')
    const saved = JSON.parse(await readFile(join(collectionsDir, 'live.json'), 'utf8')) as { sources: Array<{ name: string; visible?: boolean }> }
    expect(saved.sources.find(source => source.name === 'Webcam')?.visible).toBe(false)
  })

  it('obs-edit：缺场景时返回 404 失败信封', async () => {
    await harness.post()(noRequest, noResponse, urlOf(''), {
      op: 'obs-edit',
      collection: 'live.json',
      action: 'set-current',
      scene: 'Ghost',
    })
    const reply = harness.replies[0]
    expect(reply?.status).toBe(404)
    expect(String((reply?.body.error as { message?: string } | undefined)?.message)).toContain('Ghost')
  })

  it('拒绝越出集合目录的文件名', async () => {
    for (const run of [
      async () => harness.get()(noRequest, noResponse, urlOf('?op=obs-scenes&collection=../secret.json')),
      async () => harness.post()(noRequest, noResponse, urlOf(''), { op: 'obs-edit', collection: '../secret.json', action: 'add-scene', scene: 'x' }),
    ]) {
      await run()
    }
    expect(harness.replies.map(reply => reply.status)).toEqual([400, 400])
    for (const reply of harness.replies) expect(reply.body).toMatchObject({ ok: false })
  })

  it('不存在的集合返回 404', async () => {
    await harness.get()(noRequest, noResponse, urlOf('?op=obs-scenes&collection=missing'))
    expect(harness.replies[0]?.status).toBe(404)
    expect(harness.replies[0]?.body).toMatchObject({ ok: false })
  })

  it('未知 op 返回 400', async () => {
    await harness.get()(noRequest, noResponse, urlOf('?op=nope'))
    expect(harness.replies[0]?.status).toBe(400)
    expect(harness.replies[0]?.body).toMatchObject({ ok: false })
  })
})

/** 类型守卫：WebRoute 的 handler 形状与本测试的替身一致。 */
const _routeShape: WebRoute['handler'] | undefined = undefined
void _routeShape
