/**
 * 显式解析与失败传播：
 * - 配音声线 / 视频分辨率 / 合成与增强引擎不再有跨供应商隐式兜底（不内置 alloy、720p、auto）；
 * - 合成与增强有失败项时任务必须失败，不再“阶段 failed 但 job succeeded”，
 *   同时保留已生成产物与逐集失败详情。
 */
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GenerationService } from '../src/app/generation-service.ts'
import type { PipelineContext } from '../src/pipeline/content.ts'
import {
  composeEpisodes,
  enhanceEpisodes,
  generateAudio,
  resolveEngine,
  resolveVideoResolution,
  resolveVoice,
} from '../src/pipeline/media.ts'
import { createProject, episodeDir, projectDir, saveProject } from '../src/store.ts'
import { defaultEpisodeStages, defaultProjectStages, type Beat, type ProjectState } from '../src/types.ts'

const processMocks = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: processMocks.spawn }))

const workspaces: string[] = []

/** 可被 MP4 探测识别的字节（ftyp box + mdat），与产物库的校验口径一致。 */
function mp4Bytes(tag = 1): Buffer {
  const bytes = Buffer.alloc(32)
  bytes.writeUInt32BE(16, 0)
  bytes.write('ftyp', 4, 'latin1')
  bytes.write('isom', 8, 'latin1')
  bytes.write('mdat', 24, 'latin1')
  bytes.writeUInt32BE(tag, 28)
  return bytes
}

/**
 * 本机 ffmpeg 的假实现：
 * - `ffmpegReady=false` 时连 `-version` 都失败（等价于没装 ffmpeg）；
 * - 拼接调用（含 `concat`）把合法 mp4 写到输出路径，模拟真实成片。
 */
function installSpawn(options: { ffmpegReady: boolean; concatWrites?: Buffer }): void {
  processMocks.spawn.mockImplementation((command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: vi.fn(() => true),
    })
    queueMicrotask(() => {
      void (async () => {
        if (command === 'ffmpeg' && args[0] === '-version') {
          child.emit('close', options.ffmpegReady ? 0 : 1)
          return
        }
        if (options.concatWrites !== undefined && args.includes('concat')) {
          const out = args[args.length - 1]
          if (out !== undefined) await writeFile(out, options.concatWrites)
          child.emit('close', 0)
          return
        }
        child.emit('close', 1)
      })()
    })
    return child
  })
}

function beatOf(index: number, beatId: string, narration: string): Beat {
  return {
    beatId,
    index,
    title: `Beat ${index}`,
    scene: '主场景',
    characters: [],
    action: '动作',
    dialogue: [],
    narration,
    imagePrompt: '画面提示词',
    videoPrompt: '视频提示词',
    durationSec: 5,
  }
}

async function fixture(options: { videoFile?: string; finalFile?: string } = {}): Promise<{
  workspace: string
  project: ProjectState
  pipe: PipelineContext
}> {
  const workspace = await mkdtemp(join(tmpdir(), 'awbotdsh-media-options-'))
  workspaces.push(workspace)
  const project = await createProject(workspace, {
    id: 'options-project',
    title: 'Options project',
    source: '',
    aspectRatio: '16:9',
    targetEpisodes: 1,
    targetBeats: 1,
  })
  const now = new Date().toISOString()
  project.stages = defaultProjectStages()
  const beat: Beat = { ...beatOf(1, 'beat-1', '第一句旁白'), ...(options.videoFile === undefined ? {} : { videoFile: options.videoFile }) }
  project.episodes = [{
    index: 1,
    title: 'Episode 1',
    summary: '',
    hook: '',
    keyEvents: [],
    story: '',
    beats: [beat],
    stages: defaultEpisodeStages(),
    createdAt: now,
    updatedAt: now,
    ...(options.finalFile === undefined ? {} : { finalFile: options.finalFile }),
  }]
  const pipe = {
    workspaceDir: workspace,
    project,
    llm: {} as PipelineContext['llm'],
    // 只给出模型默认：声线、分辨率、引擎都必须由显式参数或设置给出，管道不再代填。
    settings: {
      workspaceDir: workspace,
      ttsModel: 'speech|tts-v1',
      mediaConcurrency: 1,
    } as unknown as PipelineContext['settings'],
    ctx: {} as PipelineContext['ctx'],
    signal: new AbortController().signal,
    save: () => saveProject(workspace, project),
    progress() {},
    log() {},
    // 产物提交需要任务身份；任务层由 submit() 透传，这里显式给出。
    jobId: 'drama-options-1',
  } as PipelineContext
  await saveProject(workspace, project)
  return { workspace, project, pipe }
}

beforeEach(() => {
  processMocks.spawn.mockReset()
})

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => rm(workspace, { recursive: true, force: true })))
  vi.clearAllMocks()
})

describe('配音声线：显式参数 → 设置 → 报错', () => {
  it('显式参数优先，其次用创作设置里的声线', () => {
    expect(resolveVoice({ voice: 'zh_female_1' }, { ttsVoice: 'alloy' })).toBe('zh_female_1')
    expect(resolveVoice({}, { ttsVoice: 'aria' })).toBe('aria')
  })

  it('两处都没有时明确报错，不内置 alloy', () => {
    expect(() => resolveVoice()).toThrow(/声线/u)
    expect(() => resolveVoice({ voice: '  ' }, { ttsVoice: '' })).toThrow(/声线/u)
  })

  it('缺声线时配音在提交产物之前就失败', async () => {
    const { project, pipe } = await fixture()
    await expect(generateAudio(pipe)).rejects.toThrow(/声线/u)
    expect(project.episodes[0]!.beats[0]!.audioFile).toBeUndefined()
  })
})

describe('视频分辨率：显式参数 → 报错', () => {
  it('只接受 720p / 1080p', () => {
    expect(resolveVideoResolution({ resolution: '720p' })).toBe('720p')
    expect(resolveVideoResolution({ resolution: ' 1080p ' })).toBe('1080p')
  })

  it('缺失或非法时不静默回落 720p', () => {
    expect(() => resolveVideoResolution()).toThrow(/分辨率/u)
    expect(() => resolveVideoResolution({ resolution: '4k' })).toThrow(/720p/u)
  })
})

describe('引擎：显式参数 → 设置 → 报错', () => {
  it('只接受 volc / local', () => {
    expect(resolveEngine({ engine: 'volc' })).toBe('volc')
    expect(resolveEngine({ engine: 'local' })).toBe('local')
  })

  it('缺失、auto 与未知值都明确报错', () => {
    expect(() => resolveEngine()).toThrow(/引擎/u)
    expect(() => resolveEngine({ engine: 'auto' })).toThrow(/auto/u)
    expect(() => resolveEngine({ engine: 'gpu' })).toThrow(/volc \/ local/u)
  })

  it('增强缺引擎时明确报错，不在探测后替调用方选通道', async () => {
    const { pipe } = await fixture({ finalFile: 'ep001/final.mp4' })
    await expect(enhanceEpisodes(pipe)).rejects.toThrow(/引擎/u)
  })
})

describe('合成：失败项让任务失败', () => {
  it('本机 ffmpeg 可用时合成成功，成片写入产物库', async () => {
    installSpawn({ ffmpegReady: true, concatWrites: mp4Bytes() })
    const { workspace, project, pipe } = await fixture({ videoFile: 'ep001/videos/beat_1.mp4' })
    const result = await composeEpisodes(pipe, { engine: 'local' }) as { results: Array<Record<string, unknown>> }

    expect(result.results[0]!.composed).toBe(true)
    expect(project.stages.compose).toBe('done')
    expect(project.episodes[0]!.finalFile).toMatch(/^artifacts\/files\/art_[0-9a-z]+-v1\.mp4$/)
    expect(await readFile(join(projectDir(workspace, project.id), project.episodes[0]!.finalFile!))).toEqual(mp4Bytes())
  })

  it('ffmpeg 不可用时抛错，任务失败但合成清单与失败详情保留', async () => {
    installSpawn({ ffmpegReady: false })
    const { workspace, project, pipe } = await fixture({ videoFile: 'ep001/videos/beat_1.mp4' })

    const error = await composeEpisodes(pipe, { engine: 'local' }).catch((item: unknown) => item)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toMatch(/合成成片有 1 项失败/u)
    expect((error as { details?: { results?: Array<Record<string, unknown>> } }).details?.results?.[0]?.composed)
      .toBe(false)

    // 阶段落 failed，成片字段被清空，但合成清单（含逐段产物与失败原因）仍在项目里。
    expect(project.stages.compose).toBe('failed')
    expect(project.episodes[0]!.stages.compose).toBe('failed')
    expect(project.episodes[0]!.finalFile).toBeUndefined()
    const manifest = JSON.parse(
      await readFile(join(episodeDir(workspace, project.id, 1), 'compose.json'), 'utf8'),
    ) as { composed: boolean; note: string; items: Array<{ videoFile: string | null }> }
    expect(manifest.composed).toBe(false)
    expect(manifest.note).toContain('ffmpeg 不可用')
    expect(manifest.items[0]!.videoFile).toBe('ep001/videos/beat_1.mp4')
  })

  it('合成失败时宿主任务落 failed，而不是 succeeded', async () => {
    installSpawn({ ffmpegReady: false })
    const { project, pipe } = await fixture({ videoFile: 'ep001/videos/beat_1.mp4' })
    const settled: Array<Promise<{ status: string }>> = []
    // 与真实注册表一致：start() 内同步调用 run()，id 在 start 返回时才交回调用方。
    const jobs = {
      start(spec: { run(handle: unknown): { done: Promise<{ status: string }> } }) {
        const hooks = spec.run({ id: 'drama-options-job', append: () => undefined, updateProgress: () => undefined })
        settled.push(hooks.done)
        return 'drama-options-job'
      },
      list: () => [],
      get: () => { throw new Error('任务不存在') },
      kill: () => 'already-finished' as const,
      attachController: () => () => undefined,
    }
    const settings = pipe.settings
    const service = new GenerationService({
      ctx: pipe.ctx,
      jobs: jobs as never,
      jobProjects: undefined as never,
      llm: {} as never,
      toolbox: {} as never,
      currentSettings: () => settings,
      replaceSettings: () => undefined,
      host: {} as never,
    })

    service.startMedia(project.id, 'compose', { engine: 'local' })
    const [outcome] = await Promise.all(settled)
    expect(outcome!.status).toBe('failed')
  })
})
