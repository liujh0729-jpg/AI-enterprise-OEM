/**
 * 媒体生成落产物：每次生成提交不可变 Artifact（追加版本、候选组、显式主选），
 * 旧字段（beat.frameFile 等）指向主产物相对路径；缺 jobId 拒绝提交，取消后不提交。
 */
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ArtifactGroupId } from '../src/contract/ids.ts'
import { GenerationService } from '../src/app/generation-service.ts'
import { ArtifactLibrary } from '../src/library/artifact-library.ts'
import type { PipelineContext } from '../src/pipeline/content.ts'
import {
  MediaArtifactWriter,
  contractJobIdOf,
  generateAudio,
  generateFrames,
} from '../src/pipeline/media.ts'
import { createProject, loadProject, projectDir, saveProject } from '../src/store.ts'
import { JobProjects } from '../src/jobs-adapters.ts'
import { defaultEpisodeStages, defaultProjectStages, type Beat, type DramaSettings, type ProjectState } from '../src/types.ts'

const workspaces: string[] = []
let jobAbort: AbortController | null = null

/** 一个合法 PNG：签名 + IHDR + IEND（探测要求 IEND 在尾部 64 字节内）。 */
function pngBytes(width = 8, height = 6): Buffer {
  const bytes: number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  const u32 = (value: number): void => {
    bytes.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
  }
  const ascii = (text: string): void => {
    for (const char of text) bytes.push(char.charCodeAt(0))
  }
  u32(13)
  ascii('IHDR')
  u32(width)
  u32(height)
  bytes.push(8, 6, 0, 0, 0)
  u32(0)
  u32(0)
  ascii('IEND')
  bytes.push(0xae, 0x42, 0x60, 0x82)
  return Buffer.from(bytes)
}

/** 可被 MP4 探测识别的字节（ftyp box + mdat）。 */
function mp4Bytes(tag: number): Buffer {
  const bytes = Buffer.alloc(32)
  bytes.writeUInt32BE(16, 0)
  bytes.write('ftyp', 4, 'latin1')
  bytes.write('isom', 8, 'latin1')
  bytes.write('mdat', 24, 'latin1')
  bytes.writeUInt32BE(tag, 28)
  return bytes
}

/** 带 ID3 头的 MP3 片段。 */
function mp3Bytes(): Buffer {
  return Buffer.concat([Buffer.from('ID3', 'latin1'), Buffer.from([0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])])
}

interface FakeMediaApi {
  AIPDD_ENDPOINTS: { images: string; imageEdits: string; videos: string; speech: string }
  aipddBaseUrl(): string
  apiJson(ctx: unknown, path: string, options: unknown): Promise<unknown>
  apiResponse(ctx: unknown, path: string, options: unknown): Promise<Response>
  imageResults(result: unknown): Array<{ url?: string; b64?: string }>
  extractUrl(result: unknown): string
  taskIdOf(result: unknown): string
  unwrapEnvelope(result: unknown): unknown
}

/** 假网关：图片/语音直接返回 base64，不触网；abortOnRequest 时在响应前取消任务。 */
function fakeApi(options: { imageBytes?: Buffer; abortOnRequest?: boolean } = {}): FakeMediaApi {
  const png = (options.imageBytes ?? pngBytes()).toString('base64')
  const api: FakeMediaApi = {
    AIPDD_ENDPOINTS: { images: 'images', imageEdits: 'imageEdits', videos: 'videos', speech: 'speech' },
    aipddBaseUrl: () => 'http://127.0.0.1:1',
    async apiJson() {
      if (options.abortOnRequest === true) jobAbort?.abort(new Error('用户取消'))
      return { data: [{ b64: png }] }
    },
    async apiResponse() {
      return new Response(JSON.stringify({ audio: mp3Bytes().toString('base64') }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
    imageResults: result => (result as { data?: Array<{ b64?: string }> }).data ?? [],
    extractUrl: () => '',
    taskIdOf: () => '',
    unwrapEnvelope: result => result,
  }
  return api
}

function fakeContext(api: FakeMediaApi): PipelineContext['ctx'] {
  return {
    get: (name: string) => (name === 'aipddMedia' ? { api } : undefined),
  } as unknown as PipelineContext['ctx']
}

function settingsOf(): DramaSettings {
  return {
    workspaceDir: '',
    imageModel: 'seedream|image-v1',
    videoModel: 'seedance|video-v1',
    ttsModel: 'speech|tts-v1',
    ttsVoice: 'alloy',
    enhanceModel: '',
    mediaConcurrency: 1,
    tosEnabled: false,
    tosUseForVideoFrame: false,
  } as unknown as DramaSettings
}

function beatOf(index: number, beatId: string, narration = ''): Beat {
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

async function fixture(options: { jobId?: string; signal?: AbortSignal } = {}): Promise<{
  workspace: string
  project: ProjectState
  pipe: PipelineContext
}> {
  const workspace = await mkdtemp(join(tmpdir(), 'awbotdsh-media-artifacts-'))
  workspaces.push(workspace)
  const project = await createProject(workspace, {
    id: 'artifacts-project',
    title: 'Artifacts project',
    source: '',
    aspectRatio: '16:9',
    targetEpisodes: 1,
    targetBeats: 2,
  })
  const now = new Date().toISOString()
  project.stages = defaultProjectStages()
  project.episodes = [{
    index: 1,
    title: 'Episode 1',
    summary: '',
    hook: '',
    keyEvents: [],
    story: '',
    beats: [beatOf(1, 'beat-1', '第一句旁白'), beatOf(2, 'beat-2', '第二句旁白')],
    stages: defaultEpisodeStages(),
    createdAt: now,
    updatedAt: now,
  }]
  const settings = { ...settingsOf(), workspaceDir: workspace }
  await saveProject(workspace, project)
  const pipe = {
    workspaceDir: workspace,
    project,
    llm: {} as PipelineContext['llm'],
    settings,
    ctx: fakeContext(fakeApi()),
    signal: options.signal ?? new AbortController().signal,
    save: () => saveProject(workspace, project),
    progress() {},
    log() {},
    ...(options.jobId === undefined ? {} : { jobId: options.jobId }),
  } as PipelineContext
  return { workspace, project, pipe }
}

async function libraryOf(workspace: string, projectId: string): Promise<ArtifactLibrary> {
  return ArtifactLibrary.open({ projectDir: projectDir(workspace, projectId) })
}

async function recordFiles(workspace: string, projectId: string): Promise<string[]> {
  try {
    return (await readdir(join(projectDir(workspace, projectId), 'artifacts', 'records'))).filter(name => name.endsWith('.json'))
  } catch {
    return []
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

beforeEach(() => {
  jobAbort = null
})

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => rm(workspace, { recursive: true, force: true })))
})

describe('媒体产物：首帧提交与重生成', () => {
  it('首次生成新建候选组并设主选，旧字段指向 artifacts/ 下的主产物', async () => {
    const { workspace, project, pipe } = await fixture({ jobId: 'drama-harness-1' })
    const outcome = await generateFrames(pipe)

    expect(outcome.done).toBe(2)
    const beat = project.episodes[0]!.beats[0]!
    expect(beat.frameFile).toMatch(/^artifacts\/files\/art_[0-9a-z]+-v1\.png$/)
    expect(await exists(join(projectDir(workspace, project.id), beat.frameFile!))).toBe(true)
    // 像素尺寸来自 Artifact 元数据，而不是生成后再读文件头。
    expect(beat.frameWidth).toBe(8)
    expect(beat.frameHeight).toBe(6)

    const library = await libraryOf(workspace, project.id)
    const binding = await library.readBinding('episode:1:beat:beat-1:firstFrame')
    expect(binding).toBeDefined()
    const group = await library.readGroup(binding!.groupId)
    expect(group?.group.slot).toBe('firstFrame')
    expect(group?.group.artifactIds).toHaveLength(1)
    expect(group?.group.primaryArtifactId).toBe(group?.group.artifactIds[0])

    const artifacts = await library.listArtifacts()
    expect(artifacts).toHaveLength(2)
    const artifact = artifacts.find(item => `artifacts/${item.file.replace(/\\/g, '/')}` === beat.frameFile)
    expect(artifact?.provenance.provider).toBe('seedream')
    expect(artifact?.provenance.model).toBe('seedream|image-v1')
    expect(artifact?.provenance.channel).toBe('host')
    expect(artifact?.provenance.jobId).toBe(contractJobIdOf('drama-harness-1'))
    expect(artifact?.provenance.stepId).toMatch(/^step_[0-9a-z]+$/)
    expect(artifact?.provenance.paramsHash).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(artifact?.provenance.promptHash).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  it('重生成追加版本、保留旧文件，并显式把主选切到新版本', async () => {
    const { workspace, project, pipe } = await fixture({ jobId: 'drama-harness-2' })
    await generateFrames(pipe)
    const first = project.episodes[0]!.beats[0]!.frameFile!
    const firstBytes = await readFile(join(projectDir(workspace, project.id), first))

    const regenerated = await generateFrames(pipe, { force: true })
    expect(regenerated.done).toBe(2)
    const second = project.episodes[0]!.beats[0]!.frameFile!
    expect(second).not.toBe(first)
    expect(second).toMatch(/-v2\.png$/)
    // 旧文件与旧记录都还在，字节未被覆盖。
    expect(await exists(join(projectDir(workspace, project.id), first))).toBe(true)
    expect(await readFile(join(projectDir(workspace, project.id), first))).toEqual(firstBytes)

    const library = await libraryOf(workspace, project.id)
    const binding = await library.readBinding('episode:1:beat:beat-1:firstFrame')
    const group = await library.readGroup(binding!.groupId!)
    expect(group?.group.artifactIds).toHaveLength(2)
    expect(group?.group.primaryArtifactId).toBe(binding!.primaryArtifactId)
    expect(binding!.primaryArtifactId).toBe(
      (await library.listArtifacts()).find(item => `artifacts/${item.file.replace(/\\/g, '/')}` === second)?.artifactId,
    )
    const latest = (await library.read(binding!.primaryArtifactId!)).artifact
    expect(latest.version.version).toBe(2)
    expect(latest.version.supersedes).toBeDefined()
  })

  it('配音产物也进入 audio 候选组，并保留 beat.audioFile 旧字段', async () => {
    const { workspace, project, pipe } = await fixture({ jobId: 'drama-harness-audio' })
    const outcome = await generateAudio(pipe)

    expect(outcome.done).toBe(2)
    const beat = project.episodes[0]!.beats[0]!
    expect(beat.audioFile).toMatch(/^artifacts\/files\/art_[0-9a-z]+-v1\.mp3$/)
    expect(await exists(join(projectDir(workspace, project.id), beat.audioFile!))).toBe(true)
    const library = await libraryOf(workspace, project.id)
    const binding = await library.readBinding('episode:1:beat:beat-1:audio')
    const group = await library.readGroup(binding!.groupId)
    expect(group?.group.slot).toBe('audio')
    expect(group?.group.artifactIds).toHaveLength(1)
  })
})

describe('媒体产物：拒绝与取消', () => {
  it('缺少 jobId 时拒绝提交，且不写任何产物记录', async () => {
    const { workspace, project, pipe } = await fixture()

    await expect(generateFrames(pipe)).rejects.toThrow(/jobId/u)
    expect(await recordFiles(workspace, project.id)).toEqual([])
    expect(await exists(join(projectDir(workspace, project.id), 'artifacts'))).toBe(false)
    expect(project.episodes[0]!.beats[0]!.frameFile).toBeUndefined()
  })

  it('MIME / 解码探测失败时不写记录、不切换主选', async () => {
    const { workspace, project, pipe } = await fixture({ jobId: 'drama-harness-bad-bytes' })
    const undecodable = Buffer.alloc(64, 0)
    ;(pipe.ctx as unknown as { get(name: string): unknown }).get = (name: string) =>
      (name === 'aipddMedia' ? { api: fakeApi({ imageBytes: undecodable }) } : undefined)

    await expect(generateFrames(pipe)).rejects.toThrow(/失败/u)
    expect(await recordFiles(workspace, project.id)).toEqual([])
    expect(project.episodes[0]!.beats[0]!.frameFile).toBeUndefined()
  })

  it('取消后不再提交新 Artifact，并清掉本次生成的临时文件', async () => {
    const controller = new AbortController()
    jobAbort = controller
    const { workspace, project, pipe } = await fixture({ jobId: 'drama-harness-cancel', signal: controller.signal })
    ;(pipe.ctx as unknown as { get(name: string): unknown }).get = (name: string) =>
      (name === 'aipddMedia' ? { api: fakeApi({ abortOnRequest: true }) } : undefined)

    await expect(generateFrames(pipe)).rejects.toThrow(/用户取消/u)
    expect(await recordFiles(workspace, project.id)).toEqual([])
    expect(project.episodes[0]!.beats[0]!.frameFile).toBeUndefined()
    // 下载临时目录已随写入器关闭而删除。
    const incoming = join(projectDir(workspace, project.id), '.artifact-incoming')
    expect(await readdir(incoming).catch(() => [])).toEqual([])
  })
})

describe('媒体产物：视频与成片槽位', () => {
  it('视频重生成追加版本，成片与派生产物各自落在对应槽位', async () => {
    const { workspace, project } = await fixture({ jobId: 'drama-harness-video' })
    const dir = join(tmpdir(), `awbotdsh-media-source-${Date.now()}`)
    await mkdir(dir, { recursive: true })
    const firstSource = join(dir, 'first.mp4')
    const secondSource = join(dir, 'second.mp4')
    await writeFile(firstSource, mp4Bytes(1))
    await writeFile(secondSource, mp4Bytes(2))
    workspaces.push(dir)

    const pipe = {
      workspaceDir: workspace,
      project,
      llm: {} as PipelineContext['llm'],
      settings: { ...settingsOf(), workspaceDir: workspace },
      ctx: fakeContext(fakeApi()),
      signal: new AbortController().signal,
      save: () => saveProject(workspace, project),
      progress() {},
      log() {},
      jobId: 'drama-harness-video',
    } as PipelineContext
    const writer = await MediaArtifactWriter.open(pipe)
    try {
      const first = await writer.publish({
        key: 'episode:1:beat:beat-1:video',
        slot: 'video',
        kind: 'video',
        sourceFile: firstSource,
        provider: 'seedance',
        model: 'seedance|video-v1',
        channel: 'host',
        prompt: '镜头一',
        params: { durationSec: 5 },
      })
      const second = await writer.publish({
        key: 'episode:1:beat:beat-1:video',
        slot: 'video',
        kind: 'video',
        sourceFile: secondSource,
        provider: 'seedance',
        model: 'seedance|video-v1',
        channel: 'host',
        prompt: '镜头一',
        params: { durationSec: 6 },
      })
      expect(second.artifact.version.version).toBe(2)
      expect(second.file).not.toBe(first.file)
      expect(await exists(join(projectDir(workspace, project.id), first.file))).toBe(true)

      const library = await libraryOf(workspace, project.id)
      const videoBinding = await library.readBinding('episode:1:beat:beat-1:video')
      const videoGroup = await library.readGroup(videoBinding!.groupId as ArtifactGroupId)
      expect(videoGroup?.group.slot).toBe('video')
      expect(videoGroup?.group.artifactIds).toHaveLength(2)
      expect(videoBinding!.primaryArtifactId).toBe(second.artifact.artifactId)

      // 成片：本机 ffmpeg 通道，单独一个 export 候选组。
      const composed = await writer.publish({
        key: 'episode:1:export',
        slot: 'export',
        kind: 'video',
        sourceFile: firstSource,
        provider: 'ffmpeg',
        model: 'ffmpeg-copy',
        channel: 'local',
        prompt: '第一集',
        params: { engine: 'local', segments: 1 },
      })
      const exportBinding = await library.readBinding('episode:1:export')
      const exportGroup = await library.readGroup(exportBinding!.groupId)
      expect(exportGroup?.group.slot).toBe('export')
      expect(exportBinding!.primaryArtifactId).toBe(composed.artifact.artifactId)

      // 增强是派生产物：追加版本但主选仍保持用户已选定的成片版本。
      const enhanced = await writer.publish({
        key: 'episode:1:export',
        slot: 'export',
        kind: 'video',
        sourceFile: secondSource,
        provider: 'volc',
        model: 'mediakit-enhance',
        channel: 'host',
        prompt: '第一集',
        params: { engine: 'volc', resolution: '1080p' },
        keepPrimary: true,
      })
      const kept = await library.readBinding('episode:1:export')
      expect(kept!.primaryArtifactId).toBe(composed.artifact.artifactId)
      const enhancedRecord = (await library.read(enhanced.artifact.artifactId)).artifact
      expect(enhancedRecord.provenance.channel).toBe('host')
      expect(enhancedRecord.version.derivedFrom).toBe(composed.artifact.artifactId)
      const exportGroupAfter = await library.readGroup(exportBinding!.groupId)
      expect(exportGroupAfter?.group.artifactIds).toHaveLength(2)
    } finally {
      await writer.close()
    }
  })
})

describe('媒体产物：任务身份透传', () => {
  it('任务提交把注册表 jobId 透传到每个产物 provenance', async () => {
    const { workspace, project, pipe } = await fixture()
    const settings = { ...settingsOf(), workspaceDir: workspace }
    const pending: Array<Promise<unknown>> = []
    let sequence = 0
    // 与真实注册表一致：start() 内同步调用 run()，id 在 start 返回时才交回调用方。
    const jobs = {
      start(spec: { run(handle: unknown): { done: Promise<unknown>; cancel(): void } }) {
        sequence += 1
        const id = `drama-${String(sequence).padStart(16, '0')}`
        const hooks = spec.run({ id, append: () => undefined, updateProgress: () => undefined })
        pending.push(Promise.resolve(hooks.done))
        return id
      },
      list: () => [],
      get: (id: string) => { throw new Error(`任务 ${id} 不存在`) },
      kill: () => 'already-finished' as const,
      attachController: () => () => undefined,
    }
    const service = new GenerationService({
      ctx: pipe.ctx,
      jobs: jobs as never,
      jobProjects: new JobProjects(),
      llm: {} as never,
      toolbox: {} as never,
      currentSettings: () => settings,
      replaceSettings: () => undefined,
      host: {} as never,
    })

    service.startMedia(project.id, 'frames')
    await Promise.all(pending)

    const loaded = await loadProject(workspace, project.id)
    const beat = loaded.episodes[0]!.beats[0]!
    expect(beat.frameFile).toMatch(/^artifacts\/files\//u)
    const library = await libraryOf(workspace, project.id)
    const binding = await library.readBinding('episode:1:beat:beat-1:firstFrame')
    const artifact = (await library.read(binding!.primaryArtifactId!)).artifact
    expect(artifact.provenance.jobId).toBe(contractJobIdOf('drama-0000000000000001'))
  })
})
