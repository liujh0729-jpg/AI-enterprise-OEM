/**
 * `/api/creation/v1` 表驱动契约覆盖（ARCHITECTURE.md §5.1、docs/CONTRACT.md §1）。
 *
 * 只断言稳定契约：成功体统一 `{ data }`、错误体统一 `{ error: { code, message, requestId, retryable } }`、
 * 404/405 语义、游标分页有界、DTO 不含本机绝对路径。业务实现细节不在本文件范围内。
 */
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import {
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  isApiErrorBody,
  normalizePageLimit,
} from '../src/contract/http.ts'
import { registerRoutes } from '../src/routes.ts'
import { CreationService } from '../src/service.ts'

type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]
type Route = { kind: string; path: string; auth?: string; handler: Handler }

function request(method: string, url: string, headers: IncomingHttpHeaders = {}): IncomingMessage {
  return Object.assign(Readable.from([]), { method, url, headers }) as IncomingMessage
}

function peer(kind = 'owner'): Peer {
  return { principal: { kind } } as Peer
}

function reply(): { res: ServerResponse; status: () => number; body: () => string } {
  let status = 0
  let body = ''
  const res = {
    headersSent: false,
    writeHead(code: number) { status = code; return this },
    end(chunk?: string) { body += chunk ?? ''; return this },
    destroy() { return undefined },
  } as unknown as ServerResponse
  return { res, status: () => status, body: () => body }
}

/** Composition Root 原型造桩：只装配本文件用到的方法，路由仍走真实注册。 */
function harness(setup: (service: CreationService) => void = () => {}): Route {
  const ctx = new Context()
  const routes: Route[] = []
  ctx.provide('webServer', { register(route: Route) { routes.push(route); return () => {} } } as never)
  const service = Object.create(CreationService.prototype) as CreationService
  setup(service)
  registerRoutes(ctx, service)
  const v1 = routes.find(route => route.path === '/api/creation/v1')
  if (v1 === undefined) throw new Error('/api/creation/v1 route is missing')
  return v1
}

const ABSOLUTE = /(?:^|[^A-Za-z0-9])(?:[A-Za-z]:[\\/]|\\\\[A-Za-z0-9]|\/(?:Users|home|root|tmp|var|Volumes|private)\/)/u

/** 递归检查响应里不出现本机绝对路径。 */
function expectNoAbsolutePaths(value: unknown, where = '$'): void {
  if (typeof value === 'string') {
    expect(value, where).not.toMatch(ABSOLUTE)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) =>{  expectNoAbsolutePaths(item, `${where}[${String(index)}]`) })
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) expectNoAbsolutePaths(item, `${where}.${key}`)
  }
}

const CATALOG = {
  channels: [{ id: 'host', name: '宿主', modelCount: 1 }],
  models: [{
    id: 'host|seedream-4.0',
    modelId: 'seedream-4.0',
    name: 'Seedream 4.0',
    provider: 'host',
    channel: '宿主',
    inputModalities: [],
    capabilities: ['image'],
    capabilityBasis: ['model-id'],
    source: 'host',
  }],
  categories: [{ kind: 'image', label: '图片', modelIds: ['host|seedream-4.0'] }],
  modelDefaults: { global: {}, creation: { image: 'host|seedream-4.0' } },
  defaults: { global: {}, creation: { image: 'host|seedream-4.0' } },
  resolutionOptions: { image: [], video: [] },
  imageSizeOptions: [],
  qualityOptions: [],
  optionSource: 'default',
  pickers: { image: [], video: [], audio: [], music: [], asr: [], vision: [] },
  textModels: [],
  textSelection: null,
}

async function get(route: Route, path: string, admitted = peer(), method = 'GET'): Promise<{ status: number; body: string }> {
  const out = reply()
  await route.handler(request(method, path, { 'x-request-id': 'req-table' }), out.res, admitted)
  return { status: out.status(), body: out.body() }
}

interface ResourceCase {
  readonly case: string
  readonly path: string
  readonly setup: (service: CreationService) => void
  readonly assert: (data: Record<string, unknown>) => void
}

const RESOURCES: readonly ResourceCase[] = [
  {
    case: 'projects 分页列表',
    path: '/api/creation/v1/projects',
    setup(service) {
      service.projects = vi.fn(async () => [{ id: 'prj-a', title: 'A' }, { id: 'prj-b', title: 'B' }])
    },
    assert(data) {
      expect(Object.keys(data).sort()).toEqual(['items', 'nextCursor'])
      expect(data.items).toEqual([{ id: 'prj-a', title: 'A' }, { id: 'prj-b', title: 'B' }])
      expect(data.nextCursor).toBeNull()
    },
  },
  {
    case: 'project detail 只含四段',
    path: '/api/creation/v1/projects/prj-a',
    setup(service) {
      service.projectDetail = vi.fn(async () => ({
        project: { id: 'prj-a', title: 'A' },
        detail: { secret: 'C:\\work\\prj-a' },
        canvas: { n1: { x: 1, y: 2 } },
        configs: { n1: { frame: { ratio: '16:9' } } },
        jobs: [],
        media: { available: true },
      }))
    },
    assert(data) {
      expect(Object.keys(data).sort()).toEqual(['canvas', 'configs', 'jobs', 'project'])
      expect(data).not.toHaveProperty('detail')
      expect(data).not.toHaveProperty('media')
    },
  },
  {
    case: 'canvas 位置表',
    path: '/api/creation/v1/projects/prj-a/canvas',
    setup(service) {
      service.canvasOf = vi.fn(async () => ({ projectId: 'prj-a', positions: { n1: { x: 1, y: 2 } } }))
    },
    assert(data) {
      expect(Object.keys(data).sort()).toEqual(['positions', 'projectId'])
      expect(data.positions).toEqual({ n1: { x: 1, y: 2 } })
    },
  },
  {
    case: 'assets 去根目录与绝对路径',
    path: '/api/creation/v1/projects/prj-a/assets',
    setup(service) {
      service.assetsOf = vi.fn(async () => ({
        root: 'C:\\work\\prj-a',
        text: {
          source: { relative: 'source.txt', path: 'C:\\work\\prj-a\\source.txt' },
          stories: [{ relative: 'ep001/story.txt', path: 'C:\\work\\prj-a\\ep001\\story.txt' }],
        },
        media: {
          portraits: [{ relative: 'characters/a.png', path: 'C:\\work\\prj-a\\characters\\a.png', width: 1024 }],
          frames: ['not-a-row', null, { episode: 1, beat: 1 }],
        },
      }))
    },
    assert(data) {
      expect(Object.keys(data).sort()).toEqual(['items', 'nextCursor', 'projectId'])
      const items = data.items as Array<Record<string, unknown>>
      expect(items.length).toBe(3)
      for (const item of items) expect(Object.keys(item).sort()).toEqual(['kind', 'relative', 'url'])
      expect(items[0]).toEqual({ kind: 'source', relative: 'source.txt', url: '/drama-media/prj-a/source.txt' })
      expect(new Set(items.map(item => item.kind))).toEqual(new Set(['source', 'stories', 'portraits']))
    },
  },
  {
    case: 'models 用 ModelRef 形状',
    path: '/api/creation/v1/models',
    setup(service) {
      service.capabilityCatalog = vi.fn(async () => CATALOG) as never
    },
    assert(data) {
      expect(Object.keys(data).sort()).toEqual(['items', 'nextCursor'])
      const item = (data.items as Array<Record<string, unknown>>)[0]!
      expect(Object.keys(item).sort()).toEqual(['capabilities', 'channel', 'id', 'name', 'ref'])
      expect(item.ref).toEqual({ provider: 'host', model: 'seedream-4.0' })
    },
  },
  {
    case: 'models 目录不可用时带 warning',
    path: '/api/creation/v1/models',
    setup(service) {
      service.capabilityCatalog = vi.fn(async () => ({ ...CATALOG, models: [], error: '未发现可用模型' })) as never
    },
    assert(data) {
      expect(Object.keys(data).sort()).toEqual(['items', 'nextCursor', 'warning'])
      expect(data.warning).toBe('未发现可用模型')
    },
  },
  {
    case: 'job 摘要脱敏 detail',
    path: '/api/creation/v1/jobs/job_1',
    setup(service) {
      service.status = vi.fn(() => ({
        job: {
          id: 'job_1',
          projectId: 'prj-a',
          projectIdKnown: true,
          label: '[prj-a] 一键生产',
          status: 'running',
          progress: '1/2',
          detail: 'C:\\work\\prj-a\\export\\README.md',
          startedAt: '2026-01-01T00:00:00.000Z',
        },
      }))
    },
    assert(data) {
      expect(Object.keys(data).sort()).toEqual([
        'detail', 'finishedAt', 'id', 'label', 'progress', 'projectId', 'projectIdKnown', 'startedAt', 'status',
      ])
      expect(data.detail).toBe('<path>')
      expect(data.projectId).toBe('prj-a')
      expect(data.projectIdKnown).toBe(true)
    },
  },
  {
    case: 'job 未登记时显式 unknown',
    path: '/api/creation/v1/jobs/job_1',
    setup(service) {
      service.status = vi.fn(() => ({ job: { id: 'job_1', label: 'x', status: 'running' } }))
    },
    assert(data) {
      expect(data.projectId).toBe('')
      expect(data.projectIdKnown).toBe(false)
    },
  },
]

describe('/api/creation/v1 资源成功形状', () => {
  it.each(RESOURCES)('$case', async (testCase) => {
    const route = harness(testCase.setup)
    expect(route.kind).toBe('prefix')
    expect(route.auth).toBe('required')

    const result = await get(route, testCase.path)
    expect(result.status).toBe(200)
    const body = JSON.parse(result.body) as { data: Record<string, unknown> }
    expect(Object.keys(body)).toEqual(['data'])
    testCase.assert(body.data)
    expectNoAbsolutePaths(body)
    expect(result.body).not.toContain('"root"')
    expect(result.body).not.toContain('"path"')
  })
})

type FailCase = {
  readonly case: string
  readonly method?: string
  readonly path: string
  readonly admitted?: () => Peer
  readonly status: number
  readonly code: string
  readonly message?: string
  readonly setup?: (service: CreationService) => void
  readonly extra?: (body: { error: { code: string; message: string } }) => void
}

const FAILURES: readonly FailCase[] = [
  { case: '未知前缀', path: '/api/creation/v1', status: 404, code: 'NOT_FOUND', message: '接口不存在' },
  { case: '未知资源', path: '/api/creation/v1/unknown', status: 404, code: 'NOT_FOUND', message: '接口不存在' },
  { case: '项目下未知子资源', path: '/api/creation/v1/projects/prj-a/other', status: 404, code: 'NOT_FOUND' },
  { case: '任务下未知子资源', path: '/api/creation/v1/jobs/job_1/other', status: 404, code: 'NOT_FOUND' },
  { case: '未知任务', path: '/api/creation/v1/jobs/job_x', status: 404, code: 'NOT_FOUND', message: '任务 job_x 不存在', setup: (s) => { s.status = vi.fn(() => ({ job: null })) } },
  {
    case: '项目缺失且错误含绝对路径',
    path: '/api/creation/v1/projects/prj-a',
    status: 404,
    code: 'NOT_FOUND',
    setup(s) { s.projectDetail = vi.fn(async () => { throw new Error("项目 prj-a 不存在：ENOENT: 'C:\\work\\prj-a\\project.json'") }) },
    extra(body) { expect(body.error.message).toContain('<path>'); expect(body.error.message).not.toContain('work') },
  },
  { case: '只读资源拒绝 POST', method: 'POST', path: '/api/creation/v1/models', status: 405, code: 'INVALID_REQUEST', message: '该资源不支持此方法' },
  { case: '只读前缀拒绝 DELETE', method: 'DELETE', path: '/api/creation/v1/models', status: 405, code: 'INVALID_REQUEST' },
  // HEAD 通过前缀的只读方法分支后，由事件流分支单独拒绝（POST 会在写命令分支处直接 405）。
  { case: '事件流只接受 GET', method: 'HEAD', path: '/api/creation/v1/jobs/job_1/events', status: 405, code: 'INVALID_REQUEST', message: '任务事件流只接受 GET' },
  { case: '路径 id 非法', path: '/api/creation/v1/projects/%3Cx%3E', status: 400, code: 'INVALID_ID', message: '资源 id 不合法' },
  { case: '游标非法', path: '/api/creation/v1/projects?cursor=abc', status: 400, code: 'INVALID_REQUEST', message: 'cursor 必须是非负整数偏移' },
  { case: '游标为负', path: '/api/creation/v1/projects?cursor=-1', status: 400, code: 'INVALID_REQUEST' },
  { case: '非宿主所有者', path: '/api/creation/v1/projects', status: 403, code: 'FORBIDDEN', admitted: () => peer('guest'), message: '仅宿主所有者可访问创作资源' },
]

describe('/api/creation/v1 错误包络与状态码', () => {
  it.each(FAILURES)('$case', async (testCase) => {
    const route = harness(testCase.setup ?? (() => {}))
    const result = await get(route, testCase.path, testCase.admitted?.() ?? peer(), testCase.method)
    expect(result.status).toBe(testCase.status)

    const body = JSON.parse(result.body) as { error: { code: string; message: string; requestId: string; retryable: boolean } }
    expect(Object.keys(body)).toEqual(['error'])
    expect(isApiErrorBody(body)).toBe(true)
    expect(body.error.code).toBe(testCase.code)
    expect(typeof body.error.message).toBe('string')
    expect(body.error.message.trim()).not.toBe('')
    expect(body.error.requestId).toBe('req-table')
    expect(typeof body.error.retryable).toBe('boolean')
    if (testCase.message !== undefined) expect(body.error.message).toBe(testCase.message)
    testCase.extra?.(body)
    expectNoAbsolutePaths(body)
  })
})

describe('游标分页上限', () => {
  it.each([
    [undefined, DEFAULT_PAGE_LIMIT],
    [Number.NaN, DEFAULT_PAGE_LIMIT],
    [Number.POSITIVE_INFINITY, DEFAULT_PAGE_LIMIT],
    [0, 1],
    [-9, 1],
    [1, 1],
    [50, 50],
    [50.9, 50],
    [MAX_PAGE_LIMIT, MAX_PAGE_LIMIT],
    [MAX_PAGE_LIMIT + 1, MAX_PAGE_LIMIT],
  ])('normalizePageLimit(%s) = %s', (input, expected) => {
    expect(normalizePageLimit(input)).toBe(expected)
  })

  it('默认 50、上限 200，列表永不返回无界数组', async () => {
    expect(DEFAULT_PAGE_LIMIT).toBe(50)
    expect(MAX_PAGE_LIMIT).toBe(200)
    const rows = Array.from({ length: 250 }, (_, index) => ({ id: `prj-${String(index)}` }))
    const route = harness((service) => { service.projects = vi.fn(async () => rows) })

    for (const [query, expected, next] of [
      ['', 50, '50'],
      ['?limit=0', 1, '1'],
      ['?limit=1000', 200, '200'],
      ['?limit=50.9', 50, '50'],
      ['?limit=abc', 50, '50'],
      ['?limit=200&cursor=200', 50, null],
    ] as const) {
      const result = await get(route, `/api/creation/v1/projects${query}`)
      expect(result.status).toBe(200)
      const data = (JSON.parse(result.body) as { data: { items: unknown[]; nextCursor: string | null } }).data
      expect(data.items, query).toHaveLength(expected)
      expect(data.nextCursor, query).toBe(next)
    }
  })
})
