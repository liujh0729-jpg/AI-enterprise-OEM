import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { JobId, JobSpec, JobView } from '@deepseek-ai/dsh-jobs'
import { describe, expect, it, vi } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { JobProjects, submitJob, type JobStarter } from '../src/jobs-adapters.ts'
import { registerRoutes } from '../src/routes.ts'
import { CreationService } from '../src/service.ts'

type DramaHandler = WebRoute['handler']
type DramaPeer = Parameters<DramaHandler>[2]

interface DramaRoute {
  kind: string
  path: string
  auth?: string
  handler: DramaHandler
}

function request(method: string, url: string, body?: unknown): IncomingMessage {
  const source = method === 'POST' ? Readable.from([JSON.stringify(body ?? {})]) : Readable.from([])
  return Object.assign(source, { method, url, headers: {} }) as IncomingMessage
}

function peer(kind = 'owner'): DramaPeer {
  return { principal: { kind } } as DramaPeer
}

function reply(): { res: ServerResponse; status(): number; text(): string } {
  let status = 0
  let body = ''
  const res = {
    headersSent: false,
    writeHead(code: number) {
      status = code
      return this
    },
    end(chunk?: string) {
      body += chunk ?? ''
      return this
    },
  } as ServerResponse
  return { res, status: () => status, text: () => body }
}

describe('drama media route', () => {
  it('forwards enhancement resolution and engine to the service', async () => {
    const ctx = new Context()
    const routes: DramaRoute[] = []
    const startMedia = vi.fn((_id: string, _kind: string, _options?: Record<string, unknown>): Record<string, unknown> => ({
      id: 'job_test', projectId: 'project', type: 'enhance', status: 'running',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      progress: { done: 0, total: 1, label: '准备中' }, log: [],
    }))
    ctx.provide('webServer', {
      register(route: DramaRoute) {
        routes.push(route)
        return () => {}
      },
    } as never)
    const service = Object.create(CreationService.prototype) as CreationService
    service.startMedia = startMedia
    registerRoutes(ctx, service)
    const panel = routes.find(route => route.path === '/drama')
    if (panel === undefined) throw new Error('panel route is missing')
    const panelReply = reply()
    await panel.handler(request('GET', '/drama'), panelReply.res, peer())
    expect(panelReply.text()).not.toContain('drama-token')
    const media = routes.find(route => route.path === '/api/drama')
    if (media === undefined) throw new Error('media route is missing')
    const mediaReply = reply()
    await media.handler(request('POST', '/api/drama/media', {
      projectId: 'project',
      kind: 'enhance',
      resolution: '1080p',
      engine: 'local',
      force: true,
    }), mediaReply.res, peer())
    expect(mediaReply.status()).toBe(200)
    expect(startMedia).toHaveBeenCalledWith('project', 'enhance', {
      resolution: '1080p',
      engine: 'local',
      force: true,
    })
  })

  it('forwards compose resolution and engine to the service', async () => {
    const ctx = new Context()
    const routes: DramaRoute[] = []
    const startMedia = vi.fn((_id: string, _kind: string, _options?: Record<string, unknown>): Record<string, unknown> => ({
      id: 'job_test', projectId: 'project', type: 'compose', status: 'running',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      progress: { done: 0, total: 1, label: '准备中' }, log: [],
    }))
    ctx.provide('webServer', {
      register(route: DramaRoute) {
        routes.push(route)
        return () => {}
      },
    } as never)
    const service = Object.create(CreationService.prototype) as CreationService
    service.startMedia = startMedia
    registerRoutes(ctx, service)
    const media = routes.find(route => route.path === '/api/drama')
    if (media === undefined) throw new Error('media route is missing')
    const mediaReply = reply()
    await media.handler(request('POST', '/api/drama/media', {
      projectId: 'project',
      kind: 'compose',
      resolution: '720p',
      engine: 'volc',
    }), mediaReply.res, peer())
    expect(mediaReply.status()).toBe(200)
    expect(startMedia).toHaveBeenCalledWith('project', 'compose', { resolution: '720p', engine: 'volc' })
  })

  it('forwards node params untouched so the service can whitelist them', async () => {
    const ctx = new Context()
    const routes: DramaRoute[] = []
    const startMedia = vi.fn((_id: string, _kind: string, _options?: Record<string, unknown>): Record<string, unknown> => ({
      id: 'job_test', projectId: 'project', type: 'video', status: 'running',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      progress: { done: 0, total: 1, label: '准备中' }, log: [],
    }))
    ctx.provide('webServer', {
      register(route: DramaRoute) {
        routes.push(route)
        return () => {}
      },
    } as never)
    const service = Object.create(CreationService.prototype) as CreationService
    service.startMedia = startMedia
    registerRoutes(ctx, service)
    const media = routes.find(route => route.path === '/api/drama')
    if (media === undefined) throw new Error('media route is missing')
    const params = { prompt: '海边日落', resolution: '1080p', durationSec: 5 }
    const mediaReply = reply()
    await media.handler(request('POST', '/api/drama/media', {
      projectId: 'project',
      kind: 'videos',
      params,
    }), mediaReply.res, peer())
    expect(mediaReply.status()).toBe(200)
    expect(startMedia).toHaveBeenCalledWith('project', 'videos', { params })
  })

  it('rejects invalid plan and run discriminators before calling the service', async () => {
    const ctx = new Context()
    const routes: DramaRoute[] = []
    ctx.provide('webServer', {
      register(route: DramaRoute) {
        routes.push(route)
        return () => {}
      },
    } as never)
    const service = Object.create(CreationService.prototype) as CreationService
    const startPlan = vi.fn((_id: string, _kind: 'characters' | 'scenes' | 'props') => { throw new Error('plan should not run') })
    const startRun = vi.fn((_id: string, _options?: Record<string, unknown>) => { throw new Error('run should not run') })
    service.startPlan = startPlan
    service.startRun = startRun
    registerRoutes(ctx, service)
    const api = routes.find(route => route.path === '/api/drama')
    if (api === undefined) throw new Error('media route is missing')

    for (const [action, body, message] of [
      ['plan', { projectId: 'project', kind: 'invalid' }, 'kind 只能是 characters / scenes / props'],
      ['run', { projectId: 'project', through: 'invalid' }, 'through 只能是 text / media / final'],
    ] as const) {
      const apiReply = reply()
      await api.handler(request('POST', `/api/drama/${action}`, body), apiReply.res, peer())
      expect(apiReply.status()).toBe(400)
      expect(JSON.parse(apiReply.text())).toEqual({ error: message })
    }
    expect(startPlan).not.toHaveBeenCalled()
    expect(startRun).not.toHaveBeenCalled()
  })

  it('forwards project style updates and automation cancel ids', async () => {
    const ctx = new Context()
    const routes: DramaRoute[] = []
    ctx.provide('webServer', {
      register(route: DramaRoute) {
        routes.push(route)
        return () => {}
      },
    } as never)
    const saveStyleOf = vi.fn(async () => ({ project: {}, style: {} }))
    const cancelAipddCutAutomation = vi.fn(async () => ({ automation: {}, cancel: 'requested' }))
    const service = Object.create(CreationService.prototype) as CreationService
    service.saveStyleOf = saveStyleOf
    service.cancelAipddCutAutomation = cancelAipddCutAutomation
    registerRoutes(ctx, service)
    const api = routes.find(route => route.path === '/api/drama')
    if (api === undefined) throw new Error('API route is missing')

    const styleBody = {
      projectId: 'project',
      aspectRatio: '16:9',
      targetEpisodes: 24,
      targetBeats: 30,
      genre: '悬疑',
    }
    const styleReply = reply()
    await api.handler(request('POST', '/api/drama/style', styleBody), styleReply.res, peer())
    expect(styleReply.status()).toBe(200)
    expect(saveStyleOf).toHaveBeenCalledWith('project', styleBody)

    const cancelReply = reply()
    await api.handler(request('POST', '/api/drama/aipddcut/automation/cancel', { id: 'vcauto-abc123' }), cancelReply.res, peer())
    expect(cancelReply.status()).toBe(200)
    expect(cancelAipddCutAutomation).toHaveBeenCalledWith('vcauto-abc123')
  })

  it('forwards NLE export requests to the service', async () => {
    const ctx = new Context()
    const routes: DramaRoute[] = []
    ctx.provide('webServer', {
      register(route: DramaRoute) {
        routes.push(route)
        return () => {}
      },
    } as never)
    const aipddcutNleExport = vi.fn(async () => ({ ok: true, format: 'edl', content: 'TITLE: x', extension: '.edl' }))
    const service = Object.create(CreationService.prototype) as CreationService
    service.aipddcutNleExport = aipddcutNleExport
    registerRoutes(ctx, service)
    const api = routes.find(route => route.path === '/api/drama')
    if (api === undefined) throw new Error('API route is missing')

    const body = { projectId: 'project-1', format: 'edl' }
    const exported = reply()
    await api.handler(request('POST', '/api/drama/aipddcut/nle-export', body), exported.res, peer())
    expect(exported.status()).toBe(200)
    expect(aipddcutNleExport).toHaveBeenCalledWith(body)
    expect(JSON.parse(exported.text())).toMatchObject({ ok: true, format: 'edl' })
  })

  it('requires an owner peer for the panel, API, and media without embedding credentials', async () => {
    const ctx = new Context()
    const routes: DramaRoute[] = []
    ctx.provide('webServer', {
      register(route: DramaRoute) {
        routes.push(route)
        return () => {}
      },
    } as never)
    const service = Object.create(CreationService.prototype) as CreationService
    registerRoutes(ctx, service)
    expect(routes.length).toBeGreaterThan(0)
    for (const route of routes) {
      if (route.path === '/drama-asset') expect(route.auth).toBe('anonymous')
      else expect(route.auth).toBe('required')
    }

    for (const path of ['/drama', '/api/drama', '/drama-media']) {
      const route = routes.find(candidate => candidate.path === path)
      if (route === undefined) throw new Error(`${path} route is missing`)
      for (const admitted of [undefined, peer('guest')]) {
        const denied = reply()
        await route.handler(request('GET', path), denied.res, admitted)
        expect(denied.status()).toBe(403)
      }
    }

    const panel = routes.find(route => route.path === '/drama')
    if (panel === undefined) throw new Error('panel route is missing')
    const allowed = reply()
    await panel.handler(request('GET', '/drama'), allowed.res, peer())
    expect(allowed.status()).toBe(200)
    expect(allowed.text()).not.toContain('drama-token')
    expect(allowed.text()).not.toContain('__DRAMA_TOKEN__')
  })

  it('serves and saves per-project prompt presets', async () => {
    const ctx = new Context()
    const routes: DramaRoute[] = []
    ctx.provide('webServer', {
      register(route: DramaRoute) {
        routes.push(route)
        return () => {}
      },
    } as never)
    const payload = { projectId: 'project', items: [] }
    const promptPresets = vi.fn(async () => payload)
    const savePromptPreset = vi.fn(async () => payload)
    const service = Object.create(CreationService.prototype) as CreationService
    service.promptPresets = promptPresets
    service.savePromptPreset = savePromptPreset
    registerRoutes(ctx, service)
    const api = routes.find(route => route.path === '/api/drama')
    if (api === undefined) throw new Error('API route is missing')

    const read = reply()
    await api.handler(request('GET', '/api/drama/prompt-presets?id=project'), read.res, peer())
    expect(read.status()).toBe(200)
    expect(promptPresets).toHaveBeenCalledWith('project')

    const write = reply()
    await api.handler(request('POST', '/api/drama/prompt-presets', {
      projectId: 'project',
      key: 'story.style',
      value: '悬疑压迫感',
    }), write.res, peer())
    expect(write.status()).toBe(200)
    expect(savePromptPreset).toHaveBeenCalledWith('project', 'story.style', '悬疑压迫感', false)

    const reset = reply()
    await api.handler(request('POST', '/api/drama/prompt-presets', {
      projectId: 'project',
      key: 'story.style',
      reset: true,
    }), reset.res, peer())
    expect(reset.status()).toBe(200)
    expect(savePromptPreset).toHaveBeenCalledWith('project', 'story.style', undefined, true)
  })
})

/** 注册表替身：start 同步跑 spec，list/get 返回投影，标签只由 spec 决定。 */
function jobRegistry(): JobStarter & { views: JobView[] } {
  const views: JobView[] = []
  const viewOf = (id: JobId): JobView => {
    const found = views.find(view => view.id === id)
    if (found === undefined) throw new Error(`unknown job ${String(id)}`)
    return found
  }
  return {
    views,
    start(spec: JobSpec): JobId {
      const id = `drama-${views.length + 1}` as JobId
      views.push({ id, kind: 'drama', label: spec.label, status: 'running', startedAt: 1, output: { total: 0, earliest: 0 } })
      spec.run({ id, append: () => undefined, updateProgress: () => undefined })
      return id
    },
    list: () => views.map(view => ({ ...view })),
    get: (id: JobId) => ({ ...viewOf(id) }),
    kill: () => 'already-finished' as const,
    attachController: () => () => {},
  }
}

function stubService(jobs: JobStarter, projects: JobProjects): CreationService {
  const service = Object.create(CreationService.prototype) as CreationService
  Object.assign(service, { jobs, projectsCache: projects })
  return service
}

describe('drama job status', () => {
  it('groups jobs by the explicit registration, not by the label', () => {
    const jobs = jobRegistry()
    const projects = new JobProjects()
    submitJob(jobs, { label: '小说解析', projectId: 'prj-a', projects, work: async () => null })
    // 标签里带方括号等特殊字符也不影响归属：登记表说了算。
    submitJob(jobs, { label: '第[2]集 人物定妆照', projectId: 'prj-a', projects, work: async () => null })
    submitJob(jobs, { label: '配音', projectId: 'prj-b', projects, work: async () => null })
    const service = stubService(jobs, projects)

    const forA = service.status('prj-a') as { jobs: Array<Record<string, unknown>> }
    expect(forA.jobs.map(job => job.id)).toEqual(['drama-1', 'drama-2'])
    expect(forA.jobs.map(job => job.projectId)).toEqual(['prj-a', 'prj-a'])
    expect(forA.jobs.map(job => job.label)).toEqual(['[prj-a] 小说解析', '[prj-a] 第[2]集 人物定妆照'])

    const single = service.status(undefined, 'drama-2') as { job: Record<string, unknown> }
    expect(single.job).toMatchObject({ id: 'drama-2', projectId: 'prj-a', projectIdKnown: true })

    const all = service.status() as { jobs: Array<Record<string, unknown>> }
    expect(all.jobs.map(job => job.projectId)).toEqual(['prj-a', 'prj-a', 'prj-b'])
  })

  it('keeps unregistered jobs listed while marking their project unknown', () => {
    const jobs = jobRegistry()
    const projects = new JobProjects()
    // 旧任务/重启后的任务：没有登记，标签里的 `[prj-a]` 不参与反解。
    submitJob(jobs, { label: '[prj-a] 旧任务', work: async () => null })
    const service = stubService(jobs, projects)

    const all = service.status() as { jobs: Array<Record<string, unknown>> }
    expect(all.jobs).toHaveLength(1)
    expect(all.jobs[0]).toMatchObject({ id: 'drama-1', projectId: '', projectIdKnown: false })

    const forA = service.status('prj-a') as { jobs: unknown[] }
    expect(forA.jobs).toEqual([])
  })
})
