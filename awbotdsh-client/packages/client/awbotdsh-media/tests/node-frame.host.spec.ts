/**
 * 画布节点插件框架的宿主侧回归：节点清单与脚本路由、Beat 上下文读写、
 * 节点产物上传/列表/删除，以及通用接口的路由转发。
 *
 * 约束来自设计契约：清单只列安全的单层 .js；Beat 更新只改该 beat 且不动产物路径；
 * 节点产物落在 `node-assets/<nodeId>/`，越界路径一律拒绝。
 */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { beatContextOf, updateBeatContext } from '../src/story/beat-context.ts'
import { listNodeAssets, removeNodeAsset, uploadNodeAsset } from '../src/library/node-assets.ts'
import { registerRoutes } from '../src/routes.ts'
import { CreationService } from '../src/service.ts'
import { createProject, loadProject, projectDir, saveProject } from '../src/store.ts'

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
  return Object.assign(source, { method, url, headers: {} }) as unknown as IncomingMessage
}

function uploadRequest(body: string, name: string): IncomingMessage {
  const source = Readable.from([Buffer.from(body)])
  return Object.assign(source, {
    method: 'POST',
    url: '/api/drama/node-asset/upload',
    headers: { 'x-file-name': encodeURIComponent(name) },
  }) as unknown as IncomingMessage
}

function peer(kind = 'owner'): DramaPeer {
  return { principal: { kind } } as DramaPeer
}

function reply(): { res: ServerResponse; status(): number; text(): string; headers(): Record<string, string> } {
  let status = 0
  let body = ''
  let headerBag: Record<string, string> = {}
  const res = {
    headersSent: false,
    writeHead(code: number, headers?: Record<string, string>) {
      status = code
      headerBag = headers ?? {}
      return this
    },
    end(chunk?: string | Buffer) {
      body += chunk === undefined ? '' : String(chunk)
      return this
    },
  } as ServerResponse
  return { res, status: () => status, text: () => body, headers: () => headerBag }
}

function bootRoutes(): DramaRoute[] {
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
  return routes
}

function routeOf(routes: DramaRoute[], path: string): DramaRoute {
  const route = routes.find(candidate => candidate.path === path)
  if (route === undefined) throw new Error(`${path} route is missing`)
  return route
}

function seedBeat(index: number): Record<string, unknown> {
  return {
    index,
    title: `Beat ${String(index)}`,
    scene: '茶馆',
    characters: ['林夏'],
    action: '推门而入',
    dialogue: [{ speaker: '林夏', text: '来了' }],
    narration: '雨声敲窗',
    imagePrompt: '茶馆 雨夜',
    videoPrompt: '推门而入',
    durationSec: 5,
    frameFile: `ep001/frames/${String(index)}.png`,
  }
}

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-node-frame-'))
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function seedProject(): Promise<void> {
  await createProject(workspace, {
    id: 'p1',
    title: '节点测试',
    source: '雨夜，林夏推门进来。',
    aspectRatio: '16:9',
    targetEpisodes: 1,
    targetBeats: 4,
  })
  const project = await loadProject(workspace, 'p1')
  project.characters = [{
    name: '林夏', aliases: [], role: '主角', age: '20', appearance: '短发', personality: '',
    facePrompt: '', portraitPrompt: '', voiceHint: '',
  }]
  project.episodes = [{
    index: 1,
    title: '第一集',
    summary: '',
    hook: '',
    keyEvents: [],
    story: '',
    beats: [seedBeat(1), seedBeat(2)] as never,
    stages: { story: 'pending', script: 'pending', media: 'pending', compose: 'pending' },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }]
  await saveProject(workspace, project)
}

describe('节点脚本清单与静态路由', () => {
  it('清单只返回 panel/nodes 下的安全 .js，不拦内置节点', async () => {
    const routes = bootRoutes()
    const manifest = routeOf(routes, '/drama/nodes/manifest')
    const manifestReply = reply()
    await manifest.handler(request('GET', '/drama/nodes/manifest'), manifestReply.res, peer())
    expect(manifestReply.status()).toBe(200)
    const files = (JSON.parse(manifestReply.text()) as { files: string[] }).files
    expect(files).toContain('beat-context.js')
    for (const file of files) expect(file).toMatch(/^[a-z0-9][a-z0-9_-]*\.js$/)
    expect(files.some(file => file.includes('/') || file.includes('..'))).toBe(false)
  })

  it('节点脚本按白名单直出；越界或非 .js 名字返回 404', async () => {
    const routes = bootRoutes()
    const scripts = routeOf(routes, '/drama/nodes')

    const ok = reply()
    await scripts.handler(request('GET', '/drama/nodes/beat-context.js'), ok.res, peer())
    expect(ok.status()).toBe(200)
    expect(ok.headers()['content-type']).toContain('text/javascript')
    expect(ok.text()).toContain('DP.registerNode')

    for (const url of [
      '/drama/nodes/%2e%2e%2fpanel%2fcore.js',
      '/drama/nodes/beat-context.txt',
      '/drama/nodes/nested/beat-context.js',
      '/drama/nodes/missing.js',
    ]) {
      const denied = reply()
      await scripts.handler(request('GET', url), denied.res, peer())
      expect(denied.status()).toBe(404)
    }
  })

  it('节点清单与脚本只对宿主所有者开放', async () => {
    const routes = bootRoutes()
    for (const path of ['/drama/nodes/manifest', '/drama/nodes']) {
      const route = routeOf(routes, path)
      expect(route.auth).toBe('required')
      const denied = reply()
      await route.handler(request('GET', '/drama/nodes/beat-context.js'), denied.res, peer('guest'))
      expect(denied.status()).toBe(403)
    }
  })
})

describe('Beat 上下文接口', () => {
  it('读取一个 beat 的文案、场景、时间与身份提示', async () => {
    await seedProject()
    const project = await loadProject(workspace, 'p1')
    const context = beatContextOf(project, '1', '1')
    expect(context.projectId).toBe('p1')
    expect(context.title).toBe('Beat 1')
    expect(context.scene).toBe('茶馆')
    expect(context.timeOfDay).toBe('')
    expect(context.dialogue).toEqual([{ speaker: '林夏', text: '来了' }])
    expect(context.identityHints[0]).toContain('林夏')
    expect(context.identityHints[0]).toContain('主角')
  })

  it('项目 / 集 / Beat 不存在或序号非法时报可操作的错误', async () => {
    await seedProject()
    const project = await loadProject(workspace, 'p1')
    expect(() => beatContextOf(project, 9, 1)).toThrow(/第 9 集不存在/)
    expect(() => beatContextOf(project, 1, 9)).toThrow(/Beat 不存在/)
    expect(() => beatContextOf(project, 0, 1)).toThrow(/正整数/)
    expect(() => beatContextOf(project, 1, 'x')).toThrow(/正整数/)
    await expect(updateBeatContext(workspace, 'p1', { episode: 1, beat: 1, durationSec: 0 })).rejects.toThrow(/durationSec/)
    await expect(updateBeatContext(workspace, 'p1', { episode: 1, beat: 9, title: 'x' })).rejects.toThrow(/Beat 不存在/)
  })

  it('只改该 beat 的允许字段，产物路径与其它 beat 不受影响', async () => {
    await seedProject()
    const updated = await updateBeatContext(workspace, 'p1', {
      episode: 1,
      beat: 1,
      title: '雨夜推门',
      scene: '旧茶馆',
      timeOfDay: '深夜',
      narration: '雨停了一瞬',
      imagePrompt: '茶馆 霓虹',
      videoPrompt: '门被推开',
      durationSec: 7,
      characters: '林夏、老周',
      props: '油纸伞，怀表',
      dialogue: '林夏：有人吗？\n老周：来得正好',
    })
    expect(updated.title).toBe('雨夜推门')
    expect(updated.durationSec).toBe(7)
    expect(updated.characters).toEqual(['林夏', '老周'])
    expect(updated.props).toEqual(['油纸伞', '怀表'])
    expect(updated.dialogue).toEqual([
      { speaker: '林夏', text: '有人吗？' },
      { speaker: '老周', text: '来得正好' },
    ])

    const project = await loadProject(workspace, 'p1')
    const beat = project.episodes[0]!.beats[0]!
    const extra = beat as unknown as { timeOfDay?: string; props?: string[] }
    expect(extra.timeOfDay).toBe('深夜')
    expect(extra.props).toEqual(['油纸伞', '怀表'])
    expect(beat.frameFile).toBe('ep001/frames/1.png')
    expect(project.episodes[0]!.beats[1]!.title).toBe('Beat 2')
  })

  it('服务与路由转发 beat-context 的读写参数', async () => {
    const ctx = new Context()
    const routes: DramaRoute[] = []
    ctx.provide('webServer', {
      register(route: DramaRoute) { routes.push(route); return () => {} },
    } as never)
    const beatContextOfMock = vi.fn(async () => ({ beatContext: {} }))
    const saveBeatContextOf = vi.fn(async () => ({ beatContext: {} }))
    const service = Object.create(CreationService.prototype) as CreationService
    service.beatContextOf = beatContextOfMock
    service.saveBeatContextOf = saveBeatContextOf
    registerRoutes(ctx, service)
    const api = routeOf(routes, '/api/drama')

    const read = reply()
    await api.handler(request('GET', '/api/drama/beat-context?id=p1&episode=2&beat=3'), read.res, peer())
    expect(read.status()).toBe(200)
    expect(beatContextOfMock).toHaveBeenCalledWith('p1', '2', '3')

    const write = reply()
    await api.handler(request('POST', '/api/drama/beat-context', { projectId: 'p1', episode: 1, beat: 1, title: 'x' }), write.res, peer())
    expect(write.status()).toBe(200)
    expect(saveBeatContextOf).toHaveBeenCalledWith('p1', { projectId: 'p1', episode: 1, beat: 1, title: 'x' })
  })
})

describe('节点产物接口', () => {
  it('上传落盘到 node-assets/<nodeId>/，列表可见，删除后文件消失', async () => {
    await seedProject()
    const entry = await uploadNodeAsset(uploadRequest('fake-png-bytes', '参考 图.png'), workspace, 'p1', 'beat-context', '参考 图.png')
    expect(entry.file.startsWith('node-assets/beat-context/')).toBe(true)
    expect((await stat(join(projectDir(workspace, 'p1'), entry.file))).isFile()).toBe(true)

    const listed = await listNodeAssets(workspace, 'p1', 'beat-context')
    expect(listed.map(row => row.id)).toEqual([entry.id])

    const removed = await removeNodeAsset(workspace, 'p1', 'beat-context', entry.id)
    expect(removed.removed.id).toBe(entry.id)
    expect(await listNodeAssets(workspace, 'p1', 'beat-context')).toEqual([])
    await expect(stat(join(projectDir(workspace, 'p1'), entry.file))).rejects.toThrow()
    await expect(removeNodeAsset(workspace, 'p1', 'beat-context', entry.id)).rejects.toThrow(/不存在/)
  })

  it('非法 nodeId、坏索引与越界路径都被拒绝', async () => {
    await seedProject()
    await expect(uploadNodeAsset(uploadRequest('x', 'a.png'), workspace, 'p1', '../escape', 'a.png')).rejects.toThrow(/不合法/)
    await expect(listNodeAssets(workspace, 'p1', 'Beat-Context')).rejects.toThrow(/不合法/)
    await expect(removeNodeAsset(workspace, 'p1', 'beat-context', '')).rejects.toThrow(/id/)

    // 索引被篡改成越界路径时，读取直接丢弃；删除也不会命中。
    const dir = join(projectDir(workspace, 'p1'), 'node-assets', 'beat-context')
    const bad = [{
      id: 'evil',
      name: 'evil.png',
      file: 'node-assets/beat-context/../../project.json',
      bytes: 1,
      createdAt: new Date().toISOString(),
    }]
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'index.json'), JSON.stringify(bad), 'utf8')
    expect(await listNodeAssets(workspace, 'p1', 'beat-context')).toEqual([])
    await expect(removeNodeAsset(workspace, 'p1', 'beat-context', 'evil')).rejects.toThrow(/不存在/)
    expect((await readFile(join(projectDir(workspace, 'p1'), 'project.json'), 'utf8')).length).toBeGreaterThan(0)
  })

  it('路由转发节点产物的上传、列表与删除', async () => {
    const ctx = new Context()
    const routes: DramaRoute[] = []
    ctx.provide('webServer', {
      register(route: DramaRoute) { routes.push(route); return () => {} },
    } as never)
    const listNodeAssetsOf = vi.fn(async () => ({ projectId: 'p1', entries: [] }))
    const uploadNodeAssetOf = vi.fn(async () => ({ projectId: 'p1', entry: { id: 'a' } }))
    const removeNodeAssetOf = vi.fn(async () => ({ projectId: 'p1', removed: { id: 'a' } }))
    const service = Object.create(CreationService.prototype) as CreationService
    service.listNodeAssetsOf = listNodeAssetsOf
    service.uploadNodeAssetOf = uploadNodeAssetOf
    service.removeNodeAssetOf = removeNodeAssetOf
    registerRoutes(ctx, service)
    const api = routeOf(routes, '/api/drama')

    const list = reply()
    await api.handler(request('GET', '/api/drama/node-asset/list?id=p1&nodeId=beat-context'), list.res, peer())
    expect(list.status()).toBe(200)
    expect(listNodeAssetsOf).toHaveBeenCalledWith('p1', 'beat-context')

    const uploadReq = Object.assign(Readable.from([Buffer.from('bytes')]), {
      method: 'POST',
      url: '/api/drama/node-asset/upload?projectId=p1&nodeId=beat-context',
      headers: { 'x-file-name': encodeURIComponent('参考图.png') },
    }) as unknown as IncomingMessage
    const upload = reply()
    await api.handler(uploadReq, upload.res, peer())
    expect(upload.status()).toBe(200)
    expect(uploadNodeAssetOf).toHaveBeenCalledWith(uploadReq, 'p1', 'beat-context', '参考图.png')

    const remove = reply()
    await api.handler(request('POST', '/api/drama/node-asset/remove', { projectId: 'p1', nodeId: 'beat-context', id: 'a' }), remove.res, peer())
    expect(remove.status()).toBe(200)
    expect(removeNodeAssetOf).toHaveBeenCalledWith('p1', 'beat-context', 'a')
  })
})
