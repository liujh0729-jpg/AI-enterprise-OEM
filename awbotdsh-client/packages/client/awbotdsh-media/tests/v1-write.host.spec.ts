/**
 * `/api/creation/v1` 写命令的边界测试：命令映射、`Idempotency-Key` 重放与并发串行、
 * 统一错误包络（400/404/405/409）、写后读一致，以及旧 `/api/drama` 形状不变。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { contractError } from '../src/contract/errors.js'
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

function request(method: string, url: string, headers: IncomingHttpHeaders = {}, body?: unknown): IncomingMessage {
  const chunks = body === undefined ? [] : [JSON.stringify(body)]
  return Object.assign(Readable.from(chunks), { method, url, headers }) as IncomingMessage
}

function peer(kind = 'owner'): DramaPeer {
  return { principal: { kind } } as DramaPeer
}

function reply(): { res: ServerResponse; status: () => number; body: () => string } {
  let status = 0
  let body = ''
  const res = {
    headersSent: false,
    writeHead(code: number) { status = code; return this },
    end(chunk?: string) { body += chunk ?? ''; return this },
    destroy: vi.fn(),
  } as unknown as ServerResponse
  return { res, status: () => status, body: () => body }
}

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

/**
 * `create` 的返回体在路由里只读 `id`/`title`，其余 `ProjectState` 字段与断言语义无关，
 * 因此桩按最小形状返回；断言仍落在响应体上。
 */
function createStub(create: (...args: never[]) => Promise<{ id: string; title: string }>): CreationService['create'] {
  return create as unknown as CreationService['create']
}

let home = ''
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dsh-media-v1-write-'))
  process.env.DSH_HOME = home
})
afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  delete process.env.DSH_HOME
})

describe('creation v1 write commands', () => {
  it('delegates project, canvas and config commands to existing services', async () => {
    const create = vi.fn(async () => ({ id: 'prj_1', title: '新项目' }))
    const saveStyleOf = vi.fn(async () => ({ project: { id: 'prj_1' }, style: { targetEpisodes: 8 } }))
    const deleteProject = vi.fn(async () => ({ ok: true, id: 'prj_1' }))
    const saveCanvasOf = vi.fn(async () => ({ projectId: 'prj_1', positions: { n1: { x: 1, y: 2 } } }))
    const saveConfigsOf = vi.fn(async () => ({ projectId: 'prj_1', configs: { n1: { ratio: '16:9' } } }))
    const { v1 } = harness((service) => {
      service.create = createStub(create)
      service.saveStyleOf = saveStyleOf
      service.deleteProject = deleteProject
      service.saveCanvasOf = saveCanvasOf
      service.saveConfigsOf = saveConfigsOf
    })

    const created = reply()
    await v1.handler(request('POST', '/api/creation/v1/projects', {}, { projectId: 'prj_1', title: '新项目' }), created.res, peer())
    expect(created.status()).toBe(200)
    expect(JSON.parse(created.body())).toEqual({
      data: { projectId: 'prj_1', project: { id: 'prj_1', title: '新项目' } },
    })
    expect(create).toHaveBeenCalledWith({ projectId: 'prj_1', title: '新项目' })

    const patched = reply()
    await v1.handler(request('PATCH', '/api/creation/v1/projects/prj_1', {}, { targetEpisodes: 8 }), patched.res, peer())
    expect(patched.status()).toBe(200)
    expect(saveStyleOf).toHaveBeenCalledWith('prj_1', { targetEpisodes: 8 })

    const canvas = reply()
    await v1.handler(request('PUT', '/api/creation/v1/projects/prj_1/canvas', {}, { positions: { n1: {} }, layoutVersion: 2 }), canvas.res, peer())
    expect(JSON.parse(canvas.body())).toEqual({ data: { projectId: 'prj_1', positions: { n1: { x: 1, y: 2 } } } })
    expect(saveCanvasOf).toHaveBeenCalledWith('prj_1', { n1: {} }, 2)

    const configs = reply()
    await v1.handler(request('PUT', '/api/creation/v1/projects/prj_1/canvas/configs', {}, { configs: {} }), configs.res, peer())
    expect(configs.status()).toBe(200)
    expect(saveConfigsOf).toHaveBeenCalledWith('prj_1', {})

    const blocked = reply()
    await v1.handler(request('DELETE', '/api/creation/v1/projects/prj_1'), blocked.res, peer())
    expect(blocked.status()).toBe(409)
    expect(JSON.parse(blocked.body())).toMatchObject({
      error: { code: 'CONFLICT', retryable: false, details: { reason: 'confirmation_required' } },
    })
    // 缺失确认时不执行删除，也不猜默认 confirm。
    expect(deleteProject).not.toHaveBeenCalled()

    // query 确认：唯一放行方式之一。
    const removed = reply()
    await v1.handler(request('DELETE', '/api/creation/v1/projects/prj_1?confirm=true'), removed.res, peer())
    expect(JSON.parse(removed.body())).toEqual({ data: { ok: true, id: 'prj_1' } })
    expect(deleteProject).toHaveBeenCalledWith('prj_1', true)

    // body 确认等价；`confirm: false` 仍拒绝。
    const falseConfirm = reply()
    await v1.handler(request('DELETE', '/api/creation/v1/projects/prj_1', {}, { confirm: false }), falseConfirm.res, peer())
    expect(falseConfirm.status()).toBe(409)
    const bodyConfirm = reply()
    await v1.handler(request('DELETE', '/api/creation/v1/projects/prj_1', {}, { confirm: true }), bodyConfirm.res, peer())
    expect(bodyConfirm.status()).toBe(200)
    expect(deleteProject).toHaveBeenCalledTimes(2)
  })

  it('starts a generation run and returns the stable jobId', async () => {
    const startRun = vi.fn(() => ({ id: 'job_9', projectId: 'prj_1' }))
    const { v1 } = harness((service) => { service.startRun = startRun })
    const started = reply()
    await v1.handler(request('POST', '/api/creation/v1/projects/prj_1/generation-runs', {}, {
      through: 'media',
      force: true,
      targetEpisodes: 3,
    }), started.res, peer())
    expect(started.status()).toBe(200)
    expect(JSON.parse(started.body())).toEqual({ data: { jobId: 'job_9' } })
    expect(startRun).toHaveBeenCalledWith('prj_1', { through: 'media', force: true, targetEpisodes: 3 })

    const mismatch = reply()
    await v1.handler(request('POST', '/api/creation/v1/projects/prj_1/generation-runs', {}, { projectId: 'prj_2' }), mismatch.res, peer())
    expect(mismatch.status()).toBe(400)
    expect(JSON.parse(mismatch.body())).toMatchObject({ error: { code: 'INVALID_REQUEST', message: 'projectId 与路径不一致' } })
  })

  it('binds an artifact through the existing beat context command', async () => {
    const saveBeatContextOf = vi.fn(async () => ({ beatContext: { episode: 1, beat: 2, bindings: {} } }))
    const { v1 } = harness((service) => { service.saveBeatContextOf = saveBeatContextOf })
    const bound = reply()
    await v1.handler(request('POST', '/api/creation/v1/projects/prj_1/artifacts/art_1/bind', {}, {
      groupId: 'agrp_1',
      slot: 'firstFrame',
      episode: 1,
      beat: 2,
      // 无关字段不进入写命令：绑定入口不改文案。
      title: '不应写入',
    }), bound.res, peer())
    expect(bound.status()).toBe(200)
    expect(JSON.parse(bound.body())).toEqual({
      data: { projectId: 'prj_1', artifactId: 'art_1', slot: 'firstFrame', beatContext: { episode: 1, beat: 2, bindings: {} } },
    })
    expect(saveBeatContextOf).toHaveBeenCalledWith('prj_1', {
      episode: 1,
      beat: 2,
      bindings: { firstFrame: { groupId: 'agrp_1', primaryArtifactId: 'art_1' } },
    })
  })

  it('rejects bind payloads that omit episode, beat, slot or groupId', async () => {
    const saveBeatContextOf = vi.fn(async () => ({ beatContext: {} }))
    const { v1 } = harness((service) => { service.saveBeatContextOf = saveBeatContextOf })
    const url = '/api/creation/v1/projects/prj_1/artifacts/art_1/bind'
    const full = { groupId: 'agrp_1', slot: 'video', episode: 1, beat: 2 }

    for (const [label, body, message] of [
      ['缺 groupId', { slot: 'video', episode: 1, beat: 2 }, '请提供 groupId'],
      ['缺 slot', { groupId: 'agrp_1', episode: 1, beat: 2 }, 'slot 必须是 firstFrame、video、audio'],
      ['slot 非法', { ...full, slot: 'poster' }, 'slot 必须是 firstFrame、video、audio'],
      ['缺 episode', { groupId: 'agrp_1', slot: 'video', beat: 2 }, 'episode 必须是正整数'],
      ['缺 beat', { groupId: 'agrp_1', slot: 'video', episode: 1 }, 'beat 必须是正整数'],
      ['episode 非正整数', { ...full, episode: 0 }, 'episode 必须是正整数'],
      ['beat 非整数', { ...full, beat: 1.5 }, 'beat 必须是正整数'],
    ] as const) {
      const failed = reply()
      await v1.handler(request('POST', url, {}, body), failed.res, peer())
      expect(failed.status(), label).toBe(400)
      expect(JSON.parse(failed.body()), label).toMatchObject({
        error: { code: 'INVALID_REQUEST', message },
      })
    }

    // 路径 artifactId 是唯一事实；body 重复且不一致时拒绝。
    const mismatch = reply()
    await v1.handler(request('POST', url, {}, { ...full, primaryArtifactId: 'art_2' }), mismatch.res, peer())
    expect(mismatch.status()).toBe(400)
    expect(JSON.parse(mismatch.body())).toMatchObject({
      error: { code: 'INVALID_REQUEST', message: 'primaryArtifactId 与路径 artifactId 不一致' },
    })

    expect(saveBeatContextOf).not.toHaveBeenCalled()
  })

  it('cancels a job and resumes a failed job through the step checkpoints', async () => {
    const cancelJob = vi.fn(() => ({ job: { id: 'job_1', status: 'stopping' } }))
    const resumeJob = vi.fn((jobId: string) => {
      if (jobId === 'job_1') {
        throw contractError({
          code: 'CONFLICT',
          message: `任务 ${jobId} 仍在运行，无需恢复`,
          requestId: 'local',
          details: { reason: 'job_running', implemented: true },
        })
      }
      return { jobId: 'job_3', projectId: 'prj_1', resumedFrom: jobId, steps: [{ stepId: 'step_a', kind: 'commit-artifact', key: 'k1', attempt: 1 }] }
    })
    const { v1, service } = harness((service) => {
      service.cancelJob = cancelJob
      service.resumeJob = resumeJob
      service.status = vi.fn((_projectId?: string, jobId?: string) => ({
        job: jobId === 'job_1'
          ? { id: 'job_1', status: 'running' }
          : jobId === 'job_2' ? { id: 'job_2', status: 'failed' } : null,
      }))
    })

    const cancelled = reply()
    await v1.handler(request('POST', '/api/creation/v1/jobs/job_1/cancel'), cancelled.res, peer())
    expect(cancelled.status()).toBe(200)
    expect(JSON.parse(cancelled.body())).toEqual({ data: { jobId: 'job_1', job: { id: 'job_1', status: 'stopping' } } })
    expect(cancelJob).toHaveBeenCalledWith('job_1')

    // 正在运行：服务层 409 且说明无需恢复。
    const running = reply()
    await v1.handler(request('POST', '/api/creation/v1/jobs/job_1/resume'), running.res, peer())
    expect(running.status()).toBe(409)
    expect(JSON.parse(running.body())).toMatchObject({
      error: { code: 'CONFLICT', retryable: false, details: { reason: 'job_running', implemented: true } },
    })

    // 失败任务：真实恢复返回新任务，沿用幂等键（resumedFrom）。
    const resumed = reply()
    await v1.handler(request('POST', '/api/creation/v1/jobs/job_2/resume'), resumed.res, peer())
    expect(resumed.status()).toBe(200)
    expect(JSON.parse(resumed.body())).toEqual({
      data: {
        jobId: 'job_3',
        projectId: 'prj_1',
        resumedFrom: 'job_2',
        steps: [{ stepId: 'step_a', kind: 'commit-artifact', key: 'k1', attempt: 1 }],
      },
    })
    expect(resumeJob).toHaveBeenCalledWith('job_2')

    // 没有可恢复 Step：服务层显式 409，不宣称已恢复。
    service.resumeJob = vi.fn(() => {
      throw contractError({
        code: 'CONFLICT',
        message: '任务 job_2 没有可恢复 Step：失败项不可重试或已达重试上限',
        requestId: 'local',
        details: { reason: 'no_resumable_steps', implemented: true },
      })
    })
    const noSteps = reply()
    await v1.handler(request('POST', '/api/creation/v1/jobs/job_2/resume'), noSteps.res, peer())
    expect(noSteps.status()).toBe(409)
    expect(JSON.parse(noSteps.body())).toMatchObject({
      error: { code: 'CONFLICT', details: { reason: 'no_resumable_steps', implemented: true } },
    })

    const missing = reply()
    await v1.handler(request('POST', '/api/creation/v1/jobs/job_x/resume'), missing.res, peer())
    expect(missing.status()).toBe(404)

    // 未知任务取消也显式 404，不落到服务层文案分类，也不会执行取消。
    const cancelMissing = reply()
    await v1.handler(request('POST', '/api/creation/v1/jobs/job_x/cancel'), cancelMissing.res, peer())
    expect(cancelMissing.status()).toBe(404)
    expect(JSON.parse(cancelMissing.body())).toMatchObject({ error: { code: 'NOT_FOUND' } })
    expect(cancelJob).toHaveBeenCalledTimes(1)
  })

  it('keeps write-then-read consistent across the same prefix', async () => {
    const rows: Array<Record<string, unknown>> = []
    const { v1 } = harness((service) => {
      service.create = createStub(vi.fn(async (input: Record<string, unknown>) => {
        const project = { id: String(input.projectId), title: String(input.title) }
        rows.push(project)
        return project
      }))
      service.projects = vi.fn(async () => [...rows])
    })

    const created = reply()
    await v1.handler(request('POST', '/api/creation/v1/projects', {}, { projectId: 'prj_1', title: 'A' }), created.res, peer())
    expect(created.status()).toBe(200)

    const listed = reply()
    await v1.handler(request('GET', '/api/creation/v1/projects'), listed.res, peer())
    expect(JSON.parse(listed.body())).toEqual({ data: { items: [{ id: 'prj_1', title: 'A' }], nextCursor: null } })
  })
})

describe('creation v1 Idempotency-Key', () => {
  it('replays the stored response without executing twice', async () => {
    const create = vi.fn(async () => ({ id: 'prj_1', title: 'A' }))
    const { v1 } = harness((service) => { service.create = createStub(create) })
    const headers = { 'idempotency-key': 'key-1' }

    const first = reply()
    await v1.handler(request('POST', '/api/creation/v1/projects', headers, { projectId: 'prj_1' }), first.res, peer())
    const second = reply()
    await v1.handler(request('POST', '/api/creation/v1/projects', headers, { projectId: 'prj_1' }), second.res, peer())

    expect(create).toHaveBeenCalledTimes(1)
    expect(second.status()).toBe(200)
    expect(second.body()).toBe(first.body())

    // 不同键独立执行。
    const other = reply()
    await v1.handler(request('POST', '/api/creation/v1/projects', { 'idempotency-key': 'key-2' }, { projectId: 'prj_1' }), other.res, peer())
    expect(create).toHaveBeenCalledTimes(2)
  })

  it('serialises concurrent requests with the same key', async () => {
    let calls = 0
    const create = vi.fn(async () => {
      calls += 1
      await new Promise(resolve => setTimeout(resolve, 30))
      return { id: 'prj_1', title: 'A' }
    })
    const { v1 } = harness((service) => { service.create = createStub(create) })
    const headers = { 'idempotency-key': 'same-key' }

    const first = reply()
    const second = reply()
    await Promise.all([
      v1.handler(request('POST', '/api/creation/v1/projects', headers, { projectId: 'prj_1' }), first.res, peer()),
      v1.handler(request('POST', '/api/creation/v1/projects', headers, { projectId: 'prj_1' }), second.res, peer()),
    ])

    expect(calls).toBe(1)
    expect(create).toHaveBeenCalledTimes(1)
    expect(first.status()).toBe(200)
    expect(second.status()).toBe(200)
    expect(second.body()).toBe(first.body())
  })

  it('rejects malformed keys with the error envelope', async () => {
    const { v1 } = harness(() => {})
    const bad = reply()
    await v1.handler(request('POST', '/api/creation/v1/projects', { 'idempotency-key': 'x'.repeat(201) }), bad.res, peer())
    expect(bad.status()).toBe(400)
    expect(JSON.parse(bad.body())).toMatchObject({ error: { code: 'INVALID_REQUEST', retryable: false } })
  })
})

describe('creation v1 write error envelope', () => {
  it('answers unknown paths 404, known paths with wrong methods 405 and conflicts 409', async () => {
    const { v1, service } = harness((service) => {
      service.saveStyleOf = vi.fn(async () => {
        throw contractError({ code: 'CONFLICT', message: '项目 prj_1 不存在：C:\\work\\prj_1', requestId: 'local' })
      })
    })

    const unknown = reply()
    await v1.handler(request('POST', '/api/creation/v1/nope', {}, {}), unknown.res, peer())
    expect(unknown.status()).toBe(404)
    expect(JSON.parse(unknown.body())).toMatchObject({ error: { code: 'NOT_FOUND', message: '接口不存在' } })

    const wrong = reply()
    await v1.handler(request('PATCH', '/api/creation/v1/models', {}, {}), wrong.res, peer())
    expect(wrong.status()).toBe(405)
    expect(JSON.parse(wrong.body())).toMatchObject({ error: { code: 'INVALID_REQUEST', message: '该资源不支持此方法' } })

    const invalid = reply()
    await v1.handler(request('PATCH', '/api/creation/v1/projects/%3Cx'), invalid.res, peer())
    expect(invalid.status()).toBe(400)
    expect(JSON.parse(invalid.body())).toMatchObject({ error: { code: 'INVALID_ID' } })

    // 契约冲突是 409，且路径脱敏。
    const failed = reply()
    await v1.handler(request('PATCH', '/api/creation/v1/projects/prj_1', {}, {}), failed.res, peer())
    const failure = (JSON.parse(failed.body()) as { error: { code: string; message: string } }).error
    expect(failed.status()).toBe(409)
    expect(failure.code).toBe('CONFLICT')
    expect(failure.message).toContain('<path>')
    expect(failure.message).not.toContain('work')

    // 非契约错误仍是 400，同样脱敏。
    service.saveStyleOf = vi.fn(async () => { throw new Error('无法保存 /var/data/prj_1/style.json') })
    const badRequest = reply()
    await v1.handler(request('PATCH', '/api/creation/v1/projects/prj_1', {}, {}), badRequest.res, peer())
    expect(badRequest.status()).toBe(400)
    expect(JSON.parse(badRequest.body())).toMatchObject({
      error: { code: 'INVALID_REQUEST', message: '无法保存 <path>' },
    })
  })

  it('leaves the legacy prefix and its envelope untouched', async () => {
    const create = vi.fn(async () => ({ id: 'prj_1', title: 'A' }))
    const { legacy, v1 } = harness((service) => { service.create = createStub(create) })

    const created = reply()
    await legacy.handler(request('POST', '/api/drama/create', {}, { projectId: 'prj_1' }), created.res, peer())
    expect(created.status()).toBe(200)
    // 旧前缀仍是裸 `{ project }`，不套 `{ data }`。
    expect(JSON.parse(created.body())).toEqual({ project: { id: 'prj_1', title: 'A' } })

    const unknown = reply()
    await v1.handler(request('POST', '/api/creation/v1/nope', {}, {}), unknown.res, peer())
    expect(JSON.parse(unknown.body())).toMatchObject({ error: { code: 'NOT_FOUND' } })
    // 旧错误体没变。
    const legacyUnknown = reply()
    await legacy.handler(request('POST', '/api/drama/nope', {}, {}), legacyUnknown.res, peer())
    expect(JSON.parse(legacyUnknown.body())).toEqual({ error: '接口不存在' })
  })
})
