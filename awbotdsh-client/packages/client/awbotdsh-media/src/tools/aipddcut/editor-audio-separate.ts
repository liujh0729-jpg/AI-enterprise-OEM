/**
 * 时间线视频片段的音频分离与人声分离（服务端，本机 ffmpeg）。
 *
 * - `audio`：从视频里提取完整音轨，生成新的音频文件（AAC / m4a）。
 * - `vocal`：把视频音轨拆成人声与伴奏两个音频文件。
 *
 * 本机没有专用分离引擎（demucs / spleeter / uvr 等）时，`vocal` 采用 ffmpeg 的中置/侧向
 * 声道提取近似方案（见 `separationAudioFilters`）：立体声里人声通常位于中置（左右声道相同），
 * 伴奏呈现为左右声道的差异；因此人声取 mid=(L+R)/2，伴奏取 side=(L−R)/2。
 * 这是粗糙的声学近似，不等同于基于模型的音源分离，界面会如实提示。
 *
 * 输出文件写到 `<剪辑根>/editor/media/<documentId>/<安全名>-<角色>-<短id>.m4a`，
 * 由预览接口 `GET aipddcut/editor/media?path=...` 读取。
 */
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { access, mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  editorRoot,
  type EditorClipRecord,
  type EditorDocumentRecord,
  type EditorTrackRecord,
} from './editor-persist.js'
import { exportBaseName } from './editor-render.js'
import { FFMPEG_MISSING_MESSAGE, ffmpegCommand, ffprobeCommand } from './process.js'

/** 分离模式：`audio` 分离音频；`vocal` 人声分离（人声 + 伴奏）。 */
export type SeparationMode = 'audio' | 'vocal'

/** 分离产物角色：整段音频 / 人声 / 伴奏。 */
export type SeparationRole = 'audio' | 'vocal' | 'accompaniment'

/** 一个分离产物：绝对路径、显示名与角色。 */
export interface SeparationFile {
  /** 生成文件的绝对路径。 */
  readonly path: string
  /** 片段显示名（如「镜头-音频」「镜头-人声」「镜头-伴奏」）。 */
  readonly name: string
  readonly role: SeparationRole
}

/** 分离结果：产物列表、使用的引擎标识与提醒。 */
export interface SeparationResult {
  readonly files: SeparationFile[]
  /** 引擎标识：`ffmpeg-audio-extract` 或 `ffmpeg-center-side`。 */
  readonly engine: string
  readonly warnings: string[]
}

/** 进程执行依赖：默认走真实 ffmpeg / ffprobe，测试可注入假实现。 */
export interface SeparationRunner {
  /** 运行 ffmpeg（非零退出即失败）；`command` 是 ffmpeg 可执行文件。 */
  ffmpeg(command: string, args: readonly string[], timeoutMs: number): Promise<void>
  /** 运行 ffprobe 并返回 stdout；`command` 是 ffprobe 可执行文件。 */
  ffprobe(command: string, args: readonly string[], timeoutMs: number): Promise<string>
}

/** 找不到 ffmpeg / ffprobe 时的统一提示（与 editor-render.ts 同一口径）。 */
export const SEPARATION_FFMPEG_MISSING_MESSAGE = FFMPEG_MISSING_MESSAGE

/** 单条 ffmpeg 命令的超时（1 小时，与 editor-render 一致）。 */
const FFMPEG_TIMEOUT_MS = 60 * 60_000
const FFPROBE_TIMEOUT_MS = 60_000
/** 输出音频采样率与码率（与导出渲染的 AAC 输出一致）。 */
const AUDIO_RATE = 48000
const AUDIO_BITRATE = '192k'
/** 人声近似的 80Hz 低切：去掉鼓、贝斯等低频伴奏。 */
const VOCAL_HIGHPASS_HZ = 80

/** 分离产物目录：`<剪辑根>/editor/media/<documentId>`。 */
export function separationMediaRoot(documentId: string): string {
  return join(editorRoot(), 'media', documentId)
}

/** 分离后新片段的中文角色名。 */
export function separationRoleLabel(role: SeparationRole): string {
  return role === 'audio' ? '音频' : role === 'vocal' ? '人声' : '伴奏'
}

/** 分离后新片段的显示名：`<原片段名>-<角色>`（去掉原素材扩展名，最长 80 字）。 */
export function separationClipName(sourceName: string, role: SeparationRole): string {
  const raw = String(sourceName ?? '').trim()
  const withoutExt = raw.replace(/\.[A-Za-z0-9]{1,8}$/u, '')
  const base = exportBaseName(withoutExt === '' ? raw : withoutExt, '视频')
  return `${base.slice(0, 74)}-${separationRoleLabel(role)}`
}

/**
 * 分离输出的音频滤镜（不含 `-af` 前缀，空数组表示直接复制音轨）。
 *
 * - `audio`：不处理，原样提取。
 * - `vocal`：立体声时用 `pan` 做中置/侧向提取：人声 = mid = (L+R)/2，伴奏 = side = (L−R)/2；
 *   人声再叠加 80Hz 高通去掉低频伴奏。单声道无法区分中置与侧向，调用方必须先拒绝。
 * @param role - 产物角色。
 * @returns ffmpeg `-af` 滤镜数组；空数组表示不加 `-af`。
 */
export function separationAudioFilters(role: SeparationRole): string[] {
  if (role === 'audio') return []
  if (role === 'vocal') {
    return [
      'pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1',
      `highpass=f=${VOCAL_HIGHPASS_HZ}`,
    ]
  }
  // side=(L−R)/2：左右声道保持原有立体声像。
  return ['pan=stereo|c0=0.5*c0-0.5*c1|c1=0.5*c1-0.5*c0']
}

/**
 * 速度换算成 ffmpeg `atempo` 链（每个 atempo 只接受 0.5–2，超出时串联）。
 * @param speed - 片段速度（0.1–10）；1 返回空数组。
 * @returns atempo 滤镜列表。
 */
export function atempoFilters(speed: number): string[] {
  const clamped = Math.min(10, Math.max(0.1, Number.isFinite(speed) ? speed : 1))
  if (Math.abs(clamped - 1) < 1e-6) return []
  const filters: string[] = []
  let remaining = clamped
  while (remaining > 2) {
    filters.push('atempo=2')
    remaining /= 2
  }
  while (remaining < 0.5) {
    filters.push('atempo=0.5')
    remaining /= 0.5
  }
  filters.push(`atempo=${remaining.toFixed(6)}`)
  return filters
}

/** 只取路径基线（去掉目录），用于错误提示与临时文件。 */
function baseNameOf(path: string): string {
  return path.split(/[\\/]/u).pop() || path
}

/** 把秒数格式化为 6 位小数。 */
function sec(us: number): string {
  return (Math.max(0, us) / 1_000_000).toFixed(6)
}

/**
 * 探测一个媒体文件的音频流信息。
 * @returns 有音频流时为声道数（0 表示未知）；没有音频流时返回 null。
 */
export async function probeAudioChannels(
  path: string,
  runner: SeparationRunner = defaultRunner(),
): Promise<number | null> {
  const command = ffprobeCommand()
  let stdout = ''
  try {
    stdout = await runner.ffprobe(
      command,
      ['-v', 'error', '-show_entries', 'stream=codec_type,channels', '-of', 'json', path],
      FFPROBE_TIMEOUT_MS,
    )
  } catch (error) {
    if (error instanceof Error && error.message === SEPARATION_FFMPEG_MISSING_MESSAGE) throw error
    throw new Error(`无法读取视频「${baseNameOf(path)}」的信息：${error instanceof Error ? error.message : String(error)}`)
  }
  let parsed: { streams?: Array<{ codec_type?: string; channels?: number }> }
  try {
    parsed = JSON.parse(stdout) as { streams?: Array<{ codec_type?: string; channels?: number }> }
  } catch {
    throw new Error(`无法解析视频「${baseNameOf(path)}」的媒体信息`)
  }
  const audio = (parsed.streams ?? []).find(stream => stream.codec_type === 'audio')
  if (audio === undefined) return null
  const channels = Number(audio.channels)
  return Number.isFinite(channels) && channels > 0 ? channels : 0
}

/** 运行 ffmpeg；非零退出即失败，错误信息保留 stderr 末尾。 */
function spawnFfmpeg(command: string, args: readonly string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, ['-hide_banner', '-nostdin', ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`${command} 执行超时（${Math.round(timeoutMs / 1000)} 秒）`))
    }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.once('error', (error) => {
      clearTimeout(timer)
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(new Error(SEPARATION_FFMPEG_MISSING_MESSAGE))
        return
      }
      reject(new Error(`${command} 启动失败：${error.message}`))
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      if (code === 0) { resolve(); return }
      reject(new Error(`ffmpeg 失败：${(stderr || stdout).trim().slice(-600)}`))
    })
  })
}

/** 运行 ffprobe 并返回 stdout。 */
function spawnFfprobe(command: string, args: readonly string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, ['-v', 'error', ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`${command} 执行超时`))
    }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.once('error', (error) => {
      clearTimeout(timer)
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(new Error(SEPARATION_FFMPEG_MISSING_MESSAGE))
        return
      }
      reject(new Error(`${command} 启动失败：${error.message}`))
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      if (code === 0) { resolve(stdout); return }
      reject(new Error(`ffprobe 失败：${stderr.trim().slice(-400)}`))
    })
  })
}

/** 默认执行器：真实调用本机 ffmpeg / ffprobe。 */
export function defaultRunner(): SeparationRunner {
  return { ffmpeg: spawnFfmpeg, ffprobe: spawnFfprobe }
}

/** 分离选项：模式、可替换的执行器。 */
export interface SeparateClipOptions {
  readonly mode?: SeparationMode
  readonly runner?: SeparationRunner
}

/**
 * 从视频片段提取音频或分离人声与伴奏。
 *
 * 只用片段在时间线上可见的区间：从素材 `trimStartUs` 开始取 `durationUs × speed` 的源音频，
 * 再按 `speed` 用 `atempo` 调整到时间线时长；原视频文件不改动。
 * @param documentId - 所属剪辑文档 id（产物目录按它隔离）。
 * @param clip - 被分离的片段（必须是 kind=video 且有本地素材路径）。
 * @param options - 模式与执行器。
 * @returns 生成的音频文件（带角色与显示名）、引擎标识与提醒。
 * @throws 片段不是视频 / 没有素材路径 / 文件不存在 / 没有音轨 / 单声道人声分离 / ffmpeg 失败。
 */
export async function separateClipAudio(
  documentId: string,
  clip: Pick<EditorClipRecord, 'id' | 'name' | 'path' | 'kind' | 'startUs' | 'durationUs' | 'trimStartUs' | 'speed'>,
  options: SeparateClipOptions = {},
): Promise<SeparationResult> {
  if (clip.kind !== 'video') {
    throw new Error('只有视频片段支持分离音频或人声分离')
  }
  const source = String(clip.path ?? '').trim()
  if (source === '') {
    throw new Error('该视频片段没有素材路径，无法分离音频')
  }
  const mode: SeparationMode = options.mode === 'vocal' ? 'vocal' : 'audio'
  const runner = options.runner ?? defaultRunner()
  try {
    await access(source)
  } catch {
    throw new Error(`找不到视频文件：${source}`)
  }
  const channels = await probeAudioChannels(source, runner)
  if (channels === null) {
    throw new Error(`视频「${clip.name || baseNameOf(source)}」没有音轨，无法分离音频；请选择带声音的视频片段`)
  }
  if (mode === 'vocal' && channels === 1) {
    throw new Error('该视频的音轨是单声道，无法分离人声与伴奏；请使用立体声素材')
  }

  const durationUs = Math.max(100_000, Math.round(clip.durationUs))
  const trimStartUs = Math.max(0, Math.round(clip.trimStartUs ?? 0))
  const speed = Math.min(10, Math.max(0.1, Number(clip.speed) || 1))
  // 时间线片段对应的源区间：速度 2 倍时，2 秒时间线对应 4 秒源素材。
  const sourceDurationUs = Math.max(100_000, Math.round(durationUs * speed))

  const roles: SeparationRole[] = mode === 'vocal' ? ['vocal', 'accompaniment'] : ['audio']
  const dir = separationMediaRoot(documentId)
  await mkdir(dir, { recursive: true })

  const files: SeparationFile[] = []
  const tempFiles: string[] = []
  const committed: string[] = []
  try {
    for (const role of roles) {
      const name = separationClipName(clip.name, role)
      const safeBase = exportBaseName(name, '分离音频')
      const fileName = `${safeBase}-${randomUUID().slice(0, 6)}.m4a`
      const output = join(dir, fileName)
      const temp = `${output}.${randomUUID().slice(0, 6)}.tmp.m4a`
      tempFiles.push(temp)
      const args: string[] = ['-y']
      if (trimStartUs > 0) args.push('-ss', sec(trimStartUs))
      args.push('-t', sec(sourceDurationUs), '-i', source)
      args.push('-vn', '-map', '0:a:0')
      const filters = [...separationAudioFilters(role), ...atempoFilters(speed)]
      if (filters.length > 0) args.push('-af', filters.join(','))
      args.push('-c:a', 'aac', '-b:a', AUDIO_BITRATE, '-ar', String(AUDIO_RATE), '-ac', '2', temp)
      await runner.ffmpeg(ffmpegCommand(), args, FFMPEG_TIMEOUT_MS)
      await rename(temp, output)
      committed.push(output)
      files.push({ path: output, name, role })
    }
  } catch (error) {
    await Promise.all([...tempFiles, ...committed].map(file => rm(file, { force: true }).catch(() => undefined)))
    throw error
  }

  const warnings: string[] = []
  if (mode === 'vocal') {
    warnings.push('人声分离使用 ffmpeg 中置/侧向声道提取近似，人声居中、伴奏偏两侧的立体声素材效果较好')
  }
  return {
    files,
    engine: mode === 'vocal' ? 'ffmpeg-center-side' : 'ffmpeg-audio-extract',
    warnings,
  }
}

/** 新增音频轨的默认命名：`音频 N`（与面板 editor-core.addTrack 一致）。 */
function nextAudioTrack(document: EditorDocumentRecord): EditorTrackRecord {
  const count = document.tracks.filter(track => track.kind === 'audio').length + 1
  return {
    id: `audio-${count}-${Date.now().toString(36)}`,
    kind: 'audio',
    name: `音频 ${count}`,
    locked: false,
    muted: false,
    hidden: false,
  }
}

/**
 * 时间线上有空位的音频轨：按文档顺序取第一条未锁定、且在 [startUs, startUs+durationUs) 没有重叠的音频轨。
 * 都找不到时返回 undefined（调用方新建轨道或后移）。
 */
export function findFreeAudioTrack(
  document: EditorDocumentRecord,
  startUs: number,
  durationUs: number,
): EditorTrackRecord | undefined {
  return document.tracks.find(track =>
    track.kind === 'audio'
    && !track.locked
    && !document.clips.some(clip =>
      clip.trackId === track.id
      && startUs < clip.startUs + clip.durationUs
      && clip.startUs < startUs + durationUs))
}

/** 轨道上从 startUs 起找第一个不重叠的起点：先试原位置，冲突时每次后移一个片段时长（最多 60 次）。 */
export function findFreeStartUs(
  document: EditorDocumentRecord,
  trackId: string,
  startUs: number,
  durationUs: number,
): number {
  let start = Math.max(0, Math.round(startUs))
  const clashes = (at: number): boolean => document.clips.some(clip =>
    clip.trackId === trackId && at < clip.startUs + clip.durationUs && clip.startUs < at + durationUs)
  for (let attempt = 0; attempt < 60 && clashes(start); attempt += 1) start += durationUs
  if (clashes(start)) throw new Error('音频轨道没有足够的空位放置分离结果，请先整理时间线')
  return start
}

/** 服务端一次分离规划的结果：新文档、生成的轨道与片段。 */
export interface PlannedSeparation {
  readonly document: EditorDocumentRecord
  readonly tracks: EditorTrackRecord[]
  readonly clips: EditorClipRecord[]
}

/**
 * 把分离产物加到文档上：优先放在与视频片段同一时间的空闲音频轨；没有空闲音频轨就自动新建。
 * 每个产物都生成一个 `kind: 'audio'` 的片段，保留原视频片段不动。
 * @param document - 原文档。
 * @param sourceClipId - 被分离的视频片段 id。
 * @param files - 分离产物（路径 / 显示名 / 角色）。
 * @returns 新文档（未落盘）与新增的轨道、片段。
 */
export function planSeparatedClips(
  document: EditorDocumentRecord,
  sourceClipId: string,
  files: readonly SeparationFile[],
): PlannedSeparation {
  const source = document.clips.find(clip => clip.id === sourceClipId)
  if (source === undefined) throw new Error(`片段 ${sourceClipId} 不存在`)
  if (source.kind !== 'video') throw new Error('只有视频片段支持分离音频或人声分离')
  if (files.length === 0) throw new Error('没有可添加的分离结果')
  // 每个产物都必须是 kind=audio，且只能放到音频轨上。
  const durationUs = Math.max(100_000, Math.round(source.durationUs))
  let tracks = [...document.tracks]
  let clips = [...document.clips]
  const createdTracks: EditorTrackRecord[] = []
  const createdClips: EditorClipRecord[] = []
  for (const file of files) {
    let working: EditorDocumentRecord = { ...document, tracks, clips }
    let track = findFreeAudioTrack(working, source.startUs, durationUs)
    if (track === undefined) {
      track = nextAudioTrack(working)
      tracks = [...tracks, track]
      createdTracks.push(track)
      working = { ...document, tracks, clips }
    }
    const startUs = findFreeStartUs(working, track.id, source.startUs, durationUs)
    const clip: EditorClipRecord = {
      id: `clip-${randomUUID().replace(/-/g, '').slice(0, 10)}`,
      trackId: track.id,
      name: file.name.slice(0, 80),
      path: file.path,
      kind: 'audio',
      startUs,
      durationUs,
      trimStartUs: 0,
      speed: 1,
      volume: 1,
      text: '',
    }
    clips = [...clips, clip]
    createdClips.push(clip)
  }
  return {
    document: { ...document, tracks, clips, updatedAt: new Date().toISOString() },
    tracks: createdTracks,
    clips: createdClips,
  }
}
