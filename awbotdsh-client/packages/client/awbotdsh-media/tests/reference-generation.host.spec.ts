/**
 * 参考素材进入媒体生成：
 * - 图片模型：本机 `/drama-media/...` 参考素材直接读本机文件，不要求公网地址、不发网络请求；
 * - 视频模型：按 URL 传参考素材，本地素材自动上传换取公网地址，已有公网地址直接透传。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PipelineContext } from '../src/pipeline/content.ts'
import { generatePortraits, generateVideos } from '../src/pipeline/media.ts'
import { defaultSettings } from '../src/settings.ts'
import { createProject, projectDir, saveProject } from '../src/store.ts'
import { defaultEpisodeStages, defaultProjectStages, type Beat, type DramaSettings, type ProjectState } from '../src/types.ts'

const workspaces: string[] = []

function pngBytes(): Buffer {
  const bytes: number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  const u32 = (value: number): void => {
    bytes.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
  }
  const ascii = (text: string): void => {
    for (const char of text) bytes.push(char.charCodeAt(0))
  }
  u32(13)
  ascii('IHDR')
  u32(8)
  u32(6)
  bytes.push(8, 6, 0, 0, 0)
  u32(0)
  u32(0)
  ascii('IEND')
  bytes.push(0xae, 0x42, 0x60, 0x82)
  return Buffer.from(bytes)
}

function mp4Bytes(): Buffer {
  const bytes = Buffer.alloc(32)
  bytes.writeUInt32BE(16, 0)
  bytes.write('ftyp', 4, 'latin1')
  bytes.write('isom', 8, 'latin1')
  bytes.write('mdat', 24, 'latin1')
  bytes.writeUInt32BE(1, 28)
  return bytes
}

function beatOf(index: number, beatId: string): Beat {
  return {
    beatId,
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

interface FakeApi {
  AIPDD_ENDPOINTS: { images: string; imageEdits: string; videos: string; speech: string }
  aipddBaseUrl(): string
  apiJson(ctx: unknown, path: string, options: unknown): Promise<unknown>
  imageResults(result: unknown): Array<{ url?: string; b64?: string }>
  extractUrl(result: unknown): string
  taskIdOf(result: unknown): string
  unwrapEnvelope(result: unknown): unknown
  readLocalFile(path: string, maxBytes: number, label: string): Promise<{ bytes: Uint8Array; mime: string; name: string }>
}

type FakeCall = { path: string; options: Record<string, unknown> }

function fakeApi(calls: FakeCall[]): FakeApi {
  return {
    AIPDD_ENDPOINTS: { images: 'images', imageEdits: 'imageEdits', videos: 'videos', speech: 'speech' },
    aipddBaseUrl: () => 'http://127.0.0.1:1',
    async apiJson(_ctx, path, options) {
      calls.push({ path, options: options as Record<string, unknown> })
      if (path === 'imageEdits') return { data: [{ b64: pngBytes().toString('base64') }] }
      return { video_url: 'https://cdn.example.com/video.mp4' }
    },
    imageResults: result => (result as { data?: Array<{ url?: string; b64?: string }> }).data ?? [],
    extractUrl: result => (result as { video_url?: string }).video_url ?? '',
    taskIdOf: () => '',
    unwrapEnvelope: result => result,
    readLocalFile: async path => ({
      bytes: new Uint8Array(pngBytes()),
      mime: 'image/png',
      name: path.split(/[\\/]/).pop() || 'image.png',
    }),
  }
}

async function fixture(options: {
  settings?: Partial<DramaSettings>
  services?: Record<string, unknown>
} = {}): Promise<{ workspace: string; project: ProjectState; pipe: PipelineContext; calls: FakeCall[] }> {
  const workspace = await mkdtemp(join(tmpdir(), 'awbotdsh-ref-gen-'))
  workspaces.push(workspace)
  const project = await createProject(workspace, {
    id: 'ref-project',
    title: '参考生成',
    source: '',
    aspectRatio: '16:9',
    targetEpisodes: 1,
    targetBeats: 1,
  })
  const now = new Date().toISOString()
  project.stages = defaultProjectStages()
  project.characters = [{ id: 'c1', name: '阿青' } as never]
  project.episodes = [{
    index: 1,
    title: 'Episode 1',
    summary: '',
    hook: '',
    keyEvents: [],
    story: '',
    beats: [beatOf(1, 'beat-1')],
    stages: defaultEpisodeStages(),
    createdAt: now,
    updatedAt: now,
  }]
  const settings: DramaSettings = {
    ...defaultSettings(),
    workspaceDir: workspace,
    imageModel: 'image-model',
    videoModel: 'video-model',
    mediaConcurrency: 1,
    ...options.settings,
  }
  const calls: FakeCall[] = []
  const api = fakeApi(calls)
  const services: Record<string, unknown> = { aipddMedia: { api }, ...options.services }
  const ctx = {
    get: (name: string) => services[name],
    credentials: { resolve: async () => null },
    logger: { warn: () => undefined },
  } as unknown as Context
  const pipe = {
    workspaceDir: workspace,
    project,
    llm: {} as PipelineContext['llm'],
    settings,
    ctx,
    signal: new AbortController().signal,
    save: () => saveProject(workspace, project),
    progress() {},
    log() {},
    jobId: 'drama-ref-1',
  } as PipelineContext
  await saveProject(workspace, project)
  return { workspace, project, pipe, calls }
}

async function writeReference(workspace: string, relative: string, bytes: Buffer): Promise<void> {
  const file = join(projectDir(workspace, 'ref-project'), relative)
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, bytes)
}

beforeEach(() => {
  vi.restoreAllMocks()
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(workspaces.splice(0).map(workspace => rm(workspace, { recursive: true, force: true })))
})

describe('媒体生成的参考素材', () => {
  it('图片模型直接读取本机参考文件，不要求公网地址，也不发网络请求', async () => {
    const { workspace, pipe, calls } = await fixture()
    await writeReference(workspace, 'references/ref.png', pngBytes())
    const fetchSpy = vi.fn(async () => { throw new Error('不应发起网络请求') })
    vi.stubGlobal('fetch', fetchSpy)

    const outcome = await generatePortraits(pipe, {
      references: ['/drama-media/ref-project/references/ref.png'],
    })
    expect(outcome.done).toBe(1)
    expect(fetchSpy).not.toHaveBeenCalled()
    const editCall = calls.find(call => call.path === 'imageEdits')
    expect(editCall).toBeDefined()
    const form = editCall?.options.form as FormData
    expect(form.getAll('image')).toHaveLength(1)
  })

  it('视频模型把已有公网地址直接透传，本地素材自动上传换取公网地址', async () => {
    const uploads: Array<{ path: string; filename?: string }> = []
    const { workspace, pipe, calls } = await fixture({
      services: {
        awbotdshPlatformAssets: {
          upload: async (input: { path: string; filename?: string }) => {
            uploads.push(input)
            return { id: 3, url: 'https://cdn.example.com/digital/3.png' }
          },
          status: async () => ({ storageReady: true, detail: '' }),
        },
      },
    })
    await writeReference(workspace, 'references/local.png', pngBytes())
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(mp4Bytes()), { status: 200 })))

    const outcome = await generateVideos(pipe, {
      resolution: '720p',
      references: ['https://cdn.example.com/public.png', '/drama-media/ref-project/references/local.png'],
    })
    expect(outcome.done).toBe(1)
    expect(uploads).toHaveLength(1)
    expect(uploads[0]?.path.replace(/\\/g, '/').endsWith('references/local.png')).toBe(true)
    const videoCall = calls.find(call => call.path === 'videos')
    // AIPDD /v1/videos 的参考图字段是 images（公网 https URL 数组）。
    const payload = (videoCall?.options.json ?? {}) as { images?: string[] }
    expect(payload.images).toEqual([
      'https://cdn.example.com/public.png',
      'https://cdn.example.com/digital/3.png',
    ])
  })

  it('视频模型缺少可用公网地址时给出修改后的可操作提示', async () => {
    const { workspace, pipe } = await fixture()
    await writeReference(workspace, 'references/local.png', pngBytes())
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(mp4Bytes()), { status: 200 })))

    await expect(generateVideos(pipe, {
      resolution: '720p',
      references: ['/drama-media/ref-project/references/local.png'],
    })).rejects.toThrow('本地直连缺少可用的公开地址：请在「设置 → 创作 → 数字资产」配置 OSS 或启动云端数字资产管理')
  })
})
