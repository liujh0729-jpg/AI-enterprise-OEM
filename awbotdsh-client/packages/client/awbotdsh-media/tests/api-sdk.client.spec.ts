import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ERROR_CODES, isRetryableCode } from '../src/contract/errors.js'
import {
  API_PATHS,
  ApiError,
  fetchArtifactLibrary,
  fetchModelCatalog,
  fetchToolTask,
  parseArtifactLibrary,
  pollTool,
  primaryArtifactOf,
  submitTool,
  toApiError,
  type ToolTask,
} from '../src/client/api/index.ts'
import { HttpError } from '../src/client/http.ts'
import { resolveImageModel } from '../src/client/editor/ai.ts'

/** JSON response the transport accepts. */
function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

interface FetchCall {
  url: string
  init: RequestInit | undefined
}

function stubFetch(responder: (url: string, init?: RequestInit) => Response): FetchCall[] {
  const calls: FetchCall[] = []
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init })
    return responder(input, init)
  })
  return calls
}

function task(overrides: Partial<ToolTask> = {}): ToolTask {
  return {
    id: 'task-1',
    projectId: '__tools__',
    kind: 'image-generate',
    taskType: 'image-generate',
    status: 'done',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    input: {},
    progress: { done: 1, total: 1, label: '' },
    log: [],
    ...overrides,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('SDK paths', () => {
  it('builds every endpoint from one table', () => {
    expect(API_PATHS.state).toBe('/api/drama/state')
    expect(API_PATHS.tools.tasks('剧 1')).toBe('/api/drama/tools/tasks?projectId=%E5%89%A7%201')
    expect(API_PATHS.tools.task('t 1')).toBe('/api/drama/tools/task?id=t%201')
    expect(API_PATHS.tools.upload('p1')).toBe('/api/drama/tools/upload?projectId=p1')
    expect(API_PATHS.assets('p 1')).toBe('/api/drama/assets?id=p%201')
    expect(API_PATHS.assetUpload('p1')).toBe('/api/drama/asset-upload?projectId=p1')
    expect(API_PATHS.assetUpload('p1', 'f2')).toBe('/api/drama/asset-upload?projectId=p1&folder=f2')
  })
})

describe('SDK error mapping', () => {
  it('takes code, requestId and retryable from a contract error body', async () => {
    stubFetch(() => jsonResponse({
      error: { code: 'RATE_LIMITED', message: '太快了', requestId: 'req-7', retryable: true },
    }, 429))
    const error = await submitTool('p1', 'image-generate', {}).catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(ApiError)
    const apiError = error as ApiError
    expect(apiError.code).toBe('RATE_LIMITED')
    expect(apiError.message).toBe('太快了')
    expect(apiError.requestId).toBe('req-7')
    expect(apiError.retryable).toBe(true)
    expect(apiError.status).toBe(429)
  })

  it('maps the legacy { error: string } body by status and keeps the text', async () => {
    stubFetch(() => jsonResponse({ error: '仅宿主所有者可访问「创作」' }, 403))
    const error = await submitTool('p1', 'image-generate', {}).catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(ApiError)
    const apiError = error as ApiError
    expect(apiError.message).toBe('仅宿主所有者可访问「创作」')
    expect(apiError.code).toBe('INVALID_REQUEST')
    expect(apiError.retryable).toBe(false)
    expect(apiError.requestId).toBe('')
  })

  it('falls back to the response text and reads the request id header', async () => {
    vi.stubGlobal('fetch', async () => new Response('boom', { status: 500, headers: { 'x-request-id': 'req-9' } }))
    const error = await submitTool('p1', 'image-generate', {}).catch((failure: unknown) => failure)
    const apiError = error as ApiError
    expect(apiError.code).toBe('INTERNAL')
    expect(apiError.message).toBe('boom')
    expect(apiError.requestId).toBe('req-9')
    expect(apiError.retryable).toBe(isRetryableCode('INTERNAL'))
  })

  it('only produces codes the contract declares, with the contract retryable flag', () => {
    for (const status of [400, 401, 403, 404, 405, 409, 422, 429, 500, 502, 503, 504, 418]) {
      const error = toApiError(new HttpError(`status ${status}`, status, {}))
      expect(ERROR_CODES).toContain(error.code)
      expect(error.retryable).toBe(isRetryableCode(error.code))
    }
    // 网络层失败不是传输错误：归为 INTERNAL，不谎报可重试。
    const network = toApiError(new TypeError('Failed to fetch'))
    expect(network.code).toBe('INTERNAL')
    expect(network.retryable).toBe(false)
  })

  it('leaves an existing ApiError untouched', () => {
    const first = toApiError(new Error('x'))
    expect(toApiError(first)).toBe(first)
  })
})

describe('SDK submitTool', () => {
  it('posts the project, kind and input and unwraps the task', async () => {
    const calls = stubFetch(() => jsonResponse({ task: task() }))
    const created = await submitTool('p1', 'image-generate', { prompt: 'a cat' })
    expect(created.id).toBe('task-1')
    expect(calls[0]?.url).toBe('/api/drama/tools/submit')
    expect(calls[0]?.init?.method).toBe('POST')
    expect(JSON.parse(calls[0]?.init?.body as string)).toEqual({
      projectId: 'p1', kind: 'image-generate', input: { prompt: 'a cat' },
    })
  })

  it('reports an explicit error when the host returns no task', async () => {
    stubFetch(() => jsonResponse({ ok: true }))
    const error = await submitTool('p1', 'image-generate', {}).catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).code).toBe('INVALID_REQUEST')
  })
})

describe('SDK fetchToolTask', () => {
  it('unwraps the { task } envelope the host returns', async () => {
    stubFetch(() => jsonResponse({ task: task({ id: 'tool_1', status: 'failed', error: '余额不足' }) }))
    const row = await fetchToolTask('tool_1')
    expect(row.id).toBe('tool_1')
    expect(row.status).toBe('failed')
    expect(row.error).toBe('余额不足')
  })

  it('also accepts a bare task object', async () => {
    stubFetch(() => jsonResponse(task({ id: 'tool_2', status: 'done' })))
    const row = await fetchToolTask('tool_2')
    expect(row.id).toBe('tool_2')
    expect(row.status).toBe('done')
  })

  it('rejects a payload that carries no task', async () => {
    stubFetch(() => jsonResponse({ ok: true }))
    const error = await fetchToolTask('tool_3').catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(ApiError)
  })
})

describe('SDK pollTool', () => {
  it('polls until a terminal state and reports every snapshot', async () => {
    vi.useFakeTimers()
    const calls = stubFetch(() => jsonResponse(task({ status: 'running' })))
    const statuses: string[] = []
    const pending = pollTool('task-1', {
      intervalMs: 1000,
      onProgress: snapshot => statuses.push(snapshot.status),
    })
    await vi.advanceTimersByTimeAsync(0)
    // 第一次拉取后换成终态。
    vi.stubGlobal('fetch', async (input: string) => {
      calls.push({ url: input, init: undefined })
      return jsonResponse(task())
    })
    await vi.advanceTimersByTimeAsync(1000)
    const done = await pending
    expect(done.status).toBe('done')
    expect(statuses).toEqual(['running', 'done'])
    expect(calls.every(call => !call.url.includes('/cancel'))).toBe(true)
  })

  it('times out, stops polling and asks the host to cancel once', async () => {
    vi.useFakeTimers()
    const calls = stubFetch(() => jsonResponse(task({ status: 'running' })))
    const pending = pollTool('task-2', { intervalMs: 1000, timeoutMs: 3000 }).catch((failure: unknown) => failure)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(3100)
    const error = await pending
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).code).toBe('TIMEOUT')
    const cancels = calls.filter(call => call.url.includes('/api/drama/tools/cancel'))
    expect(cancels).toHaveLength(1)
    expect(JSON.parse(cancels[0]?.init?.body as string)).toEqual({ id: 'task-2' })
    const polls = calls.filter(call => call.url.includes('/api/drama/tools/task?id='))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls.filter(call => call.url.includes('/api/drama/tools/task?id='))).toHaveLength(polls.length)
  })

  it('reports cancellation as JOB_CANCELLED and cancels the task', async () => {
    vi.useFakeTimers()
    const calls = stubFetch(() => jsonResponse(task({ status: 'running' })))
    const controller = new AbortController()
    const pending = pollTool('task-3', { signal: controller.signal }).catch((failure: unknown) => failure)
    await vi.advanceTimersByTimeAsync(0)
    controller.abort()
    const error = await pending
    expect((error as ApiError).code).toBe('JOB_CANCELLED')
    expect(error).not.toBeInstanceOf(TypeError)
    expect(calls.filter(call => call.url.includes('/cancel'))).toHaveLength(1)
  })
})

describe('SDK model resolution', () => {
  it('never invents a model from the catalog order', async () => {
    stubFetch(path => path.includes('/tools/models')
      ? jsonResponse({ image: [{ id: 'm1', name: 'M1' }] })
      : jsonResponse({}))
    const catalog = await fetchModelCatalog()
    expect(catalog.image.map(option => option.id)).toEqual(['m1'])
    // 目录有模型但没有显式默认：解析结果为空，由页面提示去设置选择。
    expect(resolveImageModel('', catalog, { creation: '', host: '' })).toBe('')
    expect(resolveImageModel('', null, { creation: '', host: '' })).toBe('')
  })
})

describe('SDK artifact library', () => {
  const page = {
    projectId: 'p1',
    groups: [
      { groupId: 'g1', slot: 'video', artifactIds: ['a2', 'a3'], primaryArtifactId: 'a3' },
      { groupId: '', slot: 'video', artifactIds: [] },
      'not-a-group',
    ],
    bySlot: {
      video: [
        { artifactId: 'a2', kind: 'video', groupId: 'g1', version: 1, mime: 'video/mp4', bytes: 10, relative: 'artifacts/files/a2-v1.mp4', url: '/drama-media/p1/artifacts/files/a2-v1.mp4' },
        { artifactId: 'a3', kind: 'video', groupId: 'g1', primary: true, version: '2', mime: 'video/mp4', width: 1920, relative: 'artifacts/files/a3-v2.mp4' },
        { artifactId: '', relative: 'broken.mp4' },
        'not-a-row',
      ],
      mystery: 'not-an-array',
    },
    ungrouped: [{ artifactId: 'a1', kind: 'image', version: 1, mime: 'image/png', relative: 'artifacts/files/a1-v1.png' }],
    bindings: [{ key: 'b1:video', groupId: 'g1', primaryArtifactId: 'a3', relative: 'artifacts/files/a3-v2.mp4' }, {}],
    items: [
      { artifactId: 'a3', kind: 'video', groupId: 'g1', primary: true, version: 2, mime: 'video/mp4', relative: 'artifacts/files/a3-v2.mp4' },
    ],
    nextCursor: '3',
  }

  it('normalizes a page and treats unknown fields as absent', () => {
    const parsed = parseArtifactLibrary({ data: page }, 'p1')
    expect(parsed.projectId).toBe('p1')
    expect(parsed.groups.map(group => group.groupId)).toEqual(['g1'])
    expect(parsed.groups[0]?.primaryArtifactId).toBe('a3')
    // 畸形产物行丢弃；版本被钳到正整数，缺省字段整字段省略。
    const video = parsed.bySlot.video ?? []
    expect(video.map(row => row.artifactId)).toEqual(['a2', 'a3'])
    expect(video[1]?.version).toBe(2)
    expect(video[1]?.height).toBeUndefined()
    expect(video[0]?.url).toBe('/drama-media/p1/artifacts/files/a2-v1.mp4')
    expect(parsed.bySlot.mystery).toEqual([])
    expect(parsed.bindings.map(binding => binding.key)).toEqual(['b1:video'])
    expect(parsed.nextCursor).toBe('3')
    // 裸对象（没有 { data } 包络）同样接受。
    expect(parseArtifactLibrary(page, 'p1').items).toHaveLength(1)
    // 完全畸形的载荷是空页，而不是抛错。
    expect(parseArtifactLibrary(null, 'p9')).toEqual({
      projectId: 'p9', groups: [], bySlot: {}, ungrouped: [], bindings: [], items: [], nextCursor: null,
    })
  })

  it('reads the v1 resource with cursor paging and maps failures to ApiError', async () => {
    const calls = stubFetch(() => jsonResponse({ data: page }))
    const result = await fetchArtifactLibrary('p 1', { cursor: '3', limit: 2 })
    expect(calls[0]?.url).toBe('/api/creation/v1/projects/p%201/artifacts?cursor=3&limit=2')
    expect(result.nextCursor).toBe('3')

    stubFetch(() => jsonResponse({
      error: { code: 'NOT_FOUND', message: '项目不存在', requestId: 'req-1', retryable: false },
    }, 404))
    const error = await fetchArtifactLibrary('p1').catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).code).toBe('NOT_FOUND')

    // 空项目 id 不发请求。
    const before = calls.length
    expect((await fetchArtifactLibrary('  ')).items).toEqual([])
    expect(calls).toHaveLength(before)
  })

  it('picks the primary artifact of a group with explicit fallbacks', () => {
    const parsed = parseArtifactLibrary(page, 'p1')
    const group = parsed.groups[0]!
    expect(primaryArtifactOf(parsed, group)?.artifactId).toBe('a3')
    // 主选 id 不在页里时退回行上的 primary，再退回组内首个成员。
    expect(primaryArtifactOf(parsed, { ...group, primaryArtifactId: 'missing' })?.artifactId).toBe('a3')
    expect(primaryArtifactOf(parsed, { groupId: 'g1', slot: 'video', artifactIds: ['a2', 'a3'] })?.artifactId).toBe('a3')
    expect(primaryArtifactOf(parsed, { groupId: 'g1', slot: 'video', artifactIds: ['a2'] })?.artifactId).toBe('a2')
    expect(primaryArtifactOf(parsed, { groupId: 'g1', slot: 'video', artifactIds: [] })).toBeNull()
  })
})

describe('client pages do not fetch directly', () => {
  const sources = [
    '../src/client/editor/ai.ts',
    '../src/client/editor/project-assets.ts',
    '../src/client/toolbox/ToolboxPage.tsx',
  ]

  it('keeps every request inside the SDK', () => {
    for (const file of sources) {
      const source = readFileSync(resolve(import.meta.dirname, file), 'utf8')
      expect(source, file).not.toMatch(/\bfetch\(/)
      expect(source, file).not.toContain('/api/drama')
      // 一个轮询实现：页面不自己写定时器循环。
      expect(source, file).not.toMatch(/setInterval\(/)
    }
  })
})
