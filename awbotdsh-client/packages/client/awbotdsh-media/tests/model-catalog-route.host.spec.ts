/**
 * `GET /api/drama/model-catalog` 是纯读接口：路由只把服务层的目录结果原样返回，
 * 不改变既有 `/models`、`/media-models` 的路径与字段。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { CapabilityCatalogPayload } from '../src/models/model-catalog.js'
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

function request(method: string, url: string): IncomingMessage {
  return Object.assign(Readable.from([]), { method, url, headers: {} }) as IncomingMessage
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

const PAYLOAD: CapabilityCatalogPayload = {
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
    global: {} as CapabilityCatalogPayload['modelDefaults']['global'],
    creation: {} as CapabilityCatalogPayload['modelDefaults']['creation'],
  },
  defaults: {
    global: {} as CapabilityCatalogPayload['defaults']['global'],
    creation: {} as CapabilityCatalogPayload['defaults']['creation'],
  },
  resolutionOptions: {
    image: [{ id: '1K', label: '1K', source: 'default', pixels: 1024 }],
    video: [{ id: '720p', label: '720p', source: 'default' }],
  },
  imageSizeOptions: [{ id: '1K', label: '1K', source: 'default', pixels: 1024 }],
  qualityOptions: [{ id: 'high', label: '高清', source: 'default' }],
  optionSource: 'default',
  pickers: {
    image: [{ id: 'seedream-4.0', name: '宿主 / Seedream 4.0', provider: 'host', channel: '宿主', basis: 'model-id' }],
    video: [],
    audio: [],
    music: [],
    asr: [],
    vision: [],
    embedding: [],
    enhance: [],
    threeD: [],
  },
  textModels: [{ id: 'host|deepseek-v4', name: '宿主 / DeepSeek V4' }],
  textSelection: null,
}

describe('drama model-catalog route', () => {
  it('serves the aggregated capability catalog from the service', async () => {
    const ctx = new Context()
    const routes: DramaRoute[] = []
    ctx.provide('webServer', {
      register(route: DramaRoute) {
        routes.push(route)
        return () => {}
      },
    } as never)
    const capabilityCatalog = vi.fn(async () => PAYLOAD)
    const mediaModels = vi.fn(async () => ({ text: null, media: { groups: {} } }))
    const service = Object.create(CreationService.prototype) as CreationService
    service.capabilityCatalog = capabilityCatalog
    service.mediaModels = mediaModels
    registerRoutes(ctx, service)

    const api = routes.find(route => route.path === '/api/drama')
    if (api === undefined) throw new Error('API route is missing')

    const catalogReply = reply()
    await api.handler(request('GET', '/api/drama/model-catalog'), catalogReply.res, peer())
    expect(catalogReply.status()).toBe(200)
    expect(capabilityCatalog).toHaveBeenCalledTimes(1)
    expect(JSON.parse(catalogReply.text())).toEqual(PAYLOAD)

    // 既有媒体目录接口保持原路径可用。
    const mediaReply = reply()
    await api.handler(request('GET', '/api/drama/media-models'), mediaReply.res, peer())
    expect(mediaReply.status()).toBe(200)
    expect(mediaModels).toHaveBeenCalledTimes(1)
  })

  it('keeps rejecting unknown actions', async () => {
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
    const api = routes.find(route => route.path === '/api/drama')
    if (api === undefined) throw new Error('API route is missing')
    const unknown = reply()
    await api.handler(request('GET', '/api/drama/model-catalog-missing'), unknown.res, peer())
    expect(unknown.status()).toBe(404)
  })
})
