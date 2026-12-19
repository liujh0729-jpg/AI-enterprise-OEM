import { unlink } from 'node:fs/promises'
import { extname } from 'node:path'
import type { ToolExecutor, ToolField } from '../fields.js'
import { modelFieldHint } from '../fields.js'
import type { ToolFile, ToolRun } from '../run.js'
import { quoteFilterPath } from '../../media/filter-escape.js'
import { flag, oneOf, text, uploads, type UploadedInput } from './shared.js'

const FPS = 30
/** Hard ceiling for one finished mix; longer narration is trimmed by the render. */
const MAX_TOTAL_SECONDS = 600
/** Defensive clip-count ceiling so a short material pool cannot loop forever. */
const MAX_CLIPS = 600
/** Video materials shorter than this cannot be cut into a clip. */
const MIN_VIDEO_SECONDS = 0.5
/** A video tail shorter than this is folded into the previous segment. */
const MIN_VIDEO_TAIL_SECONDS = 0.2
const SEGMENT_FADE_SECONDS = 0.25
const BGM_FADE_SECONDS = 1.2
/** Longest cue text in reading weight (CJK 1, other visible characters 0.55). */
const CUE_MAX_WEIGHT = 18
/** A cue shorter than this folds into a neighbour. */
const CUE_MIN_MS = 700
/** Reading speed used only when the narration duration cannot be probed. */
const CHARS_PER_SECOND = 4.8

const DEFAULT_ASPECT = '9:16'
const DEFAULT_RESOLUTION = '720p'
const DEFAULT_FIT = 'cover'
const DEFAULT_TRANSITION = 'fade'
const DEFAULT_CLIP_SECONDS = 3
const DEFAULT_SUBTITLE_SIZE = 'medium'
const DEFAULT_BGM_VOLUME = 0.2

type Aspect = '9:16' | '16:9' | '1:1'
type Resolution = '720p' | '1080p'
type FitMode = 'cover' | 'contain'
type Transition = 'fade' | 'none'
type SubtitleSize = 'small' | 'medium' | 'large'
type MediaKind = 'image' | 'video'
/** How the returned subtitles relate to the returned video. */
type SubtitleMode = 'burned' | 'external' | 'off'

const ASPECTS: readonly Aspect[] = ['9:16', '16:9', '1:1']
const RESOLUTIONS: readonly Resolution[] = ['720p', '1080p']
const FIT_MODES: readonly FitMode[] = ['cover', 'contain']
const TRANSITIONS: readonly Transition[] = ['fade', 'none']
const SUBTITLE_SIZES: readonly SubtitleSize[] = ['small', 'medium', 'large']

const CANVAS: Readonly<Record<Aspect, Readonly<Record<Resolution, readonly [number, number]>>>> = {
  '9:16': { '720p': [720, 1280], '1080p': [1080, 1920] },
  '16:9': { '720p': [1280, 720], '1080p': [1920, 1080] },
  '1:1': { '720p': [720, 720], '1080p': [1080, 1080] },
}

/** Subtitle font size as a fraction of the canvas short side. */
const SUBTITLE_SCALES: Readonly<Record<SubtitleSize, number>> = { small: 0.046, medium: 0.058, large: 0.072 }

const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif', '.heic'])

/** One narration subtitle line on the rendering timeline. */
interface SubtitleCue {
  readonly startMs: number
  readonly endMs: number
  readonly text: string
}

/** One uploaded source: an image without a duration, or a video with its probed length. */
interface MixMaterial {
  readonly kind: MediaKind
  readonly relative: string
  readonly name: string
  readonly duration: number
}

/** One planned clip: which material, where it starts, how long it runs, whether its input loops. */
interface PlannedClip {
  readonly materialIndex: number
  readonly sourceStart: number
  readonly duration: number
  readonly loop: boolean
}

function at<T>(items: readonly T[], index: number, label: string): T {
  const value = items[index]
  if (value === undefined) throw new Error(`${label} 索引越界：${index}`)
  return value
}

/** Read a bounded float; non-finite values fall back. */
function ratio(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function mediaKind(item: UploadedInput): MediaKind {
  const fromName = extname(item.name).toLowerCase()
  const ext = fromName || extname(item.relative).toLowerCase()
  return IMAGE_EXTENSIONS.has(ext) ? 'image' : 'video'
}

/** Narration length fallback used only when the speech file has no probed duration. */
function estimateSeconds(value: string): number {
  let chars = 0
  for (const char of value) if (!/\s/.test(char)) chars += 1
  return Math.max(1, chars / CHARS_PER_SECOND)
}

/**
 * Build the narration writing instruction for a mix: plain spoken text, no headings,
 * short sentences and no greeting boilerplate.
 */
function buildMixScriptPrompt(subject: string): string {
  return [
    `你是短视频口播文案编导。请以「${subject}」为主题写一段适合混剪短视频的口播文案。`,
    '要求：',
    '- 直接输出口播正文，不要标题、说明、序号或 Markdown 标记；',
    '- 使用与主题一致的语言（主题为中文时用中文），全文 120-220 字；',
    '- 开头 1-2 句抛出钩子吸引停留，中段 2-3 个要点层层递进，结尾给一句自然的行动号召；',
    '- 句子短促、口语化、有节奏感，适合配音朗读；',
    '- 不要出现「大家好」「欢迎收看」这类套话。',
  ].join('\n')
}

// --------------------------------------------------------------------------- //
// Subtitle timing
// --------------------------------------------------------------------------- //

const SENTENCE_SPLIT = /(?<=[。！？!?；;…])/u
const CLAUSE_SPLIT = /(?<=[，,、：:])/u

/** Reading weight of one text run: CJK counts 1, other visible characters 0.55. */
function cueWeight(value: string): number {
  let weight = 0
  for (const char of value) {
    if (/\s/.test(char)) continue
    weight += (char.codePointAt(0) ?? 0) > 0x2e80 ? 1 : 0.55
  }
  return weight
}

/** Last-resort split of an unpunctuated run, cut where the weight budget runs out. */
function hardSplit(value: string, maxWeight: number): string[] {
  const pieces: string[] = []
  let current = ''
  let currentWeight = 0
  for (const char of value) {
    const charWeight = /\s/.test(char) ? 0 : (char.codePointAt(0) ?? 0) > 0x2e80 ? 1 : 0.55
    if (current !== '' && currentWeight + charWeight > maxWeight) {
      pieces.push(current)
      current = ''
      currentWeight = 0
    }
    current += char
    currentWeight += charWeight
  }
  if (current !== '') pieces.push(current)
  return pieces
}

/** Split narration into cue texts: sentence end, then clauses, then a weight-bounded cut. */
function splitIntoPieces(value: string): string[] {
  const pieces: string[] = []
  for (const rawSentence of value.split(SENTENCE_SPLIT)) {
    const sentence = rawSentence.trim()
    if (sentence === '') continue
    if (cueWeight(sentence) <= CUE_MAX_WEIGHT) {
      pieces.push(sentence)
      continue
    }
    let buffer = ''
    for (const rawClause of sentence.split(CLAUSE_SPLIT)) {
      const clause = rawClause.trim()
      if (clause === '') continue
      const candidate = `${buffer}${clause}`
      if (buffer !== '' && cueWeight(candidate) > CUE_MAX_WEIGHT) {
        pieces.push(...hardSplit(buffer, CUE_MAX_WEIGHT))
        buffer = clause
      } else {
        buffer = candidate
      }
    }
    if (buffer !== '') pieces.push(...hardSplit(buffer, CUE_MAX_WEIGHT))
  }
  return pieces
}

/**
 * Spread one narration duration across cue texts by reading weight, then fold lines
 * shorter than {@link CUE_MIN_MS} into a neighbour so every cue stays readable.
 */
function buildSubtitleCues(value: string, durationMs: number): SubtitleCue[] {
  const clean = value.split(/\s+/u).filter(Boolean).join(' ')
  const totalMs = Math.max(0, Math.round(durationMs))
  if (clean === '' || totalMs <= 0) return []
  const pieces = splitIntoPieces(clean)
  if (pieces.length === 0) return []
  const weights = pieces.map(piece => cueWeight(piece) || 1)
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0)
  const cues: SubtitleCue[] = []
  let cursor = 0
  pieces.forEach((piece, index) => {
    const weight = at(weights, index, '字幕权重')
    const end = index === pieces.length - 1 ? totalMs : cursor + Math.max(1, Math.round((weight / totalWeight) * totalMs))
    cues.push({ startMs: cursor, endMs: end, text: piece })
    cursor = end
  })

  const merged: SubtitleCue[] = []
  for (const cue of cues) {
    const previous = merged[merged.length - 1]
    if (previous !== undefined && cue.endMs - cue.startMs < CUE_MIN_MS) {
      merged[merged.length - 1] = { startMs: previous.startMs, endMs: cue.endMs, text: `${previous.text}${cue.text}` }
      continue
    }
    merged.push(cue)
  }
  while (merged.length > 1) {
    const first = at(merged, 0, '字幕首条')
    if (first.endMs - first.startMs >= CUE_MIN_MS) break
    merged.shift()
    const second = at(merged, 0, '字幕次条')
    merged[0] = { startMs: first.startMs, endMs: second.endMs, text: `${first.text}${second.text}` }
  }
  return merged
}

function srtTimestamp(milliseconds: number): string {
  const total = Math.max(0, Math.round(milliseconds))
  const pad = (value: number, width: number): string => String(value).padStart(width, '0')
  const hours = Math.floor(total / 3_600_000)
  const minutes = Math.floor((total % 3_600_000) / 60_000)
  const seconds = Math.floor((total % 60_000) / 1000)
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)},${pad(total % 1000, 3)}`
}

/** Render cues as SRT text for the `subtitles` filter or as an external sidecar. */
function formatSrt(cues: readonly SubtitleCue[]): string {
  const blocks = cues.map((cue, index) => `${index + 1}\n${srtTimestamp(cue.startMs)} --> ${srtTimestamp(cue.endMs)}\n${cue.text}`)
  return blocks.length === 0 ? '' : `${blocks.join('\n\n')}\n`
}

// --------------------------------------------------------------------------- //
// Clip planning
// --------------------------------------------------------------------------- //

function isUsable(material: MixMaterial): boolean {
  return material.kind === 'image' || material.duration >= MIN_VIDEO_SECONDS
}

/** Cuts one material into `(start, duration)` segments under the per-clip cap. */
function materialSegments(material: MixMaterial, clipCap: number): Array<{ start: number; duration: number }> {
  if (material.kind === 'image') return [{ start: 0, duration: clipCap }]
  const segments: Array<{ start: number; duration: number }> = []
  let start = 0
  while (start + MIN_VIDEO_TAIL_SECONDS < material.duration) {
    const duration = Math.min(clipCap, material.duration - start)
    segments.push({ start, duration })
    start += duration
  }
  return segments
}

/**
 * Fill `targetSeconds` by consuming materials in upload order, cycling each material's
 * segments and restarting from its head once it runs out.
 */
function planClips(materials: readonly MixMaterial[], clipCap: number, targetSeconds: number): PlannedClip[] {
  const cap = Math.max(0.5, clipCap)
  const usable = materials.flatMap((material, index) => (isUsable(material) ? [{ index, material }] : []))
  if (usable.length === 0) throw new Error('没有可用素材：视频素材需至少 0.5 秒，或改用图片')
  const plan: PlannedClip[] = []
  let remaining = Math.max(0, targetSeconds)
  let materialCursor = 0
  let segmentCursor = 0
  let guard = 0
  while (remaining > 0.05) {
    guard += 1
    if (guard > MAX_CLIPS) throw new Error(`混剪片段超过 ${MAX_CLIPS} 个上限，请减少素材或缩短文案`)
    const entry = at(usable, materialCursor % usable.length, '可用素材')
    const segments = materialSegments(entry.material, cap)
    if (segments.length === 0) {
      materialCursor += 1
      continue
    }
    const slot = segmentCursor % segments.length
    const segment = at(segments, slot, '素材分段')
    if (slot === segments.length - 1) {
      materialCursor += 1
      segmentCursor = 0
    } else {
      segmentCursor += 1
    }
    const take = Math.min(segment.duration, remaining)
    plan.push({ materialIndex: entry.index, sourceStart: segment.start, duration: take, loop: false })
    remaining -= take
  }

  const lastIndex = plan.length - 1
  const last = plan[lastIndex]
  if (last !== undefined && remaining > 1e-6) {
    const material = at(materials, last.materialIndex, '素材')
    const duration = last.duration + remaining
    const loop = material.kind === 'video' && last.sourceStart + duration > material.duration + 1e-3
    plan[lastIndex] = { ...last, duration, loop }
  }
  return plan
}

// --------------------------------------------------------------------------- //
// ffmpeg stages
// --------------------------------------------------------------------------- //

function concatListLine(path: string): string {
  return `file '${path.split('\\').join('/').replace(/'/g, "'\\''")}'`
}

function subtitleStyle(width: number, height: number, size: SubtitleSize): string {
  const fontSize = Math.max(28, Math.round(Math.min(width, height) * SUBTITLE_SCALES[size]))
  const marginV = Math.max(24, Math.round(height * 0.06))
  return `FontSize=${fontSize},PrimaryColour=&H00FFFFFF,OutlineColour=&H66000000,BorderStyle=1,Outline=1,Shadow=0,Alignment=2,MarginV=${marginV}`
}

/** Render one normalized clip on the canvas; source audio is discarded. */
async function renderSegment(input: {
  run: ToolRun
  material: MixMaterial
  clip: PlannedClip
  width: number
  height: number
  fit: FitMode
  fade: boolean
  outputPath: string
  position: string
}): Promise<void> {
  const { run, material, clip } = input
  const duration = Math.max(0.1, clip.duration)
  const source = run.absolute(material.relative)
  const args = ['-y']
  if (material.kind === 'image') {
    args.push('-loop', '1', '-framerate', String(FPS), '-t', duration.toFixed(3), '-i', source)
  } else {
    if (clip.loop) args.push('-stream_loop', '-1')
    args.push('-ss', Math.max(0, clip.sourceStart).toFixed(3), '-t', duration.toFixed(3), '-i', source)
  }
  const chains: string[] = []
  if (input.fit === 'cover') {
    chains.push(
      `scale=${input.width}:${input.height}:force_original_aspect_ratio=increase`,
      `crop=${input.width}:${input.height}`,
    )
  } else {
    chains.push(
      `scale=${input.width}:${input.height}:force_original_aspect_ratio=decrease`,
      `pad=${input.width}:${input.height}:(ow-iw)/2:(oh-ih)/2:color=black`,
    )
  }
  chains.push(`fps=${FPS}`, 'setsar=1')
  if (input.fade) {
    const fade = Math.min(SEGMENT_FADE_SECONDS, duration / 3)
    chains.push(
      `fade=t=in:st=0:d=${fade.toFixed(3)}`,
      `fade=t=out:st=${Math.max(0, duration - fade).toFixed(3)}:d=${fade.toFixed(3)}`,
    )
  }
  chains.push('format=yuv420p')
  args.push(
    '-vf', chains.join(','),
    '-an',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    input.outputPath,
  )
  await run.ffmpeg(args, `渲染混剪片段 ${input.position}`)
}

/** Concatenate normalized clips into one silent timeline; returns the written list file. */
async function concatSegments(run: ToolRun, segments: readonly string[], listName: string, outputPath: string): Promise<ToolFile> {
  const body = `${segments.map(path => concatListLine(path)).join('\n')}\n`
  const list = await run.save(listName, Buffer.from(body, 'utf8'))
  await run.ffmpeg(
    ['-y', '-f', 'concat', '-safe', '0', '-i', list.path,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-an',
      outputPath],
    '拼接混剪片段',
  )
  return list
}

/**
 * Final pass: narration plus optional looping BGM, with the subtitles filter when this
 * attempt asks for it. Every path is already absolute inside the project asset directory.
 */
async function mixFinal(input: {
  run: ToolRun
  videoPath: string
  narrationPath: string
  bgmPath: string
  srtPath: string
  totalSeconds: number
  burnSubtitles: boolean
  style: string
  bgmVolume: number
  outputPath: string
}): Promise<void> {
  const { run } = input
  const total = input.totalSeconds.toFixed(3)
  const args = ['-y', '-i', input.videoPath]
  const filters: string[] = []
  args.push('-i', input.narrationPath)
  filters.push('[1:a]volume=1.0,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[a1]')
  let audioLabel = '[a1]'
  if (input.bgmPath !== '') {
    const fadeStart = Math.max(0, input.totalSeconds - BGM_FADE_SECONDS)
    args.push('-stream_loop', '-1', '-t', total, '-i', input.bgmPath)
    filters.push(
      `[2:a]volume=${input.bgmVolume.toFixed(4)}`
      + `,afade=t=out:st=${fadeStart.toFixed(3)}:d=${BGM_FADE_SECONDS.toFixed(3)}`
      + ',aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[a2]',
    )
    filters.push('[a1][a2]amix=inputs=2:duration=longest:dropout_transition=0[aout]')
    audioLabel = '[aout]'
  }
  let videoLabel = '0:v:0'
  if (input.burnSubtitles) {
    filters.push(`[0:v]subtitles=filename=${quoteFilterPath(input.srtPath)}:force_style='${input.style}'[v]`)
    videoLabel = '[v]'
  }
  args.push(
    '-filter_complex', filters.join(';'),
    '-map', videoLabel,
    '-map', audioLabel,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-ar', '48000', '-ac', '2',
    '-t', total,
    '-movflags', '+faststart',
    input.outputPath,
  )
  await run.ffmpeg(args, input.burnSubtitles ? '烧录字幕并混音' : '混音')
}

/** Best-effort removal of intermediate render files; failures stay silent on purpose. */
async function cleanup(paths: readonly string[]): Promise<void> {
  for (const path of paths) {
    try {
      await unlink(path)
    } catch {
      // A missing intermediate only means its stage already failed; nothing to report.
    }
  }
}

/**
 * Mix uploaded images and videos into one short video: narration from the supplied or
 * generated script, optional looping BGM, and timed subtitles burned when ffmpeg allows.
 * @param input - panel submission; every declared field is consumed here.
 * @param run - toolbox runtime bound to one project asset directory.
 * @returns `video_url`/`video_relative`, `srt_url`/`srt_relative`, `script` and
 * `duration_sec`, plus how the subtitles ended up in the video.
 */
async function runVideoMix(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const materials = uploads(input.materials)
  if (materials.length === 0) throw new Error('请至少上传一份图片或视频素材')

  const aspect = oneOf(input.aspect, ASPECTS, DEFAULT_ASPECT)
  const resolution = oneOf(input.resolution, RESOLUTIONS, DEFAULT_RESOLUTION)
  const [width, height] = CANVAS[aspect][resolution]
  const fit = oneOf(input.fit, FIT_MODES, DEFAULT_FIT)
  const transition = oneOf(input.transition, TRANSITIONS, DEFAULT_TRANSITION)
  const clipSeconds = ratio(input.clip_seconds, DEFAULT_CLIP_SECONDS, 1, 10)
  const subtitleEnabled = flag(input.subtitles, true)
  const subtitleSize = oneOf(input.subtitle_size, SUBTITLE_SIZES, DEFAULT_SUBTITLE_SIZE)
  const bgmVolume = ratio(input.bgm_volume, DEFAULT_BGM_VOLUME, 0, 2)
  const bgm = uploads(input.bgm)[0]
  const subject = text(input.subject)
  const modelText = text(input.model_text)
  const modelAudio = text(input.model_audio)
  const voice = text(input.voice)

  let script = text(input.script)
  if (script === '') {
    if (subject === '') throw new Error('请填写主题，或直接粘贴口播文案')
    run.progress(0, 1, '生成口播文案')
    const generated = await run.text({
      system: '你是短视频口播文案编导，只输出可以直接朗读的口播正文。',
      user: buildMixScriptPrompt(subject),
      ...(modelText === '' ? {} : { model: modelText }),
    })
    script = generated.trim()
    if (script === '') throw new Error('口播文案生成没有返回内容')
  }

  run.progress(1, 3, '合成配音')
  const narration = await run.speech({
    text: script,
    format: 'mp3',
    ...(modelAudio === '' ? {} : { model: modelAudio }),
    ...(voice === '' ? {} : { voice }),
  })
  const narrationInfo = await run.probe(narration.relative)
  let narrationMs = Math.round(narrationInfo.durationSec * 1000)
  if (narrationMs <= 0) {
    narrationMs = Math.round(estimateSeconds(script) * 1000)
    run.log(`配音时长无法探测，按字数估算 ${narrationMs} ms：字幕时间轴可能不准`)
  }

  run.progress(2, 3, '读取素材时长')
  const mixMaterials: MixMaterial[] = []
  for (const item of materials) {
    const kind = mediaKind(item)
    const info = await run.probe(item.relative)
    if (kind === 'video' && info.durationSec <= 0) {
      throw new Error(`无法读取视频素材时长（ffprobe 不可用或文件损坏）：${item.name}`)
    }
    run.log(`素材 ${item.name}：${info.width}x${info.height}，${kind === 'video' ? `${info.durationSec.toFixed(2)} 秒` : '图片'}`)
    mixMaterials.push({ kind, relative: item.relative, name: item.name, duration: kind === 'video' ? info.durationSec : 0 })
  }

  const targetSeconds = Math.min(MAX_TOTAL_SECONDS, narrationMs / 1000 + 0.3)
  const plan = planClips(mixMaterials, clipSeconds, targetSeconds)
  const totalSeconds = plan.reduce((sum, clip) => sum + Math.max(0.1, clip.duration), 0)

  const srt = await run.save(
    `video-mix-${Date.now().toString(36)}.srt`,
    Buffer.from(formatSrt(buildSubtitleCues(script, narrationMs)), 'utf8'),
  )

  const segments: ToolFile[] = []
  for (const [index, clip] of plan.entries()) {
    run.progress(2, 3 + plan.length, `渲染第 ${index + 1}/${plan.length} 个片段`)
    const segment = await run.asset(`video-mix-${Date.now().toString(36)}-clip-${String(index + 1).padStart(3, '0')}.mp4`)
    await renderSegment({
      run,
      material: at(mixMaterials, clip.materialIndex, '素材'),
      clip,
      width,
      height,
      fit,
      fade: transition === 'fade',
      outputPath: segment.path,
      position: `${index + 1}/${plan.length}`,
    })
    segments.push(segment)
  }

  const concat = await run.asset(`video-mix-${Date.now().toString(36)}-concat.mp4`)
  const list = await concatSegments(
    run,
    segments.map(segment => segment.path),
    `video-mix-${Date.now().toString(36)}-list.txt`,
    concat.path,
  )

  run.progress(3 + plan.length, 4 + plan.length, '混入配音与字幕')
  const output = await run.asset(`video-mix-${Date.now().toString(36)}.mp4`)
  const style = subtitleStyle(width, height, subtitleSize)
  const hasCues = srt.bytes !== undefined && srt.bytes > 0
  const wantBurn = subtitleEnabled && hasCues
  const muxInput = {
    run,
    videoPath: concat.path,
    narrationPath: narration.path,
    bgmPath: bgm === undefined ? '' : run.absolute(bgm.relative),
    srtPath: srt.path,
    totalSeconds,
    style,
    bgmVolume,
    outputPath: output.path,
  }
  let subtitleMode: SubtitleMode = wantBurn ? 'burned' : hasCues ? 'external' : 'off'
  if (wantBurn) {
    try {
      await mixFinal({ ...muxInput, burnSubtitles: true })
    } catch (error) {
      // The local ffmpeg build may lack libass or the subtitles filter.
      run.log(`字幕烧录不可用，改为外挂 SRT：${error instanceof Error ? error.message.slice(-300) : String(error)}`)
      await mixFinal({ ...muxInput, burnSubtitles: false })
      subtitleMode = 'external'
    }
  } else {
    await mixFinal({ ...muxInput, burnSubtitles: false })
  }

  run.progress(4 + plan.length, 4 + plan.length, '完成')
  await cleanup([...segments.map(segment => segment.path), concat.path, list.path])

  return {
    video_url: output.url,
    video_relative: output.relative,
    srt_url: srt.url,
    srt_relative: srt.relative,
    script,
    duration_sec: Number(totalSeconds.toFixed(3)),
    subtitle_mode: subtitleMode,
    clip_count: plan.length,
    material_count: mixMaterials.length,
    aspect_ratio: aspect,
    resolution,
  }
}

const fields: readonly ToolField[] = [
  {
    key: 'materials',
    type: 'upload',
    accept: 'video-or-image',
    multiple: true,
    maxFiles: 30,
    label: { zh: '素材', en: 'Materials' },
    hint: { zh: '按上传顺序循环切段铺满配音时长；图片按单镜时长生成片段。', en: 'Cut in upload order and cycled to fill the narration; images become clips of the shot length.' },
  },
  {
    key: 'subject',
    type: 'text',
    label: { zh: '主题', en: 'Subject' },
    placeholder: { zh: '如：春天的茶园今天开采', en: 'e.g. first spring tea picking' },
    hint: { zh: '没有口播文案时用它生成；两者至少填一个。', en: 'Used to write the narration when the script is empty; fill at least one.' },
  },
  {
    key: 'script',
    type: 'textarea',
    label: { zh: '口播文案', en: 'Narration script' },
    hint: { zh: '留空按主题生成；文案决定配音、字幕与成片时长。', en: 'Leave empty to generate from the subject; the script drives narration, subtitles and length.' },
  },
  {
    key: 'model_text',
    type: 'model',
    modelKind: 'text',
    label: { zh: '文案模型', en: 'Script model' },
    hint: modelFieldHint({ zh: '只在生成文案时使用', en: 'Only used when generating the script' }),
    section: { zh: '文案与配音', en: 'Script and narration' },
  },
  { key: 'model_audio', type: 'model', modelKind: 'audio', label: { zh: '语音模型', en: 'Speech model' }, hint: modelFieldHint() },
  { key: 'voice', type: 'text', label: { zh: '音色', en: 'Voice' }, placeholder: { zh: '音色 ID，如 alloy；留空用模型默认', en: 'Voice id, e.g. alloy; empty uses the model default' } },
  {
    key: 'aspect',
    type: 'select',
    defaultValue: DEFAULT_ASPECT,
    label: { zh: '画幅', en: 'Aspect ratio' },
    options: [
      { value: '9:16', label: { zh: '9:16 竖屏', en: '9:16 vertical' } },
      { value: '16:9', label: { zh: '16:9 横屏', en: '16:9 landscape' } },
      { value: '1:1', label: { zh: '1:1 方形', en: '1:1 square' } },
    ],
    section: { zh: '画面', en: 'Picture' },
  },
  {
    key: 'resolution',
    type: 'select',
    defaultValue: DEFAULT_RESOLUTION,
    label: { zh: '清晰度', en: 'Resolution' },
    options: [
      { value: '720p', label: { zh: '720p', en: '720p' } },
      { value: '1080p', label: { zh: '1080p', en: '1080p' } },
    ],
  },
  { key: 'clip_seconds', type: 'number', defaultValue: DEFAULT_CLIP_SECONDS, min: 1, max: 10, step: 0.5, label: { zh: '单镜时长（秒）', en: 'Shot length (seconds)' }, hint: { zh: '单个素材片段的最长时长，1–10 秒。', en: 'Longest clip taken from one material, 1–10 seconds.' } },
  {
    key: 'fit',
    type: 'select',
    defaultValue: DEFAULT_FIT,
    label: { zh: '适配方式', en: 'Fit' },
    options: [
      { value: 'cover', label: { zh: '裁剪铺满', en: 'Cover (crop)' } },
      { value: 'contain', label: { zh: '完整留黑边', en: 'Contain (letterbox)' } },
    ],
  },
  {
    key: 'transition',
    type: 'select',
    defaultValue: DEFAULT_TRANSITION,
    label: { zh: '片段转场', en: 'Clip transition' },
    options: [
      { value: 'fade', label: { zh: '淡入淡出', en: 'Fade' } },
      { value: 'none', label: { zh: '硬切', en: 'Hard cut' } },
    ],
  },
  {
    key: 'subtitles',
    type: 'switch',
    defaultValue: true,
    label: { zh: '烧录字幕', en: 'Burn subtitles' },
    hint: { zh: 'ffmpeg 缺少 subtitles 滤镜时改为输出外挂 SRT。', en: 'Falls back to a sidecar SRT when ffmpeg lacks the subtitles filter.' },
    section: { zh: '字幕与音乐', en: 'Subtitles and music' },
  },
  {
    key: 'subtitle_size',
    type: 'select',
    defaultValue: DEFAULT_SUBTITLE_SIZE,
    label: { zh: '字幕字号', en: 'Subtitle size' },
    when: { key: 'subtitles', equals: true },
    options: [
      { value: 'small', label: { zh: '小', en: 'Small' } },
      { value: 'medium', label: { zh: '中', en: 'Medium' } },
      { value: 'large', label: { zh: '大', en: 'Large' } },
    ],
  },
  {
    key: 'bgm',
    type: 'upload',
    accept: 'audio',
    label: { zh: '背景音乐', en: 'Background music' },
    hint: { zh: '可选；循环铺满成片并在结尾淡出。', en: 'Optional; looped across the video and faded out at the end.' },
  },
  { key: 'bgm_volume', type: 'number', defaultValue: DEFAULT_BGM_VOLUME, min: 0, max: 2, step: 0.05, label: { zh: 'BGM 音量', en: 'BGM volume' }, hint: { zh: '0–2；有配音时默认 0.2。', en: '0–2; 0.2 under narration by default.' } },
]

/** Native mix-video executor: plan clips, normalize, concat, then mix narration, BGM and subtitles. */
export const videoMixExecutor: ToolExecutor = { fields, run: runVideoMix }
