/**
 * 视频片段「分离音频」与「人声分离」的服务端契约：
 * - 纯函数：滤镜、atempo、角色标签、片段命名、轨道规划、找空隙；
 * - `separateClipAudio`：ffmpeg / ffprobe 调用参数、产物落盘、无音轨与单声道中文报错、
 *   失败时清理半成品；
 * - `AipddCutService.aipddcutEditorAction` 的 `separateAudio` 动作：生成文件并保存新片段/轨道；
 * - 真实 ffmpeg 执行（本机有可用 ffmpeg 时跑，没有时如实跳过）。
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AipddCutService } from '../src/app/aipddcut-service.js'
import {
  findFreeAudioTrack,
  findFreeStartUs,
  planSeparatedClips,
  probeAudioChannels,
  SEPARATION_FFMPEG_MISSING_MESSAGE,
  separateClipAudio,
  separationAudioFilters,
  separationClipName,
  separationMediaRoot,
  separationRoleLabel,
  atempoFilters,
  type SeparationRunner,
} from '../src/tools/aipddcut/editor-audio-separate.js'
import {
  loadEditorDocument,
  normalizeEditorDocument,
  saveEditorDocument,
  type EditorClipRecord,
  type EditorDocumentRecord,
} from '../src/tools/aipddcut/editor-persist.js'
import { bindRoot } from '../src/tools/aipddcut/paths.js'

let home = ''

const now = '2026-01-01T00:00:00.000Z'

function makeDocument(overrides: Partial<EditorDocumentRecord> = {}): EditorDocumentRecord {
  return {
    id: 'vcedit-sep01',
    name: '分离测试',
    width: 1080,
    height: 1920,
    fps: 30,
    playheadUs: 0,
    tracks: [
      { id: 'video-1', kind: 'video', name: '视频 1', locked: false, muted: false, hidden: false },
      { id: 'audio-1', kind: 'audio', name: '音频 1', locked: false, muted: false, hidden: false },
      { id: 'text-1', kind: 'text', name: '文字 1', locked: false, muted: false, hidden: false },
    ],
    clips: [],
    createdAt: now,
    updatedAt: now,
    // 面板文档带撤销历史（panel/editor-core 的 EditorDocument）；服务端记录类型里没有这两个字段。
    undo: [],
    redo: [],
    ...overrides,
  } as unknown as EditorDocumentRecord
}

function videoClip(overrides: Partial<EditorClipRecord> = {}): EditorClipRecord {
  return {
    id: 'clip-v1',
    trackId: 'video-1',
    name: '镜头.mp4',
    path: '/tmp/video.mp4',
    kind: 'video',
    startUs: 0,
    durationUs: 4_000_000,
    trimStartUs: 0,
    speed: 1,
    volume: 1,
    text: '',
    ...overrides,
  }
}

/** 假进程执行器：记录 ffmpeg / ffprobe 参数，并按预设返回。 */
function fakeRunner(options: {
  channels?: number | null
  probeError?: Error
  ffmpegCalls?: string[][]
  probeCalls?: string[][]
  ffmpegError?: Error
} = {}): SeparationRunner {
  const channels = options.channels === undefined ? 2 : options.channels
  return {
    async ffmpeg(_command, args) {
      if (options.ffmpegCalls) options.ffmpegCalls.push([...args])
      if (options.ffmpegError) throw options.ffmpegError
      // 假的 ffmpeg 会在输出路径（最后一个参数）写一个文件。
      const output = args[args.length - 1]
      if (output !== undefined) await writeFile(output, 'fake-audio-bytes')
    },
    async ffprobe(_command, args) {
      if (options.probeCalls) options.probeCalls.push([...args])
      if (options.probeError) throw options.probeError
      const streams = channels === null
        ? [{ codec_type: 'video', width: 1080, height: 1920 }]
        : [{ codec_type: 'video', width: 1080, height: 1920 }, { codec_type: 'audio', channels }]
      return JSON.stringify({ streams })
    },
  }
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'editor-separate-'))
  process.env.DSH_HOME = home
  bindRoot('')
})

afterEach(async () => {
  delete process.env.DSH_HOME
  bindRoot('')
  await rm(home, { recursive: true, force: true })
})

describe('分离纯逻辑：滤镜 / 角色 / 命名 / 时间', () => {
  it('分离音频不加滤镜；人声用中置提取 + 80Hz 低切；伴奏用侧向差分', () => {
    expect(separationAudioFilters('audio')).toEqual([])
    expect(separationAudioFilters('vocal')).toEqual([
      'pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1',
      'highpass=f=80',
    ])
    expect(separationAudioFilters('accompaniment')).toEqual(['pan=stereo|c0=0.5*c0-0.5*c1|c1=0.5*c1-0.5*c0'])
  })

  it('atempoFilters：1 倍速为空；2 倍速以上或 0.5 倍速以下自动串联', () => {
    expect(atempoFilters(1)).toEqual([])
    expect(atempoFilters(2)).toEqual(['atempo=2.000000'])
    expect(atempoFilters(0.5)).toEqual(['atempo=0.500000'])
    // 4 = 2 × 2
    expect(atempoFilters(4)).toEqual(['atempo=2', 'atempo=2.000000'])
    // 0.25 = 0.5 × 0.5
    expect(atempoFilters(0.25)).toEqual(['atempo=0.5', 'atempo=0.500000'])
  })

  it('角色中文名与片段显示名去掉扩展名并加角色后缀', () => {
    expect(separationRoleLabel('audio')).toBe('音频')
    expect(separationRoleLabel('vocal')).toBe('人声')
    expect(separationRoleLabel('accompaniment')).toBe('伴奏')
    expect(separationClipName('镜头.mp4', 'audio')).toBe('镜头-音频')
    expect(separationClipName('样例.mov', 'vocal')).toBe('样例-人声')
    expect(separationClipName('样例.mov', 'accompaniment')).toBe('样例-伴奏')
    expect(separationClipName('', 'audio')).toBe('视频-音频')
    expect(separationClipName('无扩展名', 'audio')).toBe('无扩展名-音频')
    // 最长 80 字
    expect(separationClipName('长'.repeat(200) + '.mp4', 'audio').length).toBeLessThanOrEqual(80)
  })

  it('分离产物目录落在 <剪辑根>/editor/media/<documentId>', () => {
    expect(separationMediaRoot('vcedit-sep01')).toBe(join(home, 'awbotdsh-aipddcut', 'editor', 'media', 'vcedit-sep01'))
  })
})

describe('probeAudioChannels', () => {
  it('视频有音轨时返回声道数', async () => {
    const probeCalls: string[][] = []
    const channels = await probeAudioChannels('/tmp/a.mp4', fakeRunner({ channels: 2, probeCalls }))
    expect(channels).toBe(2)
    expect(probeCalls[0]).toEqual(expect.arrayContaining(['-show_entries', 'stream=codec_type,channels', '-of', 'json', '/tmp/a.mp4']))
  })

  it('没有音轨时返回 null；ffprobe 缺失时抛出安装提示', async () => {
    expect(await probeAudioChannels('/tmp/a.mp4', fakeRunner({ channels: null }))).toBeNull()
    await expect(probeAudioChannels('/tmp/a.mp4', fakeRunner({ probeError: new Error(SEPARATION_FFMPEG_MISSING_MESSAGE) })))
      .rejects.toThrow(SEPARATION_FFMPEG_MISSING_MESSAGE)
    await expect(probeAudioChannels('/tmp/a.mp4', fakeRunner({ probeError: new Error('boom') })))
      .rejects.toThrow(/无法读取视频「a\.mp4」的信息：boom/)
  })
})

describe('separateClipAudio', () => {
  let source = ''

  beforeEach(async () => {
    source = join(home, 'source.mp4')
    await writeFile(source, 'fake-video')
  })

  it('分离音频：ffmpeg 只输出音轨，文件写入 <editor>/media/<documentId>，返回 audio 产物', async () => {
    const calls: string[][] = []
    const result = await separateClipAudio('vcedit-sep01', videoClip({ path: source, name: '镜头.mp4' }), {
      mode: 'audio',
      runner: fakeRunner({ ffmpegCalls: calls }),
    })
    expect(result.engine).toBe('ffmpeg-audio-extract')
    expect(result.warnings).toEqual([])
    expect(result.files).toHaveLength(1)
    const file = result.files[0]!
    expect(file.role).toBe('audio')
    expect(file.name).toBe('镜头-音频')
    expect(file.path.startsWith(separationMediaRoot('vcedit-sep01'))).toBe(true)
    expect(file.path.endsWith('.m4a')).toBe(true)
    expect(existsSync(file.path)).toBe(true)
    expect(readFileSync(file.path, 'utf8')).toBe('fake-audio-bytes')
    // 参数：-vn、-map 0:a:0、-c:a aac，不写视频流
    const args = calls[0]!
    expect(args).toEqual(expect.arrayContaining(['-vn', '-map', '0:a:0', '-c:a', 'aac']))
    expect(args.join(' ')).not.toContain('libx264')
    // 写的是同目录临时文件，完成后再原子重命名为最终文件。
    expect(args[args.length - 1]).toContain('.tmp.m4a')
    expect(args[args.length - 1]!.startsWith(separationMediaRoot('vcedit-sep01'))).toBe(true)
  })

  it('人声分离：一次生成人声与伴奏两个文件，各自带对应滤镜，并给出近似提醒', async () => {
    const calls: string[][] = []
    const result = await separateClipAudio('vcedit-sep01', videoClip({ path: source, name: '镜头.mp4' }), {
      mode: 'vocal',
      runner: fakeRunner({ ffmpegCalls: calls }),
    })
    expect(result.engine).toBe('ffmpeg-center-side')
    expect(result.warnings.length).toBeGreaterThan(0)
    expect(result.warnings.join('')).toContain('近似')
    expect(result.files.map(file => file.role)).toEqual(['vocal', 'accompaniment'])
    expect(result.files.map(file => file.name)).toEqual(['镜头-人声', '镜头-伴奏'])
    expect(result.files.every(file => existsSync(file.path))).toBe(true)
    expect(new Set(result.files.map(file => file.path)).size).toBe(2)
    expect(calls[0]!.join(' ')).toContain('pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1')
    expect(calls[1]!.join(' ')).toContain('pan=stereo|c0=0.5*c0-0.5*c1|c1=0.5*c1-0.5*c0')
  })

  it('按片段可见区间截取：trimStartUs 用 -ss，时长乘 speed 并用 atempo 校正', async () => {
    const calls: string[][] = []
    await separateClipAudio(
      'vcedit-sep01',
      videoClip({ path: source, trimStartUs: 1_500_000, durationUs: 2_000_000, speed: 2 }),
      { mode: 'audio', runner: fakeRunner({ ffmpegCalls: calls }) },
    )
    const args = calls[0]!
    expect(args[args.indexOf('-ss') + 1]).toBe('1.500000')
    // 2 秒时间线 × 2 倍速 = 4 秒源区间
    expect(args[args.indexOf('-t') + 1]).toBe('4.000000')
    expect(args[args.indexOf('-af') + 1]).toBe('atempo=2.000000')
  })

  it('trimStartUs 为 0 时不传 -ss；speed 为 1 时不传 -af（分离音频）', async () => {
    const calls: string[][] = []
    await separateClipAudio('vcedit-sep01', videoClip({ path: source }), { mode: 'audio', runner: fakeRunner({ ffmpegCalls: calls }) })
    expect(calls[0]).not.toContain('-ss')
    expect(calls[0]).not.toContain('-af')
  })

  it('非视频片段、空路径、文件不存在都给出可操作的中文错误', async () => {
    const audioClip = videoClip({ kind: 'audio', trackId: 'audio-1', path: source })
    await expect(separateClipAudio('vcedit-sep01', audioClip, { runner: fakeRunner() })).rejects.toThrow(/只有视频片段/)
    await expect(separateClipAudio('vcedit-sep01', videoClip({ path: '   ' }), { runner: fakeRunner() })).rejects.toThrow(/没有素材路径/)
    await expect(separateClipAudio('vcedit-sep01', videoClip({ path: join(home, 'missing.mp4') }), { runner: fakeRunner() }))
      .rejects.toThrow(/找不到视频文件/)
  })

  it('视频没有音轨时报明确的音轨错误，不调用 ffmpeg', async () => {
    const calls: string[][] = []
    await expect(separateClipAudio('vcedit-sep01', videoClip({ path: source, name: '无声.mp4' }), {
      mode: 'audio',
      runner: fakeRunner({ channels: null, ffmpegCalls: calls }),
    })).rejects.toThrow('视频「无声.mp4」没有音轨，无法分离音频；请选择带声音的视频片段')
    expect(calls).toHaveLength(0)
  })

  it('单声道素材做人声分离时报错并说明原因', async () => {
    await expect(separateClipAudio('vcedit-sep01', videoClip({ path: source }), {
      mode: 'vocal',
      runner: fakeRunner({ channels: 1 }),
    })).rejects.toThrow(/单声道/)
  })

  it('ffmpeg 失败时清理已生成的临时文件并抛出中文错误', async () => {
    const dir = separationMediaRoot('vcedit-sep01')
    await expect(separateClipAudio('vcedit-sep01', videoClip({ path: source }), {
      mode: 'vocal',
      runner: fakeRunner({ ffmpegError: new Error('ffmpeg 失败：boom') }),
    })).rejects.toThrow(/ffmpeg 失败：boom/)
    const files = existsSync(dir) ? readdirSync(dir) : []
    expect(files).toEqual([])
  })
})

describe('planSeparatedClips / 找空隙', () => {
  it('优先使用同时间的空闲音频轨；音频轨被占用时自动新建音频轨并保持同起点', () => {
    const doc = makeDocument({
      clips: [
        videoClip({ id: 'clip-v1', startUs: 0, durationUs: 4_000_000 }),
        videoClip({ id: 'clip-a1', trackId: 'audio-1', kind: 'audio', name: '已有配音', path: '/tmp/a.mp3', startUs: 0, durationUs: 4_000_000 }),
      ],
    })
    expect(findFreeAudioTrack(doc, 0, 4_000_000)).toBeUndefined()
    const planned = planSeparatedClips(doc, 'clip-v1', [
      { path: '/tmp/sep/a.m4a', name: '镜头-音频', role: 'audio' },
    ])
    expect(planned.tracks).toHaveLength(1)
    expect(planned.tracks[0]).toMatchObject({ kind: 'audio', name: '音频 2', locked: false, muted: false, hidden: false })
    expect(planned.clips).toHaveLength(1)
    expect(planned.clips[0]).toMatchObject({
      trackId: planned.tracks[0]!.id,
      name: '镜头-音频',
      path: '/tmp/sep/a.m4a',
      kind: 'audio',
      startUs: 0,
      durationUs: 4_000_000,
      trimStartUs: 0,
      speed: 1,
      volume: 1,
    })
    // 原视频片段保留不动
    expect(planned.document.clips.some(clip => clip.id === 'clip-v1' && clip.kind === 'video')).toBe(true)
    // 服务端记录不带撤销历史（撤销历史只在面板 Core.planSeparatedClips 里维护）。
    expect((planned.document as unknown as { undo?: unknown[] }).undo ?? []).toEqual([])
  })

  it('音频轨在该时间空闲时复用已有音频轨，不重复建轨', () => {
    const doc = makeDocument({
      clips: [
        videoClip({ id: 'clip-v1', startUs: 2_000_000, durationUs: 3_000_000 }),
        videoClip({ id: 'clip-a1', trackId: 'audio-1', kind: 'audio', name: '配音', path: '/tmp/a.mp3', startUs: 0, durationUs: 2_000_000 }),
      ],
    })
    const planned = planSeparatedClips(doc, 'clip-v1', [
      { path: '/tmp/sep/vocal.m4a', name: '镜头-人声', role: 'vocal' },
      { path: '/tmp/sep/accomp.m4a', name: '镜头-伴奏', role: 'accompaniment' },
    ])
    // 第一个产物放进现有音频轨（2s 起），第二个产物同区间冲突，自动新建音频轨
    expect(planned.clips[0]!.trackId).toBe('audio-1')
    expect(planned.clips[0]!.startUs).toBe(2_000_000)
    expect(planned.tracks).toHaveLength(1)
    expect(planned.clips[1]!.trackId).toBe(planned.tracks[0]!.id)
    expect(planned.clips[1]!.startUs).toBe(2_000_000)
    expect(planned.clips.map(clip => clip.kind)).toEqual(['audio', 'audio'])
  })

  it('锁定的音频轨不会被使用', () => {
    const doc = makeDocument({
      tracks: [
        { id: 'video-1', kind: 'video', name: '视频 1', locked: false, muted: false, hidden: false },
        { id: 'audio-1', kind: 'audio', name: '音频 1', locked: true, muted: false, hidden: false },
      ],
      clips: [videoClip({ id: 'clip-v1' })],
    })
    expect(findFreeAudioTrack(doc, 0, 4_000_000)).toBeUndefined()
    const planned = planSeparatedClips(doc, 'clip-v1', [{ path: '/tmp/a.m4a', name: 'a', role: 'audio' }])
    expect(planned.clips[0]!.trackId).not.toBe('audio-1')
  })

  it('音频轨同起点被占用但后面有空位时按步进寻找空隙', () => {
    const doc = makeDocument({
      clips: [
        videoClip({ id: 'clip-v1', startUs: 0, durationUs: 2_000_000 }),
        videoClip({ id: 'clip-a1', trackId: 'audio-1', kind: 'audio', name: '配音', path: '/tmp/a.mp3', startUs: 0, durationUs: 2_000_000 }),
      ],
    })
    expect(findFreeStartUs(doc, 'audio-1', 0, 2_000_000)).toBe(2_000_000)
  })

  it('源片段不存在、不是视频或产物为空时抛错', () => {
    const doc = makeDocument({ clips: [videoClip({ id: 'clip-a1', trackId: 'audio-1', kind: 'audio', path: '/tmp/a.mp3' })] })
    expect(() => planSeparatedClips(doc, 'missing', [{ path: '/tmp/a.m4a', name: 'a', role: 'audio' }])).toThrow(/不存在/)
    expect(() => planSeparatedClips(doc, 'clip-a1', [{ path: '/tmp/a.m4a', name: 'a', role: 'audio' }])).toThrow(/只有视频片段/)
    const videoDoc = makeDocument({ clips: [videoClip({ id: 'clip-v1' })] })
    expect(() => planSeparatedClips(videoDoc, 'clip-v1', [])).toThrow(/没有可添加的分离结果/)
  })
})

describe('AipddCutService.aipddcutEditorAction：separateAudio', () => {
  function makeService(): AipddCutService {
    return Object.create(AipddCutService.prototype) as AipddCutService
  }

  it('文件不存在时服务端动作报「找不到视频文件」', async () => {
    const doc = normalizeEditorDocument(makeDocument({
      clips: [videoClip({ id: 'clip-v1', path: join(home, 'missing.mp4'), name: '镜头.mp4' })],
    }))
    const saved = await saveEditorDocument(doc)
    await expect(makeService().aipddcutEditorAction({
      action: 'separateAudio',
      documentId: saved.id,
      clipId: 'clip-v1',
      mode: 'audio',
    })).rejects.toThrow(/找不到视频文件/)
  })

  it('缺少片段或片段不是视频时服务端动作报中文错误', async () => {
    const doc = normalizeEditorDocument(makeDocument({
      clips: [
        videoClip({ id: 'clip-v1', path: join(home, 'missing.mp4') }),
        videoClip({ id: 'clip-a1', trackId: 'audio-1', kind: 'audio', path: '/tmp/a.mp3' }),
      ],
    }))
    const saved = await saveEditorDocument(doc)
    await expect(makeService().aipddcutEditorAction({
      action: 'separateAudio',
      documentId: saved.id,
      clipId: 'nope',
      mode: 'audio',
    })).rejects.toThrow(/片段 nope 不存在/)
    await expect(makeService().aipddcutEditorAction({
      action: 'separateAudio',
      documentId: saved.id,
      clipId: 'clip-a1',
      mode: 'audio',
    })).rejects.toThrow(/只有视频片段/)
  })

  it('真实 ffmpeg 可用时端到端生成音频文件并把新片段写进文档', async () => {
    if (!(await realFfmpegAvailable())) {
      // 本机没有 ffmpeg：明确跳过真实执行用例（CI 不装 ffmpeg 时走不到这里的分支）。
      expect(await realFfmpegAvailable()).toBe(false)
      return
    }
    const source = join(home, 'real-source.mp4')
    await createSampleVideo(source)
    const doc = normalizeEditorDocument(makeDocument({
      clips: [videoClip({ id: 'clip-v1', path: source, name: '真实镜头.mp4', startUs: 0, durationUs: 1_500_000 })],
    }))
    const saved = await saveEditorDocument(doc)
    const result = await makeService().aipddcutEditorAction({
      action: 'separateAudio',
      documentId: saved.id,
      clipId: 'clip-v1',
      mode: 'audio',
    }) as {
      ok: boolean
      document: EditorDocumentRecord
      files: Array<{ path: string; name: string; role: string }>
      engine: string
      created: { tracks: unknown[]; clips: EditorClipRecord[] }
    }
    expect(result.ok).toBe(true)
    expect(result.engine).toBe('ffmpeg-audio-extract')
    expect(result.files).toHaveLength(1)
    expect(existsSync(result.files[0]!.path)).toBe(true)
    expect(result.document.clips).toHaveLength(2)
    const added = result.document.clips.find(clip => clip.kind === 'audio')!
    expect(added.name).toBe('真实镜头-音频')
    expect(added.path).toBe(result.files[0]!.path)
    const loaded = await loadEditorDocument(saved.id)
    expect(loaded.clips).toHaveLength(2)
    expect(loaded.clips.some(clip => clip.kind === 'audio' && clip.path === result.files[0]!.path)).toBe(true)
  })
})

/** 本机是否有可用的真实 ffmpeg（设置了 FFMPEG_PATH 或用 PATH 里的命令）。 */
function realFfmpegAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    const command = (process.env.FFMPEG_PATH || '').trim() || 'ffmpeg'
    const child = spawn(command, ['-hide_banner', '-version'], { windowsHide: true })
    child.once('error', () => resolve(false))
    child.once('close', (code) => resolve(code === 0))
  })
}

/** 用真实 ffmpeg 生成一个 2 秒带音轨的测试视频。 */
function createSampleVideo(output: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const command = (process.env.FFMPEG_PATH || '').trim() || 'ffmpeg'
    const child = spawn(command, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=2:size=160x120:rate=10',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', output,
    ], { windowsHide: true })
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    child.once('error', reject)
    child.once('close', (code) => { if (code === 0) resolve(); else reject(new Error(`ffmpeg 生成测试视频失败：${stderr}`)) })
  })
}
