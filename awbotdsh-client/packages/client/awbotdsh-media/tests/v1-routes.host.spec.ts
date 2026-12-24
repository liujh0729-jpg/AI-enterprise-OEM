/**
 * `/api/creation/v1` 只读资源适配的边界测试。
 *
 * 断言三件事：新前缀按契约返回 `{ data }` 与统一错误包络、失败语义（400/403/404）
 * 明确且不泄漏本机绝对路径、旧 `/api/drama` 的既有响应形状完全不变。
 */
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { contractError, ERROR_CODES } from '../src/contract/errors.js'
import { isApiErrorBody, isApiErrorCode } from '../src/contract/http.js'
import type { ModelCatalogPayload } from '../src/models/model-catalog.js'
import { registerRoutes } from '../src/routes.js'
import { CreationService } from '../src/service.js'

type DramaHandler = WebRoute['handler']
type DramaPeer = Parameters<DramaHandler>[2]

interface DramaRoute {
  kind: string
  path: string
  auth?: string
  handler: DramaHandler
}

function request(method: string, url: string, headers: IncomingHttpHeaders = {}): IncomingMessage {
  return Object.assign(Readable.from([]), { method, url, headers }) as IncomingMessage
}

function peer(kind = 'owner'): DramaPeer {
  return { principal: { kind } } as DramaPeer
}

function reply(options: { headersSent?: boolean } = {}): {
  res: ServerResponse
  status: () => number
  body: () => string
  destroy: ReturnType<typeof vi.fn>
} {
  let status = 0
  let body = ''
  const destroy = vi.fn()
  const res = {
    headersSent: options.headersSent ?? false,
    writeHead(code: number) {
      status = code
      return this
    },
    end(chunk?: string) {
      body += chunk ?? ''
      return this
    },
    destroy,
  } as unknown as ServerResponse
  return { res, status: () => status, body: () => body, destroy }
}

/**
 * 流式响应桩：记录头与已写帧，`close` 事件由测试显式触发以模拟客户端断连。
 * 与 `reply()` 的区别是要能 `on/off`（SSE 的断连清理）并逐段 `write`。
 */
function streamReply(): {
  res: ServerResponse
  status: () => number
  headers: () => Record<string, string>
  body: () => string
  ended: () => boolean
  emitClose: () => void
} {
  const emitter = new EventEmitter()
  const state = { status: 0, headers: {} as Record<string, string>, body: '', ended: false }
  const res = {
    headersSent: false,
    get writableEnded(): boolean { return state.ended },
    writeHead(code: number, headers: Record<string, string> = {}) {
      state.status = code
      state.headers = headers
      return this
    },
    write(chunk: string) {
      state.body += chunk
      return true
    },
    end(chunk?: string) {
      if (chunk !== undefined) state.body += chunk
      state.ended = true
      return this
    },
    destroy() { state.ended = true },
    on(event: string, listener: () => void) { emitter.on(event, listener); return res },
    off(event: string, listener: () => void) { emitter.off(event, listener); return res },
  }
  return {
    res: res as unknown as ServerResponse,
    status: () => state.status,
    headers: () => state.headers,
    body: () => state.body,
    ended: () => state.ended,
    emitClose: () => { emitter.emit('close') },
  }
}

/** 取已写 SSE 帧里的全部事件名，按写出顺序。 */
function eventNames(body: string): string[] {
  return [...body.matchAll(/^event: (.+)$/gm)].map(match => match[1] ?? '')
}

/** 取最后一帧 `data:` 载荷。 */
function lastEventData(body: string): Record<string, unknown> {
  const frames = [...body.matchAll(/^data: (.*)$/gm)]
  const last = frames[frames.length - 1]
  if (last === undefined) throw new Error('没有 data 帧')
  return JSON.parse(last[1] ?? '{}') as Record<string, unknown>
}

/** 事件日志每行是 JSON 文本；`JSON.parse` 返回 `any`，这里收窄成帧头用到的字段。 */
function eventHeader(line: string): { readonly id?: string; readonly name?: string } {
  return JSON.parse(line) as { readonly id?: string; readonly name?: string }
}

/** 用 Composition Root 原型造桩，只装配本次要验证的服务方法。 */
function harness(setup: (service: CreationService) => void): { v1: DramaRoute; legacy: DramaRoute; service: CreationService } {
  const ctx = new Context()
  const routes: DramaRoute[] = []
  ctx.provide('webServer', {
    register(route: DramaRoute) {
      routes.push(route)
      return () => {}
    },
  } as never)
  const service = Object.create(CreationService.prototype) as CreationService
  setup(service)
  registerRoutes(ctx, service)
  const v1 = routes.find(route => route.path === '/api/creation/v1')
  const legacy = routes.find(route => route.path === '/api/drama')
  if (v1 === undefined) throw new Error('/api/creation/v1 route is missing')
  if (legacy === undefined) throw new Error('/api/drama route is missing')
  return { v1, legacy, service }
}

const CATALOG: ModelCatalogPayload = {
  channels: [{ id: 'host', name: '宿主', modelCount: 1 }],
  models: [{
    id: 'host|seedream-4.0',
    modelId: 'seedream-4.0',
    ref: { provider: 'host', model: 'seedream-4.0' },
    name: 'Seedream 4.0',
    provider: 'host',
    channel: '宿主',
    inputModalities: [],
    capabilities: ['image'],
    capabilityBasis: ['model-id'],
    source: 'host',
  }],
  categories: [{ kind: 'image', label: '图片', modelIds: ['host|seedream-4.0'] }],
  modelDefaults: {
    global: {} as ModelCatalogPayload['modelDefaults']['global'],
    creation: {} as ModelCatalogPayload['modelDefaults']['creation'],
  },
  resolutionOptions: {
    image: [{ id: '1K', label: '1K', source: 'default', pixels: 1024 }],
    video: [{ id: '720p', label: '720p', source: 'default' }],
  },
  imageSizeOptions: [{ id: '1K', label: '1K', source: 'default', pixels: 1024 }],
  qualityOptions: [{ id: 'high', label: '高清', source: 'default' }],
  optionSource: 'default',
  pickers: { image: [], video: [], audio: [], music: [], asr: [], vision: [], embedding: [], enhance: [], threeD: [] },
  textModels: [],
  textSelection: null,
}

describe('creation v1 project resources', () => {
  it('pages project summaries through the new prefix only', async () => {
    const projects = vi.fn(async () => [
      { id: 'prj-a', title: 'A' },
      { id: 'prj-b', title: 'B' },
      { id: 'prj-c', title: 'C' },
    ])
    const { v1 } = harness((service) => { service.projects = projects })
    expect(v1.kind).toBe('prefix')
    expect(v1.auth).toBe('required')

    const first = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects?limit=2'), first.res, peer())
    expect(first.status()).toBe(200)
    expect(JSON.parse(first.body())).toEqual({
      data: { items: [{ id: 'prj-a', title: 'A' }, { id: 'prj-b', title: 'B' }], nextCursor: '2' },
    })

    const second = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects?limit=2&cursor=2'), second.res, peer())
    expect(JSON.parse(second.body())).toEqual({ data: { items: [{ id: 'prj-c', title: 'C' }], nextCursor: null } })

    // 末尾斜杠仍表示列表，且默认分页有界。
    const trailing = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects/'), trailing.res, peer())
    const trailingBody = JSON.parse(trailing.body()) as { data: { items: unknown[]; nextCursor: string | null } }
    expect(trailing.status()).toBe(200)
    expect(trailingBody.data.items).toHaveLength(3)
    expect(trailingBody.data.nextCursor).toBeNull()

    // HEAD 与 GET 共用同一条只读路径。
    const head = reply()
    await v1.handler(request('HEAD', '/api/creation/v1/projects'), head.res, peer())
    expect(head.status()).toBe(200)
  })

  it('returns detail, canvas and path-free assets for one project', async () => {
    const projectDetail = vi.fn(async () => ({
      project: { id: 'prj-a', title: 'A' },
      detail: { sourceFile: 'source.txt' },
      canvas: { n1: { x: 1, y: 2 } },
      configs: { n1: { frame: { ratio: '16:9' } } },
      jobs: [{ id: 'job_1' }],
      media: { available: true, detail: 'C:\\host\\bin' },
    }))
    const canvasOf = vi.fn(async () => ({ projectId: 'prj-a', positions: { n1: { x: 1, y: 2 } } }))
    const assetsOf = vi.fn(async () => ({
      project: { id: 'prj-a' },
      root: 'C:\\work\\prj-a',
      text: {
        source: { relative: 'source.txt', path: 'C:\\work\\prj-a\\source.txt' },
        stories: [{ episode: 1, relative: 'ep001/story.txt', path: 'C:\\work\\prj-a\\ep001\\story.txt' }],
        scripts: [{ episode: 1, script: { relative: 'ep001/script.txt', path: 'C:\\work\\prj-a\\ep001\\script.txt' }, markdown: {} }],
        subtitles: 'not-an-array',
      },
      media: {
        portraits: [{ name: '阿青', relative: 'characters/a.png', path: 'C:\\work\\prj-a\\characters\\a.png', width: 1024 }],
        // 自由结构容错：非对象行、缺 relative 的行走不到响应里。
        frames: ['not-a-row', null, [], { episode: 1, beat: 1, relative: 'ep001/frame-1.png', path: 'C:\\work\\prj-a\\ep001\\frame-1.png' }],
        audios: [{ episode: 1, beat: 2 }],
      },
      library: 'ignored',
    }))
    const { v1, service } = harness((service) => {
      service.projectDetail = projectDetail
      service.canvasOf = canvasOf
      service.assetsOf = assetsOf
    })

    const detail = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects/prj-a'), detail.res, peer())
    const detailBody = JSON.parse(detail.body()) as { data: Record<string, unknown> }
    expect(detail.status()).toBe(200)
    expect(Object.keys(detailBody.data).sort()).toEqual(['canvas', 'configs', 'jobs', 'project'])
    expect(projectDetail).toHaveBeenCalledWith('prj-a')

    const canvas = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects/prj-a/canvas'), canvas.res, peer())
    expect(JSON.parse(canvas.body())).toEqual({ data: { projectId: 'prj-a', positions: { n1: { x: 1, y: 2 } } } })

    const assets = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects/prj-a/assets?limit=2'), assets.res, peer())
    expect(assets.status()).toBe(200)
    const assetsBody = JSON.parse(assets.body()) as {
      data: { projectId: string; items: Array<Record<string, unknown>>; nextCursor: string | null }
    }
    expect(assetsBody.data.projectId).toBe('prj-a')
    expect(assetsBody.data.items).toHaveLength(2)
    expect(assetsBody.data.nextCursor).toBe('2')
    expect(assetsBody.data.items[0]).toEqual({
      kind: 'source',
      relative: 'source.txt',
      url: '/drama-media/prj-a/source.txt',
    })
    // 既不返回项目根目录，也不含任何本机绝对路径。
    expect(assets.body()).not.toContain('C:\\\\work')
    expect(assets.body()).not.toContain('"root"')
    expect(assets.body()).not.toContain('"path"')

    // 素材分组本身不是对象时按空清单回答，而不是抛错。
    service.assetsOf = vi.fn(async () => ({ text: 'oops', media: [] }))
    const empty = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects/prj-a/assets'), empty.res, peer())
    expect(JSON.parse(empty.body())).toEqual({ data: { projectId: 'prj-a', items: [], nextCursor: null } })
  })

  it('pages artifact groups and members through the read-only artifacts resource', async () => {
    const artifactsOf = vi.fn(async () => ({
      project: { id: 'prj-a' },
      bySlot: {
        video: [
          { artifactId: 'a2', kind: 'video', groupId: 'g1', slot: 'video', primary: false, version: 1, mime: 'video/mp4', bytes: 10, relative: 'artifacts/files/a2-v1.mp4', url: '/drama-media/prj-a/artifacts/files/a2-v1.mp4', createdAt: '2026-01-02T00:00:00.000Z' },
          { artifactId: 'a3', kind: 'video', groupId: 'g1', slot: 'video', primary: true, version: 2, mime: 'video/mp4', bytes: 20, width: 1920, height: 1080, durationMs: 3200, relative: 'artifacts/files/a3-v2.mp4', url: '/drama-media/prj-a/artifacts/files/a3-v2.mp4', createdAt: '2026-01-03T00:00:00.000Z' },
        ],
        firstFrame: [{ artifactId: 'a1', kind: 'image', primary: false, version: 1, mime: 'image/png', bytes: 5, relative: 'artifacts/files/a1-v1.png', createdAt: '2026-01-01T00:00:00.000Z' }],
        // 未知槽位与畸形行按可空处理。
        mystery: ['not-a-row', { artifactId: '', relative: 'x.png' }],
      },
      ungrouped: [{ artifactId: 'a1', kind: 'image', primary: false, version: 1, mime: 'image/png', bytes: 5, relative: 'artifacts/files/a1-v1.png' }],
      groups: [
        { groupId: 'g1', slot: 'video', artifactIds: ['a2', 'a3'], primaryArtifactId: 'a3' },
        { groupId: '', slot: 'video', artifactIds: [] },
      ],
      bindings: [{ key: 'b1:video', groupId: 'g1', primaryArtifactId: 'a3', relative: 'artifacts/files/a3-v2.mp4', url: '/drama-media/prj-a/artifacts/files/a3-v2.mp4' }],
    }))
    const { v1, service } = harness((service) => { service.artifactsOf = artifactsOf })

    const first = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects/prj-a/artifacts?limit=2'), first.res, peer())
    expect(first.status()).toBe(200)
    const firstBody = JSON.parse(first.body()) as {
      data: Record<string, unknown> & { items: Array<Record<string, unknown>>; nextCursor: string | null }
    }
    expect(artifactsOf).toHaveBeenCalledWith('prj-a')
    // 扁平行按创建时间倒序、按 artifactId 去重；同一产物同时出现在槽位与未分组时只算一次。
    expect(firstBody.data.items.map(row => row.artifactId)).toEqual(['a3', 'a2'])
    expect(firstBody.data.nextCursor).toBe('2')
    expect(firstBody.data.groups).toEqual([{ groupId: 'g1', slot: 'video', artifactIds: ['a2', 'a3'], primaryArtifactId: 'a3' }])
    const bySlot = firstBody.data.bySlot as Record<string, Array<Record<string, unknown>>>
    expect(Object.keys(bySlot).sort()).toEqual(['firstFrame', 'mystery', 'video'])
    expect(bySlot.mystery).toEqual([])
    // 缺 url 的行按相对路径补同源地址；只输出项目相对路径。
    expect(bySlot.firstFrame?.[0]).toMatchObject({ artifactId: 'a1', url: '/drama-media/prj-a/artifacts/files/a1-v1.png' })
    expect(first.body()).not.toContain('"path"')

    const second = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects/prj-a/artifacts?limit=2&cursor=2'), second.res, peer())
    expect(JSON.parse(second.body())).toMatchObject({ data: { items: [{ artifactId: 'a1' }], nextCursor: null } })

    // 空视图：没有产物时是明确的空页，而不是错误。
    service.artifactsOf = vi.fn(async () => ({}))
    const empty = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects/prj-a/artifacts'), empty.res, peer())
    expect(JSON.parse(empty.body())).toMatchObject({
      data: { projectId: 'prj-a', groups: [], bySlot: {}, ungrouped: [], bindings: [], items: [], nextCursor: null },
    })

    // 项目不存在：结构化缺失信号映射 404，错误文案脱敏。
    service.artifactsOf = vi.fn(async () => {
      throw new Error("项目 prj-a 不存在：ENOENT: no such file or directory, open 'C:\\work\\prj-a\\project.json'")
    })
    const missing = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects/prj-a/artifacts'), missing.res, peer())
    expect(missing.status()).toBe(404)
    expect(JSON.parse(missing.body())).toMatchObject({ error: { code: 'NOT_FOUND' } })
    expect(missing.body()).not.toContain('C:')

    // 非法游标是请求侧 400，且在读取产物之前就失败。
    const calls = (service.artifactsOf as ReturnType<typeof vi.fn>).mock.calls.length
    const badCursor = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects/prj-a/artifacts?cursor=-1'), badCursor.res, peer())
    expect(badCursor.status()).toBe(400)
    expect((service.artifactsOf as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls)
  })


  it('serves the host model catalog with ModelRef shapes', async () => {
    const capabilityCatalog = vi.fn(async () => CATALOG)
    const { v1 } = harness((service) => { service.capabilityCatalog = capabilityCatalog })
    const models = reply()
    await v1.handler(request('GET', '/api/creation/v1/models'), models.res, peer())
    expect(models.status()).toBe(200)
    expect(JSON.parse(models.body())).toEqual({
      data: {
        items: [{
          ref: { provider: 'host', model: 'seedream-4.0' },
          id: 'host|seedream-4.0',
          name: 'Seedream 4.0',
          channel: '宿主',
          capabilities: ['image'],
        }],
        nextCursor: null,
      },
    })
  })

  it('keeps an unavailable catalog readable with a warning', async () => {
    const capabilityCatalog = vi.fn(async () => ({ ...CATALOG, models: [], error: '未发现可用模型' }))
    const { v1 } = harness((service) => { service.capabilityCatalog = capabilityCatalog })
    const models = reply()
    await v1.handler(request('GET', '/api/creation/v1/models'), models.res, peer())
    expect(models.status()).toBe(200)
    expect(JSON.parse(models.body())).toEqual({
      data: { items: [], nextCursor: null, warning: '未发现可用模型' },
    })
  })

  it('answers job summaries from explicit metadata and reports unknown jobs as 404', async () => {
    const job = {
      id: 'job_1',
      kind: 'drama',
      label: '[prj-a] 一键生产',
      status: 'running',
      detail: 'C:\\work\\prj-a\\export\\README.md',
      startedAt: '2026-01-01T00:00:00.000Z',
    }
    // 已登记：service.status 把显式 projectId 附在任务投影上。
    const status = vi.fn(() => ({ job: { ...job, projectId: 'prj-a', projectIdKnown: true } }))
    const { v1, service } = harness((service) => { service.status = status })
    const found = reply()
    await v1.handler(request('GET', '/api/creation/v1/jobs/job_1'), found.res, peer())
    expect(found.status()).toBe(200)
    expect(JSON.parse(found.body())).toEqual({
      data: {
        id: 'job_1',
        projectId: 'prj-a',
        projectIdKnown: true,
        label: '[prj-a] 一键生产',
        status: 'running',
        progress: '',
        detail: '<path>',
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: null,
      },
    })
    expect(status).toHaveBeenCalledWith(undefined, 'job_1')

    // 没有登记（旧任务或重启）：projectId 为空并显式 unknown，标签不参与反解。
    service.status = vi.fn(() => ({ job }))
    const legacy = reply()
    await v1.handler(request('GET', '/api/creation/v1/jobs/job_1'), legacy.res, peer())
    expect(legacy.status()).toBe(200)
    expect(JSON.parse(legacy.body())).toMatchObject({
      data: { id: 'job_1', projectId: '', projectIdKnown: false },
    })

    // 任务注册表未加载（job: null）与注册表里没有该 id（job undefined）都按 404 回答。
    for (const result of [{ job: null }, {}]) {
      service.status = vi.fn(() => result)
      const missing = reply()
      await v1.handler(request('GET', '/api/creation/v1/jobs/job_missing'), missing.res, peer())
      expect(missing.status()).toBe(404)
      expect(JSON.parse(missing.body())).toMatchObject({
        error: { code: 'NOT_FOUND', message: '任务 job_missing 不存在', retryable: false },
      })
    }
  })
})

describe('creation v1 error envelope', () => {
  it('denies non-owner peers with a 403 contract error', async () => {
    const { v1 } = harness(() => {})
    for (const admitted of [undefined, peer('guest')]) {
      const denied = reply()
      await v1.handler(request('GET', '/api/creation/v1/projects'), denied.res, admitted)
      expect(denied.status()).toBe(403)
      expect(JSON.parse(denied.body())).toEqual({
        error: {
          code: 'FORBIDDEN',
          message: '仅宿主所有者可访问创作资源',
          requestId: expect.any(String) as string,
          retryable: false,
        },
      })
    }
  })

  it('echoes x-request-id and mints one when absent', async () => {
    const { v1 } = harness(() => {})
    const echoed = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects', { 'x-request-id': 'req-9' }), echoed.res, peer('guest'))
    expect((JSON.parse(echoed.body()) as { error: { requestId: string } }).error.requestId).toBe('req-9')

    const fromArray = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects', { 'x-request-id': ['a', 'b'] }), fromArray.res, peer('guest'))
    const arrayId = (JSON.parse(fromArray.body()) as { error: { requestId: string } }).error.requestId
    expect(arrayId).not.toBe('a')
    expect(arrayId.length).toBeGreaterThan(0)

    const blank = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects', { 'x-request-id': '   ' }), blank.res, peer('guest'))
    const blankId = (JSON.parse(blank.body()) as { error: { requestId: string } }).error.requestId
    expect(blankId.trim()).not.toBe('')
  })

  it('reports invalid ids and cursors as 400', async () => {
    const { v1 } = harness(() => {})

    const badId = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects/%3Cx%3E'), badId.res, peer())
    expect(badId.status()).toBe(400)
    expect(JSON.parse(badId.body())).toMatchObject({ error: { code: 'INVALID_ID', message: '资源 id 不合法' } })

    const badJobId = reply()
    await v1.handler(request('GET', '/api/creation/v1/jobs/%3Cx'), badJobId.res, peer())
    expect(badJobId.status()).toBe(400)
    expect(JSON.parse(badJobId.body())).toMatchObject({ error: { code: 'INVALID_ID' } })

    for (const cursor of ['abc', '-1']) {
      const badCursor = reply()
      await v1.handler(request('GET', `/api/creation/v1/projects?cursor=${cursor}`), badCursor.res, peer())
      expect(badCursor.status()).toBe(400)
      expect(JSON.parse(badCursor.body())).toMatchObject({
        error: { code: 'INVALID_REQUEST', message: 'cursor 必须是非负整数偏移' },
      })
    }
  })

  it('maps missing resources to 404 without leaking local paths', async () => {
    const projectDetail = vi.fn(async () => {
      throw new Error("项目 prj-a 不存在：ENOENT: no such file or directory, open 'C:\\work\\prj-a\\project.json'")
    })
    const { v1, service } = harness((service) => { service.projectDetail = projectDetail })
    const missing = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects/prj-a'), missing.res, peer())
    expect(missing.status()).toBe(404)
    const missingError = (JSON.parse(missing.body()) as { error: { code: string; message: string } }).error
    expect(missingError.code).toBe('NOT_FOUND')
    expect(missingError.message).toContain('不存在')
    expect(missingError.message).toContain('<path>')
    expect(missingError.message).not.toContain('work')

    // 服务层直接抛契约错误时保留它的码，404 语义不降级成 400；
    // requestId 始终由边界按本次请求盖章（回显 x-request-id）。
    service.canvasOf = vi.fn(async () => {
      throw contractError({ code: 'NOT_FOUND', message: '画布不存在', requestId: 'req-local' })
    })
    const contractMiss = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects/prj-a/canvas', { 'x-request-id': 'req-echoed' }), contractMiss.res, peer())
    expect(contractMiss.status()).toBe(404)
    expect(JSON.parse(contractMiss.body())).toMatchObject({
      error: { code: 'NOT_FOUND', message: '画布不存在', requestId: 'req-echoed' },
    })

    // 404 不靠中文文案：只有「不存在」字样、没有结构化缺失信号时仍是请求侧 400。
    service.assetsOf = vi.fn(async () => { throw new Error('项目 prj-a 不存在') })
    const textOnly = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects/prj-a/assets'), textOnly.res, peer())
    expect(textOnly.status()).toBe(400)
    expect(JSON.parse(textOnly.body())).toMatchObject({
      error: { code: 'INVALID_REQUEST', message: '项目 prj-a 不存在' },
    })

    // 结构化 errno 码（不依赖文案）同样映射 404。
    service.canvasOf = vi.fn(async () => {
      throw Object.assign(new Error('读取失败'), { code: 'ENOENT' })
    })
    const errnoMiss = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects/prj-a/canvas'), errnoMiss.res, peer())
    expect(errnoMiss.status()).toBe(404)
    expect(JSON.parse(errnoMiss.body())).toMatchObject({ error: { code: 'NOT_FOUND' } })
  })

  it('keeps one UPPER error-code vocabulary for the v1 envelope', () => {
    for (const code of ERROR_CODES) {
      expect(code).toMatch(/^[A-Z][A-Z_]*$/u)
      expect(isApiErrorCode(code)).toBe(true)
      expect(isApiErrorCode(code.toLowerCase())).toBe(false)
    }
    // 小写同义词表已删除：旧 ApiErrorCode 里的小写码不再被接受。
    for (const legacy of ['bad_request', 'not_found', 'conflict', 'internal']) {
      expect(isApiErrorCode(legacy)).toBe(false)
    }
    expect(isApiErrorCode('FORBIDDEN')).toBe(true)
    expect(isApiErrorBody({ error: { code: 'NOT_FOUND', message: 'x', requestId: 'r', retryable: false } })).toBe(true)
    expect(isApiErrorBody({ error: { code: 'not_found', message: 'x', requestId: 'r', retryable: false } })).toBe(false)
  })

  it('answers other service failures as 400 and scrubs posix paths', async () => {
    const canvasOf = vi.fn(async () => { throw new Error('无法读取 /var/data/prj-a/canvas.json') })
    const { v1, service } = harness((service) => { service.canvasOf = canvasOf })
    const failed = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects/prj-a/canvas'), failed.res, peer())
    expect(failed.status()).toBe(400)
    expect(JSON.parse(failed.body())).toMatchObject({
      error: { code: 'INVALID_REQUEST', message: '无法读取 <path>' },
    })

    // 非 Error 抛出也要变成可读的契约错误，而不是 500 或 HTML。
    service.projects = vi.fn(async () => { throw 'boom' })
    const thrownString = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects'), thrownString.res, peer())
    expect(thrownString.status()).toBe(400)
    expect(JSON.parse(thrownString.body())).toMatchObject({ error: { code: 'INVALID_REQUEST', message: 'boom' } })
  })

  it('separates unknown paths, unsupported methods and already-sent responses', async () => {
    const projects = vi.fn(async () => { throw new Error('不应被调用') })
    const { v1 } = harness((service) => { service.projects = projects })

    for (const path of ['', '/api/creation/v1', '/api/creation/v1/unknown', '/api/creation/v1/projects/prj-a/other']) {
      const unknown = reply()
      await v1.handler(request('GET', path), unknown.res, peer())
      expect(unknown.status()).toBe(404)
      expect(JSON.parse(unknown.body())).toMatchObject({ error: { code: 'NOT_FOUND', message: '接口不存在' } })
    }

    const post = reply()
    await v1.handler(request('POST', '/api/creation/v1/models'), post.res, peer())
    expect(post.status()).toBe(405)
    expect(JSON.parse(post.body())).toMatchObject({
      error: { code: 'INVALID_REQUEST', message: '该资源不支持此方法' },
    })

    const sent = reply({ headersSent: true })
    await v1.handler(request('GET', '/api/creation/v1/projects'), sent.res, peer())
    expect(sent.status()).toBe(0)
    expect(sent.destroy).toHaveBeenCalledTimes(1)
    expect(projects).toHaveBeenCalledTimes(1)
  })
})

describe('legacy /api/drama compatibility', () => {
  it('keeps the legacy action responses and envelope unchanged', async () => {
    const payload = { providers: [], defaultSelection: null, selected: null }
    const modelCatalog = vi.fn(async () => payload)
    const { legacy } = harness((service) => { service.modelCatalog = modelCatalog })

    const models = reply()
    await legacy.handler(request('GET', '/api/drama/models'), models.res, peer())
    expect(models.status()).toBe(200)
    // 旧前缀不套 `{ data }`，字段原样返回。
    expect(JSON.parse(models.body())).toEqual(payload)
    expect(modelCatalog).toHaveBeenCalledTimes(1)

    const unknown = reply()
    await legacy.handler(request('GET', '/api/drama/creation-v1-only'), unknown.res, peer())
    expect(unknown.status()).toBe(404)
    // 旧错误体仍是 `{ error: string }`。
    expect(JSON.parse(unknown.body())).toEqual({ error: '接口不存在' })
  })
})

/**
 * SSE 传输：`GET /jobs/{id}/events` 每 1s 在服务端读一次 `service.status`，
 * 先写事件日志再发帧，终态发出后关闭，未知任务 404，断连后不再写帧。
 * 事件名只用契约内的 `job.queued` / `job.started` / `job.progressed` 与终态过去式。
 */
describe('creation v1 job events stream', () => {
  let home: string

  beforeEach(() => {
    vi.useFakeTimers()
    home = mkdtempSync(join(tmpdir(), 'dsh-media-events-'))
    process.env.DSH_HOME = home
  })
  afterEach(() => {
    vi.useRealTimers()
    rmSync(home, { recursive: true, force: true })
    delete process.env.DSH_HOME
  })

  /** 事件日志文件里的行数；用于断言「终态只落盘一次」。 */
  function eventLogLines(jobId: string): string[] {
    return readFileSync(join(home, 'awbotdsh-media', 'jobs', 'events', `${jobId}.jsonl`), 'utf8')
      .split('\n')
      .filter(Boolean)
  }

  it('writes SSE headers, persists job.progressed first, then job.succeeded and closes', async () => {
    let job: Record<string, unknown> = { id: 'job_1', status: 'running', progress: '1/2 生成故事', detail: '' }
    const status = vi.fn(() => ({ job }))
    const { v1 } = harness((service) => { service.status = status })
    const stream = streamReply()

    await v1.handler(request('GET', '/api/creation/v1/jobs/job_1/events', { 'x-request-id': 'req-sse' }), stream.res, peer())
    expect(stream.status()).toBe(200)
    expect(stream.headers()['content-type']).toBe('text/event-stream; charset=utf-8')
    expect(stream.headers()['cache-control']).toContain('no-cache')
    expect(stream.headers()['x-request-id']).toBe('req-sse')
    expect(eventNames(stream.body())).toEqual(['job.progressed'])
    expect(lastEventData(stream.body())).toEqual({ jobId: 'job_1', status: 'running', progress: '1/2 生成故事' })
    expect(stream.ended()).toBe(false)
    // 先落盘再发送：首帧已在日志里拿到 id 1，帧里带同一个 id。
    expect(eventLogLines('job_1').map(line => eventHeader(line).id)).toEqual(['1'])
    expect(stream.body()).toContain('id: 1\n')

    // 服务端按 1s 重新读取既有状态；浏览器侧没有任何轮询。
    job = { id: 'job_1', status: 'completed', progress: '', detail: '' }
    await vi.advanceTimersByTimeAsync(1000)
    expect(status).toHaveBeenCalledTimes(2)
    expect(eventNames(stream.body())).toEqual(['job.progressed', 'job.succeeded'])
    expect(lastEventData(stream.body())).toEqual({ jobId: 'job_1', status: 'succeeded', progress: '' })
    expect(stream.ended()).toBe(true)
    // 终态只落盘一次，且帧 id 单调递增。
    expect(eventLogLines('job_1').map(line => eventHeader(line).name)).toEqual([
      'job.progressed',
      'job.succeeded',
    ])
    expect(eventLogLines('job_1').map(line => eventHeader(line).id)).toEqual(['1', '2'])

    // 终态后不再有帧。
    const frames = eventNames(stream.body()).length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(eventNames(stream.body())).toHaveLength(frames)
  })

  it('closes immediately for an already terminal job and summarises its error', async () => {
    for (const [hostStatus, name] of [['failed', 'job.failed'], ['killed', 'job.cancelled']] as const) {
      const jobId = `job_${hostStatus}`
      const { v1 } = harness((service) => {
        service.status = vi.fn(() => ({ job: { id: jobId, status: hostStatus, progress: '', detail: '/work/prj-a/out.log' } }))
      })
      const stream = streamReply()
      await v1.handler(request('GET', `/api/creation/v1/jobs/${jobId}/events`), stream.res, peer())
      expect(eventNames(stream.body())).toEqual([name])
      expect(stream.ended()).toBe(true)
      const data = lastEventData(stream.body())
      expect(data.status).toBe(hostStatus === 'failed' ? 'failed' : 'cancelled')
      // 失败原因只保留摘要，且脱敏本机绝对路径。
      expect(data.error).toMatchObject({ message: '<path>', retryable: false })
      expect(JSON.stringify(data)).not.toContain('work')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(eventNames(stream.body())).toHaveLength(1)
      // 终态日志保留，重连时可重放。
      expect(eventLogLines(jobId)).toHaveLength(1)
    }
  })

  it('keeps an unchanged running job alive with heartbeat comments', async () => {
    const { v1 } = harness((service) => {
      service.status = vi.fn(() => ({ job: { id: 'job_1', status: 'stopping', progress: '取消中' } }))
    })
    const stream = streamReply()
    await v1.handler(request('GET', '/api/creation/v1/jobs/job_1/events'), stream.res, peer())
    // stopping 对外仍是 running。
    expect(lastEventData(stream.body())).toMatchObject({ status: 'running', progress: '取消中' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(eventNames(stream.body())).toEqual(['job.progressed'])
    await vi.advanceTimersByTimeAsync(15_000)
    expect(stream.body()).toContain(': ping')
    expect(eventNames(stream.body())).toEqual(['job.progressed'])
    expect(stream.ended()).toBe(false)
    // 状态没变化时不重复写日志。
    expect(eventLogLines('job_1')).toHaveLength(1)
  })

  it('shares one poller and one id sequence between subscribers', async () => {
    let job: Record<string, unknown> = { id: 'job_1', status: 'running', progress: '1/3' }
    const status = vi.fn(() => ({ job }))
    const { v1 } = harness((service) => { service.status = status })
    const first = streamReply()
    const second = streamReply()

    await v1.handler(request('GET', '/api/creation/v1/jobs/job_1/events'), first.res, peer())
    await v1.handler(request('GET', '/api/creation/v1/jobs/job_1/events'), second.res, peer())
    // 两次连接各读一次初值，但只落盘一帧（内容未变化）。
    expect(status).toHaveBeenCalledTimes(2)
    expect(eventLogLines('job_1')).toHaveLength(1)
    expect(eventNames(first.body())).toEqual(['job.progressed'])
    expect(eventNames(second.body())).toEqual(['job.progressed'])

    job = { id: 'job_1', status: 'running', progress: '2/3' }
    await vi.advanceTimersByTimeAsync(1000)
    // 共享轮询：同一次推进只读一次。
    expect(status).toHaveBeenCalledTimes(3)
    expect(eventNames(first.body())).toEqual(['job.progressed', 'job.progressed'])
    expect(eventNames(second.body())).toEqual(['job.progressed', 'job.progressed'])
    // 两个订阅者收到同一帧、同一 id。
    expect(first.body()).toContain('id: 2\n')
    expect(second.body()).toContain('id: 2\n')

    // 一个订阅者断连不影响另一个继续收帧。
    first.emitClose()
    job = { id: 'job_1', status: 'completed', progress: '' }
    await vi.advanceTimersByTimeAsync(1000)
    expect(eventNames(second.body())).toEqual(['job.progressed', 'job.progressed', 'job.succeeded'])
    expect(second.ended()).toBe(true)
    expect(eventLogLines('job_1').map(line => eventHeader(line).id)).toEqual(['1', '2', '3'])
  })

  it('replays persisted events after Last-Event-ID before subscribing', async () => {
    let job: Record<string, unknown> = { id: 'job_1', status: 'running', progress: '1/2' }
    const status = vi.fn(() => ({ job }))
    const { v1 } = harness((service) => { service.status = status })
    const live = streamReply()
    await v1.handler(request('GET', '/api/creation/v1/jobs/job_1/events'), live.res, peer())
    job = { id: 'job_1', status: 'completed', progress: '' }
    await vi.advanceTimersByTimeAsync(1000)
    expect(eventNames(live.body())).toEqual(['job.progressed', 'job.succeeded'])

    // header 续传：只重放 id > 1 的事件（终态），然后立即关闭。
    const resumed = streamReply()
    await v1.handler(
      request('GET', '/api/creation/v1/jobs/job_1/events', { 'last-event-id': '1' }),
      resumed.res,
      peer(),
    )
    expect(resumed.headers()['content-type']).toBe('text/event-stream; charset=utf-8')
    expect(eventNames(resumed.body())).toEqual(['job.succeeded'])
    expect(resumed.body()).toContain('id: 2\n')
    expect(resumed.ended()).toBe(true)

    // query 续传等价；重放不追加日志。
    const fromQuery = streamReply()
    await v1.handler(request('GET', '/api/creation/v1/jobs/job_1/events?lastEventId=1'), fromQuery.res, peer())
    expect(eventNames(fromQuery.body())).toEqual(['job.succeeded'])
    expect(eventLogLines('job_1')).toHaveLength(2)

    // 不带 id 的新连接只补发当前状态一帧，不刷整段历史。
    const fresh = streamReply()
    await v1.handler(request('GET', '/api/creation/v1/jobs/job_1/events'), fresh.res, peer())
    expect(eventNames(fresh.body())).toEqual(['job.succeeded'])
    expect(fresh.ended()).toBe(true)
  })

  it('stops reading the registry once the client disconnects', async () => {
    const status = vi.fn(() => ({ job: { id: 'job_1', status: 'running', progress: '1/2' } }))
    const { v1 } = harness((service) => { service.status = status })
    const stream = streamReply()
    await v1.handler(request('GET', '/api/creation/v1/jobs/job_1/events'), stream.res, peer())
    expect(status).toHaveBeenCalledTimes(1)
    stream.emitClose()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(status).toHaveBeenCalledTimes(1)
    expect(stream.ended()).toBe(false)
  })

  it('answers 404 for an unknown job without opening a stream', async () => {
    for (const result of [{ job: null }, {}]) {
      const { v1 } = harness((service) => { service.status = vi.fn(() => result) })
      const stream = streamReply()
      await v1.handler(request('GET', '/api/creation/v1/jobs/job_missing/events'), stream.res, peer())
      expect(stream.status()).toBe(404)
      expect(stream.headers()['content-type']).toBe('application/json; charset=utf-8')
      expect(JSON.parse(stream.body())).toMatchObject({
        error: { code: 'NOT_FOUND', message: '任务 job_missing 不存在', retryable: false },
      })
      expect(stream.ended()).toBe(true)
    }
  })

  it('only accepts GET on the events path', async () => {
    const { v1 } = harness((service) => { service.status = vi.fn(() => ({ job: { id: 'job_1', status: 'running' } })) })
    const head = reply()
    await v1.handler(request('HEAD', '/api/creation/v1/jobs/job_1/events'), head.res, peer())
    expect(head.status()).toBe(405)
    expect(JSON.parse(head.body())).toMatchObject({
      error: { code: 'INVALID_REQUEST', message: '任务事件流只接受 GET' },
    })
  })
})
