/**
 * 白模 / Previz 服务端基础能力：本机视频导入、列表与删除。
 * 只依赖真实临时目录与小文件，不调用 ffmpeg / Blender。
 */
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { CreationService } from '../src/service.js'
import { defaultSettings } from '../src/settings.js'
import { createProject, loadProject, projectDir } from '../src/store.js'
import { registerRoutes } from '../src/routes.js'
import type { DramaSettings, ProjectState } from '../src/types.js'

let workspaceDir = ''
let sourceDir = ''

beforeEach(async () => {
  workspaceDir = await mkdtemp(join(tmpdir(), 'awbotdsh-white-model-'))
  sourceDir = await mkdtemp(join(tmpdir(), 'awbotdsh-white-model-src-'))
})

afterEach(async () => {
  await rm(workspaceDir, { recursive: true, force: true })
  await rm(sourceDir, { recursive: true, force: true })
})

function service(): CreationService {
  const instance = Object.create(CreationService.prototype) as CreationService
  ;(instance as unknown as { settings: DramaSettings }).settings = { ...defaultSettings(), workspaceDir }
  return instance
}

async function project(): Promise<ProjectState> {
  return createProject(workspaceDir, { id: 'p1', source: '', aspectRatio: '9:16', targetEpisodes: 1, targetBeats: 1 })
}

/** 写一个真实小视频文件（内容不做解码），返回绝对路径。 */
async function clip(name = 'clip.mp4', bytes = 2048): Promise<string> {
  const path = join(sourceDir, name)
  await writeFile(path, Buffer.alloc(bytes, 7))
  return path
}

describe('白模视频导入', () => {
  it('复制到项目 white-model 并写入项目记录，源文件保留', async () => {
    await project()
    const path = await clip('previz-shot.mp4')
    const { asset, duplicated } = await service().importWhiteModel('p1', { path, name: '镜头 A', note: '第一版白模' })

    expect(duplicated).toBe(false)
    expect(asset.id).toMatch(/[0-9a-f-]{8,}/)
    expect(asset.file).toMatch(/^white-model\/.+\.mp4$/)
    expect(asset.name).toBe('镜头 A')
    expect(asset.note).toBe('第一版白模')
    // DTO 不回本机绝对路径；来源路径只留在项目记录里供溯源。
    expect(asset.sourcePath).toBeUndefined()

    const copy = join(projectDir(workspaceDir, 'p1'), asset.file)
    expect((await stat(copy)).size).toBe(2048)
    expect((await stat(path)).isFile()).toBe(true)

    const saved = await loadProject(workspaceDir, 'p1')
    expect(saved.whiteModels?.map(entry => entry.id)).toEqual([asset.id])
    expect(saved.whiteModels?.[0]?.sourcePath).toBe(path)

    const listed = await service().listWhiteModels('p1')
    expect(listed.projectId).toBe('p1')
    expect(listed.whiteModels).toHaveLength(1)
    expect(listed.whiteModels[0]).toMatchObject({ id: asset.id, file: asset.file })
  })

  it('旧项目没有 whiteModels 字段时按空数组读取', async () => {
    await project()
    const raw: unknown = JSON.parse(await readFile(join(projectDir(workspaceDir, 'p1'), 'project.json'), 'utf8'))
    expect(raw).not.toHaveProperty('whiteModels')
    const saved = await loadProject(workspaceDir, 'p1')
    expect(saved.whiteModels).toEqual([])
  })

  it('相对路径直接拒绝', async () => {
    await project()
    await expect(service().importWhiteModel('p1', { path: 'clip.mp4' })).rejects.toThrow(/绝对路径/)
  })

  it('文件不存在时拒绝', async () => {
    await project()
    await expect(service().importWhiteModel('p1', { path: join(sourceDir, 'missing.mp4') })).rejects.toThrow(/不存在/)
  })

  it('扩展名不在 mp4/mov/webm/mkv 时拒绝', async () => {
    await project()
    const path = join(sourceDir, 'script.txt')
    await writeFile(path, 'not a video')
    await expect(service().importWhiteModel('p1', { path })).rejects.toThrow(/不支持的视频格式/)
  })

  it('空文件拒绝', async () => {
    await project()
    const path = join(sourceDir, 'empty.mp4')
    await writeFile(path, '')
    await expect(service().importWhiteModel('p1', { path })).rejects.toThrow(/空文件/)
  })

  it('同一路径重复导入返回已有记录且不产生第二份副本', async () => {
    await project()
    const path = await clip('repeat.mov')
    const first = await service().importWhiteModel('p1', { path })
    const second = await service().importWhiteModel('p1', { path, name: '另一个名字' })

    expect(second.duplicated).toBe(true)
    expect(second.asset.id).toBe(first.asset.id)
    expect(second.asset.name).toBe(first.asset.name)
    expect(await readdir(join(projectDir(workspaceDir, 'p1'), 'white-model'))).toHaveLength(1)
    expect((await service().listWhiteModels('p1')).whiteModels).toHaveLength(1)
  })

  it('同名但不同源文件各生成唯一副本，互不覆盖', async () => {
    await project()
    const a = await clip('same.mp4', 1024)
    const b = join(sourceDir, 'sub')
    await mkdir(b, { recursive: true })
    await writeFile(join(b, 'same.mp4'), Buffer.alloc(4096, 9))

    const first = await service().importWhiteModel('p1', { path: a, name: '同名' })
    const second = await service().importWhiteModel('p1', { path: join(b, 'same.mp4'), name: '同名' })
    expect(second.asset.id).not.toBe(first.asset.id)
    expect(second.asset.file).not.toBe(first.asset.file)
    expect((await service().listWhiteModels('p1')).whiteModels).toHaveLength(2)
  })
})

describe('白模删除', () => {
  it('删除记录与项目内副本', async () => {
    await project()
    const path = await clip('remove.webm')
    const { asset } = await service().importWhiteModel('p1', { path })
    const copy = join(projectDir(workspaceDir, 'p1'), asset.file)

    const result = await service().removeWhiteModel('p1', asset.id)
    expect(result.removed.id).toBe(asset.id)
    await expect(stat(copy)).rejects.toThrow()
    expect((await loadProject(workspaceDir, 'p1')).whiteModels).toEqual([])
    await expect(service().removeWhiteModel('p1', asset.id)).rejects.toThrow(/不存在/)
  })

  it('记录文件指向项目外时拒绝删除且不删除外部文件', async () => {
    await project()
    const outside = join(workspaceDir, 'outside.mp4')
    await writeFile(outside, Buffer.alloc(16, 1))
    const file = join(projectDir(workspaceDir, 'p1'), 'project.json')
    const raw = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    raw.whiteModels = [{ id: 'escape', name: '越界', file: '../outside.mp4', createdAt: new Date().toISOString() }]
    await writeFile(file, JSON.stringify(raw))

    await expect(service().removeWhiteModel('p1', 'escape')).rejects.toThrow(/越界/)
    expect((await stat(outside)).isFile()).toBe(true)
    expect((await loadProject(workspaceDir, 'p1')).whiteModels).toHaveLength(1)
  })
})

describe('白模路由', () => {
  type DramaHandler = WebRoute['handler']
  type DramaPeer = Parameters<DramaHandler>[2]

  function request(method: string, url: string, body?: unknown): IncomingMessage {
    const source = method === 'POST' ? Readable.from([JSON.stringify(body ?? {})]) : Readable.from([])
    return Object.assign(source, { method, url, headers: {} }) as IncomingMessage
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

  it('list / import / remove 转发到服务', async () => {
    const ctx = new Context()
    const routes: Array<{ path: string; handler: DramaHandler }> = []
    ctx.provide('webServer', {
      register(route: { path: string; handler: DramaHandler }) {
        routes.push(route)
        return () => {}
      },
    } as never)
    const fake = Object.create(CreationService.prototype) as CreationService
    const asset = { id: 'w1', name: '镜头 A', file: 'white-model/a.mp4', createdAt: '2026-01-01T00:00:00.000Z' }
    const list = vi.fn(async () => ({ projectId: 'p1', whiteModels: [] }))
    const importModel = vi.fn(async () => ({ asset, duplicated: false }))
    const removeModel = vi.fn(async () => ({ removed: asset }))
    fake.listWhiteModels = list
    fake.importWhiteModel = importModel
    fake.removeWhiteModel = removeModel
    registerRoutes(ctx, fake)
    const media = routes.find(route => route.path === '/api/drama')
    if (media === undefined) throw new Error('media route is missing')
    const peer = { principal: { kind: 'owner' } } as DramaPeer

    const listed = reply()
    await media.handler(request('GET', '/api/drama/white-model/list?id=p1'), listed.res, peer)
    expect(listed.status()).toBe(200)
    expect(list).toHaveBeenCalledWith('p1')

    const imported = reply()
    await media.handler(request('POST', '/api/drama/white-model/import', {
      projectId: 'p1',
      path: '/abs/clip.mp4',
      name: '镜头 A',
      note: '备注',
    }), imported.res, peer)
    expect(imported.status()).toBe(200)
    expect(importModel).toHaveBeenCalledWith('p1', expect.objectContaining({ path: '/abs/clip.mp4', name: '镜头 A', note: '备注' }))

    const removed = reply()
    await media.handler(request('POST', '/api/drama/white-model/remove', { projectId: 'p1', id: 'w1' }), removed.res, peer)
    expect(removed.status()).toBe(200)
    expect(removeModel).toHaveBeenCalledWith('p1', 'w1')
  })
})
