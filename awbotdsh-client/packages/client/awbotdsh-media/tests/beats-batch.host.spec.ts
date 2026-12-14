/**
 * Beat 批量写回与分镜重排的宿主侧回归。
 *
 * 约束来自接口契约：
 * - `POST /api/drama/beats/patch` 最多 200 条，允许单 Beat 的全部文案字段 + 项目内相对产物路径；
 *   产物路径必须真实存在且不越出项目目录；任一 patch 失败整批拒绝并带 `patches[i]` 索引。
 * - `POST /api/drama/beats/reorder` 的 `order` 必须是本集现有 Beat 序号的完整排列（可省略 removed），
 *   删除后 `beat.index` 从 1 连续重编号；重复 / 缺项 / 越界一律拒绝。
 * - `POST /api/drama/research` 只转发选题研究，不伪造计费结果。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { patchBeats, reorderBeats } from '../src/story/beat-context.ts'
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
    end(chunk?: string | Buffer) {
      body += chunk === undefined ? '' : String(chunk)
      return this
    },
  } as ServerResponse
  return { res, status: () => status, text: () => body }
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
  workspace = await mkdtemp(join(tmpdir(), 'drama-beats-batch-'))
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function seedProject(): Promise<void> {
  await createProject(workspace, {
    id: 'p1',
    title: '批量写回测试',
    source: '雨夜，林夏推门进来。',
    aspectRatio: '16:9',
    targetEpisodes: 2,
    targetBeats: 3,
  })
  const project = await loadProject(workspace, 'p1')
  const stages = { story: 'pending', script: 'pending', media: 'pending', compose: 'pending' } as const
  const now = new Date().toISOString()
  project.episodes = [
    {
      index: 1, title: '第一集', summary: '', hook: '', keyEvents: [], story: '',
      beats: [seedBeat(1), seedBeat(2), seedBeat(3)] as never,
      stages: { ...stages }, createdAt: now, updatedAt: now,
    },
    {
      index: 2, title: '第二集', summary: '', hook: '', keyEvents: [], story: '',
      beats: [seedBeat(1)] as never,
      stages: { ...stages }, createdAt: now, updatedAt: now,
    },
  ]
  await saveProject(workspace, project)
}

async function seedAudio(name = 'a.mp3'): Promise<string> {
  const dir = join(projectDir(workspace, 'p1'), 'ep001', 'audio')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, name), 'fake-audio', 'utf8')
  return `ep001/audio/${name}`
}

function bootRoutes(service?: CreationService): DramaRoute[] {
  const ctx = new Context()
  const routes: DramaRoute[] = []
  ctx.provide('webServer', {
    register(route: DramaRoute) {
      routes.push(route)
      return () => {}
    },
  } as never)
  registerRoutes(ctx, service ?? (Object.create(CreationService.prototype) as CreationService))
  return routes
}

function routeOf(routes: DramaRoute[], path: string): DramaRoute {
  const route = routes.find(candidate => candidate.path === path)
  if (route === undefined) throw new Error(`${path} route is missing`)
  return route
}

describe('批量 Beat 写回', () => {
  it('一次写多条的文案字段与项目内产物路径，只改对应 beat', async () => {
    await seedProject()
    const audio = await seedAudio()
    const result = await patchBeats(workspace, 'p1', {
      patches: [
        { episode: 1, beat: 1, fields: { title: '雨夜推门', audioFile: audio, characters: '林夏、老周' } },
        { episode: 1, beat: 2, fields: { durationSec: 9, videoFile: audio } },
        { episode: 2, beat: 1, fields: { narration: '另一集' } },
      ],
    })
    expect(result.projectId).toBe('p1')
    expect(result.applied).toEqual([
      { episode: 1, beat: 1 },
      { episode: 1, beat: 2 },
      { episode: 2, beat: 1 },
    ])

    const project = await loadProject(workspace, 'p1')
    const first = project.episodes[0]!.beats[0]!
    expect(first.title).toBe('雨夜推门')
    expect(first.audioFile).toBe(audio)
    expect(first.characters).toEqual(['林夏', '老周'])
    expect(first.frameFile).toBe('ep001/frames/1.png')
    const second = project.episodes[0]!.beats[1]!
    expect(second.durationSec).toBe(9)
    expect(second.videoFile).toBe(audio)
    expect(second.title).toBe('Beat 2')
    expect(project.episodes[0]!.beats[2]!.title).toBe('Beat 3')
    expect(project.episodes[1]!.beats[0]!.narration).toBe('另一集')

    const summary = result.episodes
    expect(summary.map(episode => episode.index)).toEqual([1, 2])
    expect(summary[0]!.beats[0]!.audioFile).toBe(audio)
    expect(summary[0]!.beats[2]!.index).toBe(3)
    expect(summary[1]!.beats[0]!.title).toBe('Beat 1')
  })

  it('空串清空产物路径，只影响该 beat', async () => {
    await seedProject()
    const audio = await seedAudio()
    await patchBeats(workspace, 'p1', { patches: [{ episode: 1, beat: 1, fields: { audioFile: audio } }] })
    await patchBeats(workspace, 'p1', { patches: [{ episode: 1, beat: 1, fields: { audioFile: '' } }] })
    const project = await loadProject(workspace, 'p1')
    expect(project.episodes[0]!.beats[0]!.audioFile).toBeUndefined()
  })

  it('产物路径越界 / 绝对路径 / 不存在时整批拒绝并给出索引', async () => {
    await seedProject()
    const before = await loadProject(workspace, 'p1')
    expect(before.episodes[0]!.beats[0]!.title).toBe('Beat 1')

    await expect(patchBeats(workspace, 'p1', {
      patches: [
        { episode: 1, beat: 1, fields: { title: '不会生效' } },
        { episode: 1, beat: 2, fields: { audioFile: '../project.json' } },
      ],
    })).rejects.toThrow(/patches\[1\].*不能包含 \.\./)

    await expect(patchBeats(workspace, 'p1', {
      patches: [{ episode: 1, beat: 1, fields: { frameFile: join(workspace, 'p1', 'project.json') } }],
    })).rejects.toThrow(/patches\[0\].*只接受项目内相对路径/)

    await expect(patchBeats(workspace, 'p1', {
      patches: [{ episode: 1, beat: 1, fields: { videoFile: 'ep001/videos/missing.mp4' } }],
    })).rejects.toThrow(/patches\[0\].*(不存在|不在项目目录内)/)

    // 前几条合法也不会落下半批数据。
    const after = await loadProject(workspace, 'p1')
    expect(after.episodes[0]!.beats[0]!.title).toBe('Beat 1')
    expect(after.episodes[0]!.beats[1]!.audioFile).toBeUndefined()
  })

  it('未知字段、越界时长、不存在的 beat 与超过 200 条都带索引拒绝', async () => {
    await seedProject()
    await expect(patchBeats(workspace, 'p1', {
      patches: [{ episode: 1, beat: 1, fields: { updatedAt: 'now' } }],
    })).rejects.toThrow(/patches\[0\].*不支持的字段：updatedAt/)
    await expect(patchBeats(workspace, 'p1', {
      patches: [{ episode: 1, beat: 1, fields: {} }, { episode: 1, beat: 1, fields: { durationSec: 0 } }],
    })).rejects.toThrow(/patches\[1\].*durationSec/)
    await expect(patchBeats(workspace, 'p1', {
      patches: [{ episode: 1, beat: 9, fields: { title: 'x' } }],
    })).rejects.toThrow(/patches\[0\].*Beat 不存在/)
    await expect(patchBeats(workspace, 'p1', {
      patches: [{ episode: 9, beat: 1, fields: { title: 'x' } }],
    })).rejects.toThrow(/patches\[0\].*第 9 集不存在/)

    const tooMany = Array.from({ length: 201 }, () => ({ episode: 1, beat: 1, fields: { title: 'x' } }))
    await expect(patchBeats(workspace, 'p1', { patches: tooMany })).rejects.toThrow(/最多写回 200 条/)
    await expect(patchBeats(workspace, 'p1', { patches: [] })).rejects.toThrow(/非空数组/)
    await expect(patchBeats(workspace, 'p1', { patches: 'x' })).rejects.toThrow(/非空数组/)
  })
})

describe('分镜重排 / 删除', () => {
  it('按 order 重排并返回整集', async () => {
    await seedProject()
    const result = await reorderBeats(workspace, 'p1', { episode: 1, order: [3, 1, 2] })
    expect(result.projectId).toBe('p1')
    expect(result.removed).toEqual([])
    expect(result.episode.beats.map(beat => beat.index)).toEqual([1, 2, 3])
    expect(result.episode.beats.map(beat => beat.title)).toEqual(['Beat 3', 'Beat 1', 'Beat 2'])

    const project = await loadProject(workspace, 'p1')
    expect(project.episodes[0]!.beats.map(beat => beat.index)).toEqual([1, 2, 3])
    expect(project.episodes[0]!.beats[0]!.title).toBe('Beat 3')
    // 其它集不动
    expect(project.episodes[1]!.beats[0]!.title).toBe('Beat 1')
  })

  it('删除后从 1 连续重编号，且不碰其它集', async () => {
    await seedProject()
    const result = await reorderBeats(workspace, 'p1', { episode: 1, order: [1, 3], removed: [2] })
    expect(result.removed).toEqual([2])
    expect(result.episode.beats.map(beat => beat.index)).toEqual([1, 2])
    expect(result.episode.beats.map(beat => beat.title)).toEqual(['Beat 1', 'Beat 3'])

    const project = await loadProject(workspace, 'p1')
    expect(project.episodes[0]!.beats.map(beat => beat.title)).toEqual(['Beat 1', 'Beat 3'])
    expect(project.episodes[1]!.beats.length).toBe(1)
  })

  it('允许把整集删空', async () => {
    await seedProject()
    const result = await reorderBeats(workspace, 'p1', { episode: 2, order: [], removed: [1] })
    expect(result.episode.beats).toEqual([])
    const project = await loadProject(workspace, 'p1')
    expect(project.episodes[1]!.beats).toEqual([])
  })

  it('重复 / 缺项 / 越界 / 交集 / 集不存在都被拒绝', async () => {
    await seedProject()
    await expect(reorderBeats(workspace, 'p1', { episode: 1, order: [1, 1, 2] })).rejects.toThrow(/order 不能重复：1/)
    await expect(reorderBeats(workspace, 'p1', { episode: 1, order: [1, 2] })).rejects.toThrow(/完整排列；缺少：3/)
    await expect(reorderBeats(workspace, 'p1', { episode: 1, order: [1, 2, 9] })).rejects.toThrow(/order 里的 Beat 不在第 1 集：9/)
    await expect(reorderBeats(workspace, 'p1', { episode: 1, order: [1, 2, 3], removed: [9] })).rejects.toThrow(/removed 里的 Beat 不在第 1 集：9/)
    await expect(reorderBeats(workspace, 'p1', { episode: 1, order: [1, 2], removed: [1] })).rejects.toThrow(/不能同时出现在 order 与 removed/)
    await expect(reorderBeats(workspace, 'p1', { episode: 1, order: 'x' })).rejects.toThrow(/order 必须是 Beat 序号数组/)
    await expect(reorderBeats(workspace, 'p1', { episode: 9, order: [1] })).rejects.toThrow(/第 9 集不存在/)
    await expect(reorderBeats(workspace, 'p1', { episode: 1, order: [0, 1, 2] })).rejects.toThrow(/正整数/)

    const project = await loadProject(workspace, 'p1')
    expect(project.episodes[0]!.beats.map(beat => beat.title)).toEqual(['Beat 1', 'Beat 2', 'Beat 3'])
  })
})

describe('通用接口路由', () => {
  it('转发 beats/patch、beats/reorder 与 research 参数', async () => {
    const service = Object.create(CreationService.prototype) as CreationService
    const patchBeatsOf = vi.fn(async () => ({ projectId: 'p1', applied: [] }))
    const reorderBeatsOf = vi.fn(async () => ({ projectId: 'p1', removed: [] }))
    const researchOf = vi.fn(async () => ({ items: [] }))
    service.patchBeatsOf = patchBeatsOf
    service.reorderBeatsOf = reorderBeatsOf
    service.researchOf = researchOf
    const api = routeOf(bootRoutes(service), '/api/drama')

    const patchBody = { projectId: 'p1', patches: [{ episode: 1, beat: 1, fields: { title: 'x' } }] }
    const patch = reply()
    await api.handler(request('POST', '/api/drama/beats/patch', patchBody), patch.res, peer())
    expect(patch.status()).toBe(200)
    expect(patchBeatsOf).toHaveBeenCalledWith('p1', patchBody)

    const reorderBody = { projectId: 'p1', episode: 2, order: [2, 1], removed: [3] }
    const reorder = reply()
    await api.handler(request('POST', '/api/drama/beats/reorder', reorderBody), reorder.res, peer())
    expect(reorder.status()).toBe(200)
    expect(reorderBeatsOf).toHaveBeenCalledWith('p1', reorderBody)

    const researchBody = { platform: 'xhs', keyword: '护肤', limit: 3 }
    const research = reply()
    await api.handler(request('POST', '/api/drama/research', researchBody), research.res, peer())
    expect(research.status()).toBe(200)
    expect(researchOf).toHaveBeenCalledWith(researchBody)
  })

  it('研究接口只转发 researchMedia，不伪造扣费结果', async () => {
    const service = Object.create(CreationService.prototype) as CreationService
    const researchMedia = vi.fn(async () => ({
      platform: 'xhs', platformLabel: '小红书', keyword: '护肤', items: [{ title: 'a' }], costNote: '按次计费', notices: [],
    }))
    service.researchMedia = researchMedia

    const payload = await service.researchOf({ platform: 'xhs', keyword: '护肤', limit: 3 })
    expect(researchMedia).toHaveBeenCalledWith({ platform: 'xhs', keyword: '护肤', maxResults: 3 })
    expect(payload).toMatchObject({ items: [{ title: 'a' }], costNote: '按次计费' })

    researchMedia.mockRejectedValueOnce(new Error('媒体接口不可用：请安装并启用「接口能力」插件'))
    await expect(service.researchOf({ platform: 'dy', keyword: '剧情' })).rejects.toThrow(/接口能力/)
  })
})
