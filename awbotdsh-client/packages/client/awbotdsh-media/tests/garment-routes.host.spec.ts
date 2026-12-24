/**
 * 3D 服装设计路由（/api/drama 上的 garment-* 动作）：参数校验与转发。
 *
 * 只验证路由层把请求参数字段收敛后交给 CreationService 的对应方法，
 * 不启动真实宿主。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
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

async function setup(overrides: Partial<Record<string, unknown>> = {}): Promise<{ route: DramaRoute; service: CreationService }> {
  const ctx = new Context()
  const routes: DramaRoute[] = []
  ctx.provide('webServer', {
    register(route: DramaRoute) {
      routes.push(route)
      return () => {}
    },
  } as never)
  const service = Object.create(CreationService.prototype) as CreationService
  Object.assign(service, overrides)
  registerRoutes(ctx, service)
  const route = routes.find(candidate => candidate.path === '/api/drama')
  if (route === undefined) throw new Error('media route is missing')
  return { route, service }
}

describe('3D 服装设计路由', () => {
  it('GET garment-env、garment-templates 与 garment-list 转发到服务', async () => {
    const garmentEnv = vi.fn(async () => ({ checkedAt: 't', engineReady: true, viewportReady: true, simulationReady: true, detail: '', ready: true }))
    const garmentTemplates = vi.fn(() => [{ id: 'dress', name: '连衣裙', nameEn: 'Dress', pieceCount: 4 }])
    const garmentList = vi.fn(async (_id: string) => ({ garments: [], broken: [] }))
    const { route } = await setup({ garmentEnv, garmentTemplates, garmentList })
    const envReply = reply()
    await route.handler(request('GET', '/api/drama/garment-env'), envReply.res, peer())
    expect(envReply.status()).toBe(200)
    expect(garmentEnv).toHaveBeenCalledOnce()
    const tplReply = reply()
    await route.handler(request('GET', '/api/drama/garment-templates'), tplReply.res, peer())
    expect(JSON.parse(tplReply.text())).toEqual({ templates: [{ id: 'dress', name: '连衣裙', nameEn: 'Dress', pieceCount: 4 }] })
    const listReply = reply()
    await route.handler(request('GET', '/api/drama/garment-list?id=p1'), listReply.res, peer())
    expect(garmentList).toHaveBeenCalledWith('p1')
  })

  it('POST garment-create 透传模板 id 并返回 { garment }，garment-delete 透传 confirm', async () => {
    const createGarment = vi.fn(async (projectId: string, title: string, templateId: string) => ({ id: 'garment_1', projectId, title, templateId }))
    const deleteGarment = vi.fn(async (_projectId: string, garmentId: string, _confirm: boolean) => ({ deleted: garmentId }))
    const { route } = await setup({ createGarment, deleteGarment })
    const createReply = reply()
    await route.handler(request('POST', '/api/drama/garment-create', { projectId: 'p1', title: '连衣裙', templateId: 'dress' }), createReply.res, peer())
    expect(createReply.status()).toBe(200)
    expect(createGarment).toHaveBeenCalledWith('p1', '连衣裙', 'dress')
    expect(JSON.parse(createReply.text())).toEqual({ garment: { id: 'garment_1', projectId: 'p1', title: '连衣裙', templateId: 'dress' } })

    const deleteReply = reply()
    await route.handler(request('POST', '/api/drama/garment-delete', { projectId: 'p1', garmentId: 'garment_1', confirm: true }), deleteReply.res, peer())
    expect(deleteGarment).toHaveBeenCalledWith('p1', 'garment_1', true)
  })

  it('POST garment-export 拒绝不支持的格式，合法格式转发给服务（含 frame/base64）', async () => {
    const exportGarment = vi.fn(async (input: Record<string, unknown>) => ({ file: 'garment/garment_1/export.glb', url: '/drama-media/p1/garment/garment_1/export.glb', ...input }))
    const { route } = await setup({ exportGarment })
    const bad = reply()
    await route.handler(request('POST', '/api/drama/garment-export', { projectId: 'p1', garmentId: 'garment_1', format: 'exe' }), bad.res, peer())
    expect(bad.status()).toBe(400)
    expect(exportGarment).not.toHaveBeenCalled()

    const good = reply()
    await route.handler(request('POST', '/api/drama/garment-export', { projectId: 'p1', garmentId: 'garment_1', format: 'snapshot', frame: 3, base64: 'AAA' }), good.res, peer())
    expect(good.status()).toBe(200)
    expect(exportGarment).toHaveBeenCalledWith({ projectId: 'p1', garmentId: 'garment_1', format: 'snapshot', frame: 3, base64: 'AAA' })
  })

  it('POST garment-simulate 转发帧数', async () => {
    const simulateGarment = vi.fn(async () => ({ ok: true, frames: 30, pieces: 4, vertices: 1700 }))
    const { route } = await setup({ simulateGarment })
    const simulateReply = reply()
    await route.handler(request('POST', '/api/drama/garment-simulate', { projectId: 'p1', garmentId: 'garment_1', frames: 30 }), simulateReply.res, peer())
    expect(simulateGarment).toHaveBeenCalledWith({ projectId: 'p1', garmentId: 'garment_1', frames: 30 })
  })

  it('GET model3d-catalog 与 POST garment-generate3d 转发到服务', async () => {
    const model3dCatalog = vi.fn(async () => ({
      defaultModel: { provider: 'dsh', model: 'hy3d-2.1' },
      options: [{ id: 'dsh|hy3d-2.1', label: 'DSH / Hunyuan3D 2.1', provider: 'dsh', isDefault: true }],
    }))
    const garmentGenerate3d = vi.fn(async (input: Record<string, unknown>) => ({ ok: true, model: { provider: 'dsh', model: 'hy3d-2.1' }, input }))
    const { route } = await setup({ model3dCatalog, garmentGenerate3d })
    const catalogReply = reply()
    await route.handler(request('GET', '/api/drama/model3d-catalog'), catalogReply.res, peer())
    expect(catalogReply.status()).toBe(200)
    expect(model3dCatalog).toHaveBeenCalledOnce()
    expect((JSON.parse(catalogReply.text()) as { defaultModel: unknown }).defaultModel).toEqual({ provider: 'dsh', model: 'hy3d-2.1' })

    const genReply = reply()
    await route.handler(request('POST', '/api/drama/garment-generate3d', {
      projectId: 'p1', garmentId: 'g1', imageBase64: 'data:image/png;base64,AAAA', mime: 'image/png', prompt: '连衣裙', model: 'dsh|hy3d-2.1',
    }), genReply.res, peer())
    expect(genReply.status()).toBe(200)
    expect(garmentGenerate3d).toHaveBeenCalledWith({
      projectId: 'p1', garmentId: 'g1', imageBase64: 'data:image/png;base64,AAAA', mime: 'image/png', prompt: '连衣裙', model: 'dsh|hy3d-2.1',
    })
  })

  it('POST stage-generate3d 转发到 StageService.generate3d', async () => {
    const stageGenerate3d = vi.fn(async (input: Record<string, unknown>) => ({ ok: true, model: { provider: 'dsh', model: 'hy3d-2.1' }, input }))
    const { route } = await setup({ stageGenerate3d })
    const genReply = reply()
    await route.handler(request('POST', '/api/drama/stage-generate3d', {
      projectId: 'p1', stageId: 's1', imageBase64: 'data:image/png;base64,AAAA', mime: 'image/png', prompt: '椅子',
    }), genReply.res, peer())
    expect(genReply.status()).toBe(200)
    expect(stageGenerate3d).toHaveBeenCalledWith({
      projectId: 'p1', stageId: 's1', imageBase64: 'data:image/png;base64,AAAA', mime: 'image/png', prompt: '椅子',
    })
  })

  it('POST garment-import-model 转发模型 base64 / 格式 / 名称，并返回物件与款式文档', async () => {
    const garmentImportModel = vi.fn(async (input: Record<string, unknown>) => ({
      prop: { id: 'prop_1', name: 'chair', kind: 'model', color: '#ddd8cc', position: [0.55, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true },
      garment: { id: 'g1', input },
    }))
    const { route } = await setup({ garmentImportModel })
    const importReply = reply()
    await route.handler(request('POST', '/api/drama/garment-import-model', {
      projectId: 'p1', garmentId: 'g1', base64: 'Z2xURg==', format: 'glb', name: 'chair.glb',
    }), importReply.res, peer())
    expect(importReply.status()).toBe(200)
    expect(garmentImportModel).toHaveBeenCalledWith({
      projectId: 'p1', garmentId: 'g1', base64: 'Z2xURg==', format: 'glb', name: 'chair.glb',
    })
    const parsed = JSON.parse(importReply.text()) as { prop: { id: string }; garment: { id: string } }
    expect(parsed.prop.id).toBe('prop_1')
    expect(parsed.garment.id).toBe('g1')
  })

  it('非所有者访问返回 403', async () => {
    const garmentEnv = vi.fn(async () => ({}))
    const { route } = await setup({ garmentEnv })
    const forbidden = reply()
    await route.handler(request('GET', '/api/drama/garment-env'), forbidden.res, peer('visitor'))
    expect(forbidden.status()).toBe(403)
    expect(garmentEnv).not.toHaveBeenCalled()
  })
})
