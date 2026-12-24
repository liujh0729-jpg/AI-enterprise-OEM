/**
 * 视频生成的参考音频：官方 POST /v1/videos 没有顶层 audio_url 字段，
 * 参考音频只能放在 metadata.content 的 audio_url 项里（与 image/images 互斥）。
 */
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createToolRun, type ToolRun } from '../src/toolbox/run.js'
import { defaultSettings } from '../src/settings.js'
import type { DramaSettings } from '../src/types.js'

interface Submitted {
  path: string
  json: Record<string, unknown>
}

let server: Server
let videoUrl = ''
let submitted: Submitted[] = []
let speechRequests: Array<{ path: string; json: Record<string, unknown> }> = []
let speechReply: (path: string, json: Record<string, unknown>) => unknown = () => ({ url: videoUrl })
let transcriptionReply: () => Response = () => new Response(JSON.stringify({ text: '同步识别结果' }), { status: 200, headers: { 'content-type': 'application/json' } })
let transcriptionPolls: string[] = []
const workspaces: string[] = []
let previousHome: string | undefined

function fakeApi(): NonNullable<Parameters<typeof createToolRun>[0]['media']> {
  return {
    api: {
      AIPDD_ENDPOINTS: { images: 'images', imageEdits: 'imageEdits', videos: 'videos', speech: 'speech', transcriptions: 'transcriptions' },
      aipddBaseUrl: () => '',
      async apiJson(_ctx: unknown, path: string, options: { json?: Record<string, unknown> }) {
        const json = options.json ?? {}
        if (path.startsWith('speech')) {
          speechRequests.push({ path, json })
          return speechReply(path, json)
        }
        submitted.push({ path, json })
        return { url: videoUrl }
      },
      async pollTask(_ctx: unknown, _path: string, taskId: string) {
        return { taskId, status: 'succeeded', url: videoUrl, body: {} }
      },
      extractUrl: (result: unknown) => (result as { url?: string }).url ?? '',
      taskIdOf: (result: unknown) => (result as { id?: string }).id ?? '',
      imageResults: () => [],
      async apiResponse(_ctx: unknown, path: string, options: { json?: Record<string, unknown> }) {
        if (path === 'transcriptions') return transcriptionReply()
        speechRequests.push({ path, json: options.json ?? {} })
        return new Response(Buffer.from('wav-bytes'), { status: 200, headers: { 'content-type': 'audio/wav' } })
      },
      async pollTranscription(_ctx: unknown, _path: string, taskId: string) {
        transcriptionPolls.push(taskId)
        return { taskId, status: 'succeeded', text: '异步识别结果', body: { id: taskId, status: 'succeeded', text: '异步识别结果' } }
      },
      unwrapEnvelope: (value: unknown) => value,
    },
    volc: {},
    compute: {},
  } as unknown as NonNullable<Parameters<typeof createToolRun>[0]['media']>
}

function settings(): DramaSettings {
  return { ...defaultSettings(), videoModel: 'seedance|video-v1', ttsModel: 'speech|tts-v1' }
}

function fakeContext(): Context {
  const platformAssets = {
    upload: async () => ({ url: 'https://cdn.example/frame.png' }),
  }
  return {
    get: (name: string) => (name === 'aipddMedia'
      ? fakeApi()
      : name === 'awbotdshPlatformAssets'
        ? platformAssets
        : name === 'awbotdshPlatformModel'
          ? { defaults: () => ({ asr: 'whisper-large-v3' }) }
          : undefined),
    llm: { listProviders: () => [], listModels: async () => [] },
  } as unknown as Context
}

async function makeRun(): Promise<ToolRun> {
  const workspace = await mkdtemp(join(tmpdir(), 'awbotdsh-video-audio-'))
  workspaces.push(workspace)
  return createToolRun({
    ctx: fakeContext(),
    workspaceDir: workspace,
    projectId: 'p1',
    settings: settings(),
    llm: {} as never,
    media: fakeApi(),
    signal: new AbortController().signal,
    progress() {},
    log() {},
  })
}

beforeEach(async () => {
  previousHome ??= process.env.DSH_HOME
  submitted = []
  speechRequests = []
  transcriptionPolls = []
  transcriptionReply = () => new Response(JSON.stringify({ text: '同步识别结果' }), { status: 200, headers: { 'content-type': 'application/json' } })
  speechReply = () => ({ url: videoUrl })
  server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'video/mp4' })
    response.end(Buffer.from('mp4-bytes'))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('server did not bind')
  videoUrl = `http://127.0.0.1:${address.port}/video.mp4`
})

afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => { resolve() }))
  for (const workspace of workspaces.splice(0)) await rm(workspace, { recursive: true, force: true })
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
})

describe('run.video reference audio', () => {
  it('sends the audio inside metadata.content together with the first frame image', async () => {
    const run = await makeRun()
    await run.video({
      prompt: '对口型',
      image: { name: 'frame.png', bytes: Buffer.from('png') },
      audioUrl: 'https://cdn.example/voice.mp3',
    })
    expect(submitted).toHaveLength(1)
    expect(submitted[0]!.path).toBe('videos')
    const json = submitted[0]!.json
    expect(json.image).toBeUndefined()
    expect(json.audio_url).toBeUndefined()
    expect(json.metadata).toEqual({
      content: [
        { type: 'image_url', role: 'first_frame', image_url: { url: 'https://cdn.example/frame.png' } },
        { type: 'audio_url', role: 'reference_audio', audio_url: { url: 'https://cdn.example/voice.mp3' } },
      ],
    })
  })

  it('keeps the plain image/images fields when no audio is requested', async () => {
    const run = await makeRun()
    await run.video({
      prompt: '海边日落',
      image: { name: 'frame.png', bytes: Buffer.from('png') },
      referenceUrls: ['https://cdn.example/ref.png'],
    })
    const json = submitted[0]!.json
    expect(json.image).toBe('https://cdn.example/frame.png')
    expect(json.images).toEqual(['https://cdn.example/ref.png'])
    expect(json.metadata).toBeUndefined()
  })
})

describe('run.speech official request shape', () => {
  it('sends fixed wav with voice for text up to 100 characters', async () => {
    const run = await makeRun()
    await run.speech({ text: '你好世界', voice: 'alloy', format: 'mp3' })
    expect(speechRequests).toHaveLength(1)
    expect(speechRequests[0]!.path).toBe('speech')
    expect(speechRequests[0]!.json).toMatchObject({ input: '你好世界', response_format: 'wav', voice: 'alloy' })
  })

  it('falls back to the configured ttsVoice when no voice is given', async () => {
    const run = await makeRun()
    await run.speech({ text: '你好世界' })
    expect(speechRequests[0]!.json.voice).toBe(defaultSettings().ttsVoice)
  })

  it('uses POST /audio/speech/jobs and polls for text over 100 characters', async () => {
    speechReply = () => ({ id: 'speech-1', status: 'queued' })
    const run = await makeRun()
    const file = await run.speech({ text: '字'.repeat(120), voice: 'alloy' })
    expect(file.bytes).toBeGreaterThan(0)
    expect(speechRequests).toEqual([{
      path: 'speech/jobs',
      json: { model: expect.any(String), input: '字'.repeat(120), voice: 'alloy', language: 'ZH' },
    }])
  })

  it('rejects missing voice and reference audio before calling upstream', async () => {
    // 显式清空 ttsVoice，确认无音色且无参考音频时给出可行动错误。
    const workspace = await mkdtemp(join(tmpdir(), 'awbotdsh-video-audio-'))
    workspaces.push(workspace)
    const noVoiceRun = createToolRun({
      ctx: fakeContext(),
      workspaceDir: workspace,
      projectId: 'p1',
      settings: { ...settings(), ttsVoice: '' },
      llm: {} as never,
      media: fakeApi(),
      signal: new AbortController().signal,
      progress() {},
      log() {},
    })
    await expect(noVoiceRun.speech({ text: '你好世界' })).rejects.toThrow(/音色/)
    expect(speechRequests).toHaveLength(0)
  })
})

describe('run.transcribe official async shape', () => {
  it('returns a synchronous transcription result directly', async () => {
    const run = await makeRun()
    const result = await run.transcribe({ name: 'voice.wav', bytes: Buffer.from('wav') })
    expect(result.text).toBe('同步识别结果')
    expect(transcriptionPolls).toHaveLength(0)
  })

  it('polls GET /audio/transcriptions/{id} when the response is a 202 task object', async () => {
    transcriptionReply = () => new Response(JSON.stringify({ id: 'asr-1', status: 'queued' }), {
      status: 202,
      headers: { 'content-type': 'application/json' },
    })
    const run = await makeRun()
    const result = await run.transcribe({ name: 'voice.wav', bytes: Buffer.from('wav') })
    expect(result.text).toBe('异步识别结果')
    expect(transcriptionPolls).toEqual(['asr-1'])
  })
})
