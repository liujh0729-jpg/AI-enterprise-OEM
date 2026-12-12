import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { registerRoutes } from '../src/routes.ts'
import { DramaService } from '../src/service.ts'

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
    const service = Object.create(DramaService.prototype) as DramaService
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
    const service = Object.create(DramaService.prototype) as DramaService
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
    const service = Object.create(DramaService.prototype) as DramaService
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

  it('requires an owner peer for the panel, API, and media without embedding credentials', async () => {
    const ctx = new Context()
    const routes: DramaRoute[] = []
    ctx.provide('webServer', {
      register(route: DramaRoute) {
        routes.push(route)
        return () => {}
      },
    } as never)
    const service = Object.create(DramaService.prototype) as DramaService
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
    const service = Object.create(DramaService.prototype) as DramaService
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
