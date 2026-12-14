/**
 * 生成参数在调用方收口：分辨率与引擎在提交任务前就确定。
 *
 * - 视频分辨率：节点配置 → 调用参数 → 创作设置 videoResolution（默认 720p）；
 *   管道不再代选，非法值在创建任务前报错。
 * - 合成：分辨率留空 = 逐段原尺寸，engine 显式 local；增强默认 local，节点开超清才 volc。
 * - 一键生产：媒体阶段带显式分辨率，合成带显式引擎。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GenerationService, mediaEngineOf, videoResolutionOf } from '../src/app/generation-service.ts'
import { registerRoutes } from '../src/routes.ts'
import { DramaService } from '../src/service.ts'
import { createProject, saveProject } from '../src/store.ts'
import {
  defaultEpisodeStages,
  defaultProjectStages,
  type Beat,
  type DramaSettings,
  type ProjectState,
} from '../src/types.ts'

const pipeline = vi.hoisted(() => ({
  generatePortraits: vi.fn(async () => ({ done: 0, skipped: 0, failed: 0, files: [] })),
  generateSceneImages: vi.fn(async () => ({ done: 0, skipped: 0, failed: 0, files: [] })),
  generateFrames: vi.fn(async () => ({ done: 0, skipped: 0, failed: 0, files: [] })),
  generateVideos: vi.fn(async (_pipe: unknown, _options: Record<string, unknown> = {}) => ({ done: 0, skipped: 0, failed: 0, files: [] })),
  generateAudio: vi.fn(async () => ({ done: 0, skipped: 0, failed: 0, files: [] })),
  composeEpisodes: vi.fn(async (_pipe: unknown, _options: Record<string, unknown> = {}) => ({})),
  enhanceEpisodes: vi.fn(async (_pipe: unknown, _options: Record<string, unknown> = {}) => ({})),
}))

vi.mock('../src/pipeline/media.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/pipeline/media.ts')>()
  return { ...actual, ...pipeline } as typeof actual
})

const backend = vi.hoisted(() => ({ probeMediaGateway: vi.fn(async () => ({ available: true, backend: 'aipdd', detail: '' })) }))

vi.mock('../src/media/backend.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/media/backend.ts')>()
  return { ...actual, probeMediaGateway: backend.probeMediaGateway }
})

const workspaces: string[] = []

function beatOf(index: number): Beat {
  return {
    beatId: `beat-${String(index)}`,
    index,
    title: `Beat ${index}`,
    scene: '主场景',
    characters: [],
    action: '动作',
    dialogue: [],
    narration: '旁白',
    imagePrompt: '画面',
    videoPrompt: '视频',
    durationSec: 5,
  }
}

/** 已经跑完文本主链的项目：一键生产直接进入媒体阶段。 */
async function projectFixture(): Promise<{ workspace: string; project: ProjectState }> {
  const workspace = await mkdtemp(join(tmpdir(), 'awbotdsh-media-args-'))
  workspaces.push(workspace)
  const project = await createProject(workspace, {
    id: 'args-project',
    title: 'Args project',
    source: '',
    aspectRatio: '16:9',
    targetEpisodes: 1,
    targetBeats: 1,
  })
  const now = new Date().toISOString()
  project.stages = { ...defaultProjectStages(), prompts: 'done' }
  project.bible = { logline: '一句话' } as never
  project.characters = [{ id: 'c1', name: '角色' } as never]
  project.scenes = [{ id: 's1', name: '场景' } as never]
  project.props = [{ id: 'p1', name: '道具' } as never]
  project.episodes = [{
    index: 1,
    title: 'Episode 1',
    summary: '',
    hook: '',
    keyEvents: [],
    story: '故事',
    beats: [beatOf(1)],
    stages: defaultEpisodeStages(),
    createdAt: now,
    updatedAt: now,
  }]
  await saveProject(workspace, project)
  return { workspace, project }
}

/** 注册表替身：start 同步跑 spec，done 交回测试等待。 */
function jobStarter(settled: Promise<unknown>[]): never {
  let seq = 0
  return {
    start(spec: { run(handle: unknown): { done: Promise<unknown> } }) {
      seq += 1
      const id = `drama-args-${String(seq)}`
      const hooks = spec.run({ id, append: () => undefined, updateProgress: () => undefined })
      settled.push(hooks.done)
      return id
    },
    list: () => [],
    get: () => { throw new Error('任务不存在') },
    kill: () => 'already-finished' as const,
    attachController: () => () => undefined,
  } as never
}

function serviceOf(workspace: string, settings: Partial<DramaSettings>, settled: Promise<unknown>[]): GenerationService {
  const resolved = { workspaceDir: workspace, mediaConcurrency: 1, ...settings } as DramaSettings
  return new GenerationService({
    ctx: {} as never,
    jobs: jobStarter(settled),
    jobProjects: undefined as never,
    llm: {} as never,
    toolbox: {} as never,
    currentSettings: () => resolved,
    replaceSettings: () => undefined,
    host: {} as never,
  })
}

beforeEach(() => {
  pipeline.generatePortraits.mockClear()
  pipeline.generateSceneImages.mockClear()
  pipeline.generateFrames.mockClear()
  pipeline.generateVideos.mockClear()
  pipeline.generateAudio.mockClear()
  pipeline.composeEpisodes.mockClear()
  pipeline.enhanceEpisodes.mockClear()
  backend.probeMediaGateway.mockClear()
})

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => rm(workspace, { recursive: true, force: true })))
})

describe('分辨率/引擎解析：显式来源，不由管道代选', () => {
  it('节点配置压过调用参数，调用参数压过创作设置', () => {
    expect(videoResolutionOf({ node: '1080p', request: '720p' }, { videoResolution: '720p' })).toBe('1080p')
    expect(videoResolutionOf({ request: '1080p' }, { videoResolution: '720p' })).toBe('1080p')
    expect(videoResolutionOf({}, { videoResolution: '1080p' })).toBe('1080p')
  })

  it('创作设置缺省时给用户可见的 720p；非法值明确报错', () => {
    expect(videoResolutionOf({}, {})).toBe('720p')
    expect(() => videoResolutionOf({ request: '4k' }, { videoResolution: '720p' })).toThrow(/720p/u)
  })

  it('合成引擎默认 local；增强默认 local，开超清才 volc；auto 已移除', () => {
    expect(mediaEngineOf('compose', {})).toBe('local')
    expect(mediaEngineOf('enhance', {})).toBe('local')
    expect(mediaEngineOf('enhance', { superResolution: true })).toBe('volc')
    expect(mediaEngineOf('enhance', { request: 'local', superResolution: true })).toBe('local')
    expect(() => mediaEngineOf('enhance', { request: 'auto' })).toThrow(/auto/u)
  })
})

describe('startMedia：请求体带全分辨率与引擎', () => {
  it('视频：节点配置优先，其次调用参数，最后创作设置', async () => {
    const { workspace, project } = await projectFixture()
    const settled: Promise<unknown>[] = []
    const service = serviceOf(workspace, { videoResolution: '1080p' }, settled)

    service.startMedia(project.id, 'videos', { params: { resolution: '720p' } })
    service.startMedia(project.id, 'videos', { resolution: '1080p' })
    await Promise.all(settled)

    const options = pipeline.generateVideos.mock.calls.map(call => call[1])
    expect(options).toContainEqual({ resolution: '720p' })
    expect(options).toContainEqual({ resolution: '1080p' })
  })

  it('视频：未显式选分辨率时用创作设置 videoResolution', async () => {
    const { workspace, project } = await projectFixture()
    const settled: Promise<unknown>[] = []
    const service = serviceOf(workspace, { videoResolution: '1080p' }, settled)

    service.startMedia(project.id, 'videos')
    await Promise.all(settled)

    expect(pipeline.generateVideos.mock.calls[0]?.[1]).toEqual({ resolution: '1080p' })
  })

  it('视频：非法分辨率在创建任务前报错，不再静默回退', async () => {
    const { workspace, project } = await projectFixture()
    const settled: Promise<unknown>[] = []
    const service = serviceOf(workspace, { videoResolution: '720p' }, settled)

    expect(() => service.startMedia(project.id, 'videos', { resolution: '4k' })).toThrow(/720p/u)
    expect(settled.length).toBe(0)
  })

  it('合成：留空分辨率、显式 engine=local；显式档位照样提交', async () => {
    const { workspace, project } = await projectFixture()
    const settled: Promise<unknown>[] = []
    const service = serviceOf(workspace, { videoResolution: '720p' }, settled)

    service.startMedia(project.id, 'compose')
    service.startMedia(project.id, 'compose', { resolution: '1080p' })
    await Promise.all(settled)

    const options = pipeline.composeEpisodes.mock.calls.map(call => call[1])
    expect(options).toContainEqual({ engine: 'local' })
    expect(options).toContainEqual({ resolution: '1080p', engine: 'local' })
  })

  it('增强：默认 engine=local，开超清则 engine=volc，显式值优先', async () => {
    const { workspace, project } = await projectFixture()
    const settled: Promise<unknown>[] = []
    const service = serviceOf(workspace, { videoResolution: '720p' }, settled)

    service.startMedia(project.id, 'enhance', { resolution: '1080p' })
    service.startMedia(project.id, 'enhance', { params: { superResolution: 'on' } })
    service.startMedia(project.id, 'enhance', { engine: 'local', params: { superResolution: 'on' } })
    await Promise.all(settled)

    const options = pipeline.enhanceEpisodes.mock.calls.map(call => call[1])
    expect(options).toContainEqual({ resolution: '1080p', engine: 'local' })
    expect(options).toContainEqual({ superResolution: true, engine: 'volc' })
    expect(options).toContainEqual({ superResolution: true, engine: 'local' })
  })

  it('引擎 auto 已移除：在创建任务前报错', async () => {
    const { workspace, project } = await projectFixture()
    const settled: Promise<unknown>[] = []
    const service = serviceOf(workspace, { videoResolution: '720p' }, settled)

    expect(() => service.startMedia(project.id, 'compose', { engine: 'auto' })).toThrow(/auto/u)
    expect(settled.length).toBe(0)
  })
})

describe('startRun：一键生产带显式分辨率与引擎', () => {
  it('媒体阶段用创作设置 videoResolution，合成显式 engine=local', async () => {
    const { workspace, project } = await projectFixture()
    const settled: Promise<unknown>[] = []
    const service = serviceOf(workspace, { videoResolution: '1080p' }, settled)

    service.startRun(project.id, { through: 'final' })
    await Promise.all(settled)

    expect(pipeline.generateVideos.mock.calls[0]?.[1]).toEqual({ resolution: '1080p' })
    expect(pipeline.composeEpisodes.mock.calls[0]?.[1]).toEqual({ engine: 'local' })
  })

  it('调用参数显式分辨率压过创作设置', async () => {
    const { workspace, project } = await projectFixture()
    const settled: Promise<unknown>[] = []
    const service = serviceOf(workspace, { videoResolution: '1080p' }, settled)

    service.startRun(project.id, { through: 'media', resolution: '720p' })
    await Promise.all(settled)

    expect(pipeline.generateVideos.mock.calls[0]?.[1]).toEqual({ resolution: '720p' })
    expect(pipeline.composeEpisodes).not.toHaveBeenCalled()
  })

  it('非法分辨率不创建任务；文本阶段不需要分辨率', async () => {
    const { workspace, project } = await projectFixture()
    const settled: Promise<unknown>[] = []
    const service = serviceOf(workspace, { videoResolution: '720p' }, settled)

    expect(() => service.startRun(project.id, { through: 'media', resolution: '4k' })).toThrow(/720p/u)
    expect(settled.length).toBe(0)

    service.startRun(project.id, { through: 'text' })
    await Promise.all(settled)
    expect(pipeline.generateVideos).not.toHaveBeenCalled()
  })
})

/* ── HTTP 请求体 → 路由 → 服务 → 管道 ───────────────────────── */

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

describe('HTTP 请求体：/media 带全分辨率与引擎直达管道', () => {
  it('节点参数里的分辨率与引擎随请求体到达生成管道', async () => {
    const { workspace, project } = await projectFixture()
    const settled: Promise<unknown>[] = []
    const generation = serviceOf(workspace, { videoResolution: '720p' }, settled)
    const ctx = new Context()
    const routes: Array<{ path: string; handler: (req: IncomingMessage, res: ServerResponse, peer: unknown) => Promise<void> }> = []
    ctx.provide('webServer', {
      register(route: { path: string; handler: (req: IncomingMessage, res: ServerResponse, peer: unknown) => Promise<void> }) {
        routes.push(route)
        return () => {}
      },
    } as never)
    const service = Object.create(DramaService.prototype) as DramaService
    service.startMedia = (id: string, kind: string, options?: Parameters<GenerationService['startMedia']>[2]) =>
      generation.startMedia(id, kind, options)
    registerRoutes(ctx, service)
    const media = routes.find(route => route.path === '/api/drama')
    if (media === undefined) throw new Error('media route is missing')

    const mediaReply = reply()
    await media.handler(
      request('POST', '/api/drama/media', {
        projectId: project.id,
        kind: 'videos',
        params: { resolution: '1080p', prompt: '海边日落' },
      }),
      mediaReply.res,
      { principal: { kind: 'owner' } },
    )
    const composeReply = reply()
    await media.handler(
      request('POST', '/api/drama/media', { projectId: project.id, kind: 'compose', engine: 'local' }),
      composeReply.res,
      { principal: { kind: 'owner' } },
    )
    await Promise.all(settled)

    expect(mediaReply.status()).toBe(200)
    expect(composeReply.status()).toBe(200)
    expect(pipeline.generateVideos.mock.calls[0]?.[1]).toEqual({ prompt: '海边日落', resolution: '1080p' })
    expect(pipeline.composeEpisodes.mock.calls[0]?.[1]).toEqual({ engine: 'local' })
  })
})
