import { parseJsonReply } from '../../llm.js'
import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { quoteFilterPath } from '../../media/filter-escape.js'
import { count, flag, oneOf, text, uploads } from './shared.js'

/** Half-open time window in seconds. */
interface Span {
  readonly start: number
  readonly end: number
}

/** One subtitle cue on the post-cut timeline. */
interface Cue extends Span {
  readonly text: string
}

/** One planned B-roll insert on the post-cut timeline. */
interface BrollSlot extends Span {
  readonly prompt: string
}

interface Canvas {
  readonly width: number
  readonly height: number
}

const ASPECTS = ['9:16', '16:9', '1:1'] as const
const OUTPUT_MODES = ['mp4', 'mp4-srt'] as const
type Aspect = (typeof ASPECTS)[number]
type OutputMode = (typeof OUTPUT_MODES)[number]

const CANVAS: Readonly<Record<Aspect, Canvas>> = {
  '9:16': { width: 1080, height: 1920 },
  '16:9': { width: 1920, height: 1080 },
  '1:1': { width: 1080, height: 1080 },
}

const ASPECT_NAME: Readonly<Record<Aspect, string>> = {
  '9:16': '竖屏',
  '16:9': '横屏',
  '1:1': '方形',
}

/** Audio is decoded to one canonical mono wav, reused by ASR and silence analysis. */
const ASR_RATE = 16_000
/** RMS measuring window; matches the 20 ms grain ffmpeg's silencedetect works at. */
const ANALYSIS_WINDOW_SEC = 0.02
/** Hard cap on re-encoded parts so one long recording stays tractable. */
const MAX_SEGMENTS = 60
const MAX_BROLL = 4
const TOTAL_STEPS = 9

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

/**
 * Decode mono PCM into silent spans with the same semantics as
 * `ffmpeg -af silencedetect=noise=..dB:d=..`: windows whose RMS falls below the
 * noise floor are silence, and only runs at least `minSilenceSec` long survive.
 * ToolRun.ffmpeg returns void, so silencedetect's stderr is unreadable; measuring
 * the decoded samples reproduces the detector locally instead.
 */
function silentSpans(pcm: Buffer, noiseDb: number, minSilenceSec: number): Span[] {
  const perWindow = Math.max(1, Math.round(ASR_RATE * ANALYSIS_WINDOW_SEC))
  const totalSamples = Math.floor(pcm.byteLength / 2)
  const floor = 32768 * Math.pow(10, noiseDb / 20)
  const silent: boolean[] = []
  for (let offset = 0; offset + perWindow <= totalSamples; offset += perWindow) {
    let sum = 0
    for (let index = 0; index < perWindow; index += 1) {
      const sample = pcm.readInt16LE((offset + index) * 2)
      sum += sample * sample
    }
    silent.push(Math.sqrt(sum / perWindow) < floor)
  }
  const spans: Span[] = []
  let openAt = -1
  for (let index = 0; index <= silent.length; index += 1) {
    const isSilent = index < silent.length && silent[index] === true
    if (isSilent && openAt < 0) openAt = index
    if (!isSilent && openAt >= 0) {
      const start = openAt * ANALYSIS_WINDOW_SEC
      const end = index * ANALYSIS_WINDOW_SEC
      if (end - start >= minSilenceSec) spans.push({ start, end })
      openAt = -1
    }
  }
  return spans
}

/** Invert silent spans into speech spans, leaving `padSec` breathing room on both sides. */
function keepSpans(total: number, silences: readonly Span[], padSec = 0.12, minKeepSec = 0.3): Span[] {
  if (!(total > 0)) return [{ start: 0, end: 0 }]
  const ordered = silences
    .map(span => ({ start: Math.max(0, Math.min(span.start, total)), end: Math.max(0, Math.min(span.end, total)) }))
    .filter(span => span.end > span.start)
    .sort((left, right) => left.start - right.start)
  const raw: Span[] = []
  let cursor = 0
  for (const silence of ordered) {
    const head = Math.min(total, silence.start + padSec)
    if (head > cursor) raw.push({ start: cursor, end: head })
    cursor = Math.max(cursor, Math.max(0, silence.end - padSec))
  }
  if (total > cursor) raw.push({ start: cursor, end: total })
  const kept = raw.filter(span => span.end - span.start >= minKeepSec)
  if (kept.length === 0) return [{ start: 0, end: total }]
  const merged: Span[] = []
  for (const span of kept) {
    const previous = merged[merged.length - 1]
    if (previous !== undefined && span.start - previous.end < minKeepSec) {
      merged[merged.length - 1] = { start: previous.start, end: Math.max(previous.end, span.end) }
      continue
    }
    merged.push(span)
  }
  return merged
}

/** Merge the shortest gaps until the span count fits the encode budget. */
function capSpans(spans: readonly Span[], limit: number): Span[] {
  const out = spans.map(span => ({ start: span.start, end: span.end }))
  while (out.length > limit && out.length > 1) {
    let bestIndex = 0
    let bestGap = Number.POSITIVE_INFINITY
    for (let index = 0; index + 1 < out.length; index += 1) {
      const left = out[index]
      const right = out[index + 1]
      if (left === undefined || right === undefined) continue
      const gap = right.start - left.end
      if (gap < bestGap) {
        bestGap = gap
        bestIndex = index
      }
    }
    const left = out[bestIndex]
    const right = out[bestIndex + 1]
    if (left === undefined || right === undefined) break
    out.splice(bestIndex, 2, { start: left.start, end: right.end })
  }
  return out
}

/** Map a source-timeline instant onto the concatenated (`kept` only) timeline. */
function remapTime(sourceTime: number, kept: readonly Span[]): number {
  const target = Math.max(0, sourceTime)
  let offset = 0
  for (const span of kept) {
    if (target < span.start) return offset
    if (target <= span.end) return offset + (target - span.start)
    offset += span.end - span.start
  }
  return offset
}

/** Split narration into sentence-sized atoms (falls back to the whole line). */
function splitSentences(value: string): string[] {
  const cleaned = value.replace(/\s+/g, ' ').trim()
  if (!cleaned) return []
  const parts = cleaned.split(/(?<=[。！？；!?;])|(?<=\.\s)/u).map(part => part.trim()).filter(Boolean)
  return parts.length > 0 ? parts : [cleaned]
}

/** Largest-remainder split of `total` sentences across weighted buckets. */
function allocateCounts(weights: readonly number[], total: number): number[] {
  const buckets = weights.length
  if (buckets === 0) return []
  if (total <= 0) return new Array<number>(buckets).fill(0)
  const positive = weights.map(weight => Math.max(0, weight))
  const sum = positive.reduce((acc, weight) => acc + weight, 0)
  const base = sum > 0 ? positive : new Array<number>(buckets).fill(1)
  const denominator = sum > 0 ? sum : buckets
  const raw = base.map(weight => (weight / denominator) * total)
  const counts = raw.map(value => Math.floor(value))
  let remainder = total - counts.reduce((acc, value) => acc + value, 0)
  const order = raw
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index)
  for (const entry of order) {
    if (remainder <= 0) break
    counts[entry.index] = (counts[entry.index] ?? 0) + 1
    remainder -= 1
  }
  return counts
}

/** Give every speech span its share of the transcript, in reading order. */
function alignText(sentences: readonly string[], ranges: readonly Span[]): string[] {
  if (ranges.length === 0) return []
  if (sentences.length === 0) return ranges.map(() => '')
  const counts = allocateCounts(ranges.map(range => range.end - range.start), sentences.length)
  const out: string[] = []
  let cursor = 0
  for (const [index] of ranges.entries()) {
    const take = counts[index] ?? 0
    out.push(sentences.slice(cursor, cursor + take).join(''))
    cursor += take
  }
  return out
}

/** Read optional per-segment timestamps an ASR channel may return. */
function readAsrCues(raw: unknown): Cue[] {
  const record = recordOf(raw)
  if (record === null) return []
  const rows = Array.isArray(record.segments) ? record.segments : []
  const cues: Cue[] = []
  for (const row of rows) {
    const item = recordOf(row)
    if (item === null) continue
    const start = Number(item.start)
    const end = Number(item.end)
    const value = typeof item.text === 'string' ? item.text.trim() : ''
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue
    cues.push({ start: Math.max(0, start), end, text: value.replace(/\s+/g, ' ').trim() })
  }
  return cues
}

/**
 * Build subtitle cues on the post-cut timeline: prefer real ASR timestamps when the
 * channel supplied them, otherwise spread sentences proportionally by length.
 */
function buildCues(transcript: string, asr: readonly Cue[], kept: readonly Span[], finalDuration: number): Cue[] {
  const timed = asr.flatMap((cue) => {
    if (!cue.text) return []
    const start = remapTime(cue.start, kept)
    const end = remapTime(cue.end, kept)
    if (end - start < 0.2) return []
    return [{ start, end, text: cue.text }]
  })
  if (timed.length > 0) return timed
  const sentences = splitSentences(transcript)
  if (sentences.length === 0 || finalDuration <= 0) return []
  const weights = sentences.map(sentence => Math.max(1, sentence.length))
  const totalWeight = weights.reduce((acc, weight) => acc + weight, 0)
  const cues: Cue[] = []
  let cursor = 0
  for (const [index, sentence] of sentences.entries()) {
    const share = (weights[index] ?? 1) / totalWeight
    const start = cursor
    const end = index === sentences.length - 1 ? finalDuration : Math.min(finalDuration, cursor + share * finalDuration)
    cursor = end
    if (end - start >= 0.2) cues.push({ start, end, text: sentence })
  }
  return cues
}

function srtTimestamp(seconds: number): string {
  const total = Math.max(0, seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const whole = Math.floor(total % 60)
  const millis = Math.round((total - Math.floor(total)) * 1000)
  const safeMillis = millis >= 1000 ? 0 : millis
  const safeSeconds = millis >= 1000 ? whole + 1 : whole
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(safeSeconds).padStart(2, '0')},${String(safeMillis).padStart(3, '0')}`
}

/** Render cues as an SRT body; empty cues are skipped. */
function buildSrt(cues: readonly Cue[]): string {
  const blocks: string[] = []
  let index = 1
  for (const cue of cues) {
    const body = cue.text.trim()
    if (!body || cue.end <= cue.start) continue
    blocks.push(`${index}\n${srtTimestamp(cue.start)} --> ${srtTimestamp(cue.end)}\n${body}\n`)
    index += 1
  }
  return blocks.join('\n')
}

/** Ask the text model which speech spans are pure filler and should be dropped whole. */
async function requestDrops(
  run: ToolRun,
  segments: readonly string[],
  model: string,
  extra: string,
): Promise<number[]> {
  const lines = segments
    .map((value, index) => (value.trim() ? `${index}: ${value.trim()}` : ''))
    .filter(Boolean)
    .join('\n')
  if (!lines) return []
  const raw = await run.text({
    system: '你是短视频口播剪辑助手，只输出 JSON，不要解释。',
    user: [
      '下面是一段口播按语音段对齐的分段转写（编号从 0 起）：',
      lines,
      '请挑出口误、语气词废话、无意义重复、明显卡顿需要整段删除的编号。',
      '宁缺毋滥：不确定就不删，最多删掉三分之一。',
      ...(extra ? [`用户补充要求：${extra}`] : []),
      '只输出 JSON：{"drop":[编号,...]}',
    ].join('\n'),
    ...(model ? { model } : {}),
    maxTokens: 2000,
  })
  const record = recordOf(parseJsonReply(raw))
  if (record === null) return []
  const rows = Array.isArray(record.drop) ? record.drop : Array.isArray(record.drops) ? record.drops : []
  const drops = new Set<number>()
  for (const row of rows) {
    const index = Math.round(Number(row))
    if (!Number.isInteger(index)) continue
    if (index >= 0 && index < segments.length) drops.add(index)
  }
  return [...drops].sort((left, right) => left - right).slice(0, Math.max(0, segments.length - 1))
}

/** Clamp model-proposed B-roll slots to the real timeline and a sane length. */
function readSlots(parsed: unknown, finalDuration: number, maxSlots: number): BrollSlot[] {
  const record = recordOf(parsed)
  if (record === null) return []
  const rows = Array.isArray(record.broll_slots) ? record.broll_slots : Array.isArray(record.slots) ? record.slots : []
  const slots: BrollSlot[] = []
  for (const row of rows) {
    const item = recordOf(row)
    if (item === null) continue
    const start = Number(item.t_start ?? item.start)
    const end = Number(item.t_end ?? item.end)
    const prompt = typeof item.prompt === 'string' ? item.prompt.trim() : ''
    if (!Number.isFinite(start) || !Number.isFinite(end) || !prompt) continue
    const from = Math.max(0, Math.min(start, finalDuration))
    const to = Math.max(0, Math.min(end, finalDuration))
    if (to - from < 0.8) continue
    slots.push({ start: from, end: Math.min(to, from + 6), prompt })
  }
  slots.sort((left, right) => left.start - right.start)
  return slots.slice(0, maxSlots)
}

/** Deterministic 2-4 evenly spaced slots when the model plan is unusable. */
function fallbackSlots(cues: readonly Cue[], maxSlots: number): BrollSlot[] {
  const usable = cues.filter(cue => cue.text.trim().length > 0)
  if (usable.length === 0) return []
  const wanted = Math.min(maxSlots, Math.max(2, Math.min(3, usable.length)))
  const slots: BrollSlot[] = []
  for (let index = 0; index < wanted; index += 1) {
    const cue = usable[Math.min(usable.length - 1, Math.floor(((index + 0.5) * usable.length) / wanted))]
    if (cue === undefined) continue
    const length = Math.max(0.8, Math.min(4, cue.end - cue.start))
    slots.push({ start: cue.start, end: cue.start + length, prompt: `口播画面补充：${cue.text}` })
  }
  return slots
}

/** Plan B-roll from the transcript; throws only when the model call itself fails. */
async function requestBrollSlots(
  run: ToolRun,
  cues: readonly Cue[],
  finalDuration: number,
  aspect: Aspect,
  maxSlots: number,
  model: string,
  extra: string,
): Promise<BrollSlot[]> {
  const lines = cues.map(cue => `[${cue.start.toFixed(1)}-${cue.end.toFixed(1)}s] ${cue.text}`).join('\n')
  if (!lines) return []
  const raw = await run.text({
    system: '你是短视频分镜与 B-roll 策划助手，只输出 JSON。',
    user: [
      `成片画幅 ${ASPECT_NAME[aspect]}（${aspect}），总时长约 ${finalDuration.toFixed(1)} 秒。`,
      '剪后口播分段（最终时间轴）：',
      lines,
      `请挑出 2 到 ${maxSlots} 个适合插入画面补充（B-roll）的时段：口播讲到具体事物、场景、数据或动作时。`,
      '每个时段给一句生图提示词，写清主体、环境、光线、风格，不要出现文字。',
      ...(extra ? [`用户补充要求：${extra}`] : []),
      '只输出 JSON：{"broll_slots":[{"t_start":秒,"t_end":秒,"prompt":"画面描述"}]}，时间必须落在最终时间轴上且递增。',
    ].join('\n'),
    ...(model ? { model } : {}),
  })
  const planned = readSlots(parseJsonReply(raw), finalDuration, maxSlots)
  if (planned.length >= 2) return planned
  // Keep what the model did propose and top it up to the 2-slot minimum.
  const candidates = fallbackSlots(cues, maxSlots)
  const disjoint = candidates.filter(
    slot => !planned.some(taken => slot.start < taken.end && taken.start < slot.end),
  )
  const merged = [...planned, ...disjoint]
  if (merged.length >= 2) return merged.sort((left, right) => left.start - right.start).slice(0, maxSlots)
  for (const slot of candidates) {
    merged.push(slot)
    if (merged.length >= 2) break
  }
  return merged.sort((left, right) => left.start - right.start).slice(0, maxSlots)
}

/** Re-encode every kept span to the target canvas, then concat them back to back. */
async function cutAndConcat(
  run: ToolRun,
  sourceRelative: string,
  kept: readonly Span[],
  canvas: Canvas,
  stamp: string,
): Promise<string> {
  const source = run.absolute(sourceRelative)
  const normalise = [
    `scale=${canvas.width}:${canvas.height}:force_original_aspect_ratio=decrease`,
    `pad=${canvas.width}:${canvas.height}:(ow-iw)/2:(oh-ih)/2:color=black`,
    'setsar=1',
    'format=yuv420p',
  ].join(',')
  const parts: string[] = []
  for (const [index, span] of kept.entries()) {
    const target = await run.asset(`narration-part-${stamp}-${index}.mp4`)
    const length = Math.max(0.05, span.end - span.start)
    await run.ffmpeg([
      '-y',
      '-ss', span.start.toFixed(3),
      '-t', length.toFixed(3),
      '-i', source,
      '-vf', normalise,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '160k',
      '-avoid_negative_ts', 'make_zero',
      target.path,
    ], `裁剪第 ${index + 1}/${kept.length} 段`)
    parts.push(target.path)
  }
  const single = parts[0]
  if (parts.length === 1 && single !== undefined) return single
  const listBody = parts.map(part => `file '${part.split('\\').join('/').replace(/'/g, "'\\''")}'`).join('\n')
  const list = await run.save(`narration-concat-${stamp}.txt`, Buffer.from(`${listBody}\n`, 'utf8'))
  const target = await run.asset(`narration-base-${stamp}.mp4`)
  await run.ffmpeg([
    '-y',
    '-f', 'concat',
    '-safe', '0',
    '-i', list.path,
    '-c', 'copy',
    target.path,
  ], '拼接正片')
  return target.path
}

/** Overlay one B-roll still over its slot with a soft alpha fade in/out. */
async function overlayBroll(
  run: ToolRun,
  basePath: string,
  imagePath: string,
  canvas: Canvas,
  slot: BrollSlot,
  stamp: string,
  index: number,
): Promise<string> {
  const duration = Math.max(0.8, slot.end - slot.start)
  const fade = Math.min(0.5, Math.max(0.2, duration / 4))
  const fadeOutAt = Math.max(0, duration - fade)
  const picture = [
    `[1:v]scale=${canvas.width}:${canvas.height}:force_original_aspect_ratio=decrease`,
    `pad=${canvas.width}:${canvas.height}:(ow-iw)/2:(oh-ih)/2:color=black`,
    'setsar=1',
    'format=rgba',
    `fade=t=in:st=0:d=${fade.toFixed(2)}:alpha=1`,
    `fade=t=out:st=${fadeOutAt.toFixed(2)}:d=${fade.toFixed(2)}:alpha=1`,
    `setpts=PTS+${slot.start.toFixed(3)}/TB`,
  ].join(',')
  const end = slot.start + duration
  const graph = `${picture}[br];[0:v][br]overlay=eof_action=pass:enable='between(t,${slot.start.toFixed(3)},${end.toFixed(3)})'[v]`
  const target = await run.asset(`narration-broll-${stamp}-${index}.mp4`)
  await run.ffmpeg([
    '-y',
    '-i', basePath,
    '-loop', '1', '-framerate', '30', '-t', duration.toFixed(3),
    '-i', imagePath,
    '-filter_complex', graph,
    '-map', '[v]',
    '-map', '0:a?',
    '-c:a', 'copy',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    target.path,
  ], `叠加 B-roll ${index + 1}`)
  return target.path
}

/** Burn the SRT into the picture; the caller degrades to the side-car file on failure. */
async function burnSubtitles(run: ToolRun, basePath: string, srtPath: string, stamp: string): Promise<string> {
  const style = [
    'FontName=Microsoft YaHei',
    'FontSize=17',
    'PrimaryColour=&H00FFFFFF',
    'OutlineColour=&H90000000',
    'BorderStyle=1',
    'Outline=1',
    'Shadow=0',
    'MarginV=36',
    'Alignment=2',
  ].join(',')
  const target = await run.asset(`narration-sub-${stamp}.mp4`)
  await run.ffmpeg([
    '-y',
    '-i', basePath,
    '-vf', `subtitles=filename=${quoteFilterPath(srtPath)}:force_style='${style}'`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-c:a', 'copy',
    target.path,
  ], '烧录字幕')
  return target.path
}

/**
 * Lay a quiet ambient bed under the voice. There is no music-model channel on
 * ToolRun, so the bed is synthesised locally (pink noise through a low-pass with
 * slow tremolo) and mixed at the requested gain.
 */
async function mixAmbientBed(
  run: ToolRun,
  basePath: string,
  duration: number,
  gain: number,
  hasAudio: boolean,
  stamp: string,
): Promise<string> {
  const bed = await run.asset(`narration-bed-${stamp}.m4a`)
  await run.ffmpeg([
    '-y',
    '-f', 'lavfi',
    '-i', `anoisesrc=color=pink:amplitude=0.4:sample_rate=44100:duration=${duration.toFixed(3)}`,
    '-af', 'lowpass=f=650,tremolo=f=0.15:d=0.35',
    '-c:a', 'aac', '-b:a', '128k',
    bed.path,
  ], '合成背景垫音')
  const target = await run.asset(`narration-bgm-${stamp}.mp4`)
  if (hasAudio) {
    await run.ffmpeg([
      '-y',
      '-i', basePath,
      '-i', bed.path,
      '-filter_complex',
      `[1:a]volume=${gain.toFixed(3)}[bg];[0:a][bg]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]`,
      '-map', '0:v',
      '-map', '[a]',
      '-c:v', 'copy',
      '-c:a', 'aac', '-b:a', '192k',
      '-shortest',
      target.path,
    ], '混入背景垫音')
  } else {
    await run.ffmpeg([
      '-y',
      '-i', basePath,
      '-i', bed.path,
      '-map', '0:v',
      '-map', '1:a',
      '-c:v', 'copy',
      '-c:a', 'aac', '-b:a', '128k',
      '-shortest',
      target.path,
    ], '铺设背景垫音')
  }
  return target.path
}

async function runNarrationSmartEdit(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const source = uploads(input.video)[0]
  if (source === undefined) throw new Error('请先上传一条口播视频')
  const aspect: Aspect = oneOf(input.aspect, ASPECTS, '9:16')
  const outputMode: OutputMode = oneOf(input.output, OUTPUT_MODES, 'mp4')
  const captionsOn = flag(input.captions, true)
  const cutSilence = flag(input.cut_silence, true)
  const cutFillers = flag(input.cut_fillers, true)
  const brollOn = flag(input.broll, true)
  const bgmOn = flag(input.bgm, false)
  const noiseDb = clampNumber(input.noise_db, -35, -60, -10)
  const minSilenceSec = clampNumber(input.min_silence, 0.4, 0.1, 5)
  const brollMax = Math.min(MAX_BROLL, count(input.broll_max, 3, 2, MAX_BROLL))
  const bgmGain = clampNumber(input.bgm_gain, 0.15, 0, 1)
  const asrModel = text(input.asr_model)
  const textModel = text(input.text_model)
  const imageModel = text(input.image_model)
  const extra = text(input.prompt)
  const stamp = Date.now().toString(36)
  const canvas = CANVAS[aspect]
  const notes: string[] = []
  const step = (index: number, label: string): void =>{  run.progress(index, TOTAL_STEPS, label) }

  // 1) Probe the source: duration drives every later step, size validates the canvas.
  step(1, '探测口播视频')
  const info = await run.probeStrict(source.relative)
  const total = info.durationSec
  if (info.width > 0 && info.height > 0 && Math.abs(info.width / info.height - canvas.width / canvas.height) > 0.02) {
    notes.push(`源片画幅 ${info.width}x${info.height} 与目标 ${aspect} 不一致，已等比缩放并补黑边`)
  }
  run.log(`源视频 ${source.name}：${total.toFixed(2)} 秒 ${info.width}x${info.height}`)

  // 2) Decode one canonical mono wav, then measure silence on it.
  step(2, '抽取音轨并检测静音')
  const audioTarget = await run.asset(`narration-audio-${stamp}.wav`)
  let hasAudio = true
  try {
    await run.ffmpeg([
      '-y',
      '-i', run.absolute(source.relative),
      '-vn',
      '-ac', '1',
      '-ar', String(ASR_RATE),
      '-c:a', 'pcm_s16le',
      audioTarget.path,
    ], '抽取口播音轨')
  } catch (error) {
    hasAudio = false
    notes.push(`源视频没有可用音轨（${messageOf(error)}）：静音剪与口播识别降级`)
  }
  let silences: Span[] = []
  if (hasAudio) {
    const pcm = await run.read(audioTarget.relative)
    silences = silentSpans(pcm, noiseDb, minSilenceSec)
  }
  let kept: Span[] = cutSilence && silences.length > 0 ? keepSpans(total, silences) : [{ start: 0, end: total }]
  if (cutSilence && silences.length === 0) notes.push('未检出静音停顿，整段保留')
  if (!cutSilence) notes.push('静音剪已关闭，整段保留')
  kept = capSpans(kept, MAX_SEGMENTS)
  run.log(`静音检测：${silences.length} 处静音，保留 ${kept.length} 段`)

  // 3) Transcript: required by captions, filler cutting and B-roll planning.
  const needsTranscript = captionsOn || cutFillers || brollOn
  let transcript = ''
  let asrCues: Cue[] = []
  if (needsTranscript) {
    step(3, '识别口播文本')
    if (!hasAudio) {
      notes.push('没有音轨，跳过口播识别；字幕/B-roll/口误剪按无文本降级')
    } else {
      try {
        const bytes = await run.read(audioTarget.relative)
        const result = await run.transcribe({
          name: audioTarget.relative.split('/').pop() || 'narration.wav',
          bytes,
          format: 'json',
          ...(asrModel ? { model: asrModel } : {}),
        })
        transcript = result.text.trim()
        asrCues = readAsrCues(result.raw)
        if (!transcript) notes.push('语音识别没有返回文本：字幕/B-roll/口误剪按无文本降级')
      } catch (error) {
        notes.push(`语音识别失败（${messageOf(error)}）：字幕/B-roll/口误剪按无文本降级`)
      }
    }
    run.log(`口播文本 ${transcript.length} 字，分段时间戳 ${asrCues.length} 条`)
  }

  // 4) Filler cutting: the model drops whole speech spans by index.
  if (cutFillers && kept.length > 1 && transcript) {
    step(4, '识别口误与废话')
    const spans = alignText(splitSentences(transcript), kept)
    try {
      const drops = await requestDrops(run, spans, textModel, extra)
      if (drops.length > 0) {
        const dropped = new Set(drops)
        const survivors = kept.filter((_, index) => !dropped.has(index))
        const remaining = survivors.reduce((acc, span) => acc + (span.end - span.start), 0)
        if (survivors.length > 0 && remaining >= 1) {
          kept = survivors
          notes.push(`口误剪：整段剔除 ${drops.length} 段`)
        } else {
          notes.push('口误剪：剔除后剩余时长过短，本次不剪')
        }
      } else {
        notes.push('口误剪：未检出需要整段删除的内容')
      }
    } catch (error) {
      notes.push(`口误剪降级：模型未给出可解析结果（${messageOf(error)}）`)
    }
  } else if (cutFillers) {
    notes.push(transcript ? '口误剪跳过：只有一段语音，没有可剔除的整段' : '口误剪跳过：没有可用的分段文本')
  }

  const finalDuration = kept.reduce((acc, span) => acc + (span.end - span.start), 0)
  if (finalDuration < 0.2) throw new Error('剪后没有可用的正片时长，请关闭静音剪后重试')

  // 5) Cut + concat: every kept span is normalised to the target canvas first.
  step(5, '裁剪拼接正片')
  let latest = await cutAndConcat(run, source.relative, kept, canvas, stamp)
  run.log(`正片底 ${finalDuration.toFixed(2)} 秒`)

  const cues = buildCues(transcript, asrCues, kept, finalDuration)
  const srtBody = captionsOn || outputMode === 'mp4-srt' ? buildSrt(cues) : ''
  const srtFile = srtBody ? await run.save(`narration-${stamp}.srt`, Buffer.from(srtBody, 'utf8')) : null

  // 6) B-roll: plan slots, generate stills, overlay each one with a fade.
  let brollCount = 0
  if (brollOn) {
    step(6, '规划并生成 B-roll 画面')
    if (cues.length === 0) {
      notes.push('B-roll 降级：没有可用的口播文本，未生成画面')
    } else {
      try {
        const slots = await requestBrollSlots(run, cues, finalDuration, aspect, brollMax, textModel, extra)
        for (const [index, slot] of slots.entries()) {
          try {
            const pictures = await run.image({
              prompt: `${slot.prompt}。${ASPECT_NAME[aspect]}构图，无文字水印，不要字幕条。`,
              ...(imageModel ? { model: imageModel } : {}),
            })
            const picture = pictures[0]
            if (picture === undefined) {
              notes.push(`B-roll ${index + 1} 降级：生图没有返回图片`)
              continue
            }
            latest = await overlayBroll(run, latest, picture.path, canvas, slot, stamp, index)
            brollCount += 1
          } catch (error) {
            notes.push(`B-roll ${index + 1} 降级：生图或叠加失败（${messageOf(error)}）`)
          }
        }
        if (brollCount === 0) notes.push('B-roll 降级：本片未插入任何画面')
      } catch (error) {
        notes.push(`B-roll 降级：分镜模型未给出可解析计划（${messageOf(error)}）`)
      }
    }
  }

  // 7) Captions: burn them in, and keep the SRT whenever burning is not enough.
  let burnFailed = false
  if (captionsOn) {
    step(7, '烧录字幕')
    if (srtFile === null) {
      notes.push('字幕降级：没有可用文本，未生成字幕')
    } else {
      try {
        latest = await burnSubtitles(run, latest, srtFile.path, stamp)
      } catch (error) {
        burnFailed = true
        notes.push(`字幕未烧录（${messageOf(error)}），改为随结果提供 srt_url`)
      }
    }
  }

  // 8) Ambient bed under the voice.
  if (bgmOn) {
    step(8, '混入背景垫音')
    try {
      latest = await mixAmbientBed(run, latest, finalDuration, bgmGain, hasAudio, stamp)
      notes.push('BGM：音乐模型通道未接入，已用本地合成垫音并按增益混入')
    } catch (error) {
      notes.push(`BGM 降级：本地垫音混入失败（${messageOf(error)}）`)
    }
  }

  // 9) Publish one final mp4 under a stable name.
  step(9, '整理成片')
  const finalTarget = await run.asset(`narration-edit-${stamp}.mp4`)
  if (latest !== finalTarget.path) {
    await run.ffmpeg(['-y', '-i', latest, '-c', 'copy', '-movflags', '+faststart', finalTarget.path], '整理成片')
  }

  const result: Record<string, unknown> = {
    video_url: finalTarget.url,
    video_relative: finalTarget.relative,
    text: transcript,
    cuts: kept.map(span => ({ start: Number(span.start.toFixed(3)), end: Number(span.end.toFixed(3)) })),
    broll_count: brollCount,
    final_duration: Number(finalDuration.toFixed(3)),
    source_duration: Number(total.toFixed(3)),
    aspect,
    captions_burned: captionsOn && !burnFailed && srtFile !== null,
    report: notes,
  }
  if (srtFile !== null && (outputMode === 'mp4-srt' || burnFailed)) {
    result.srt_url = srtFile.url
    result.srt_relative = srtFile.relative
  }
  run.log(`口播智能剪辑完成：${kept.length} 段，B-roll ${brollCount} 张`)
  return result
}

/**
 * Native narration smart edit: probe, silence/停顿剪, gateway ASR, model-driven
 * 口误剪, local cut & concat, B-roll overlay, subtitle burn and an ambient bed —
 * all on the machine's ffmpeg, with every model call going through `run.*`.
 */
export const narrationSmartEditExecutor: ToolExecutor = {
  fields: [
    {
      key: 'video',
      type: 'upload',
      accept: 'video',
      multiple: false,
      label: { zh: '口播视频', en: 'Narration video' },
      hint: { zh: '一条人物口播原片：剪静音/口误、补画面、盖字幕。', en: 'One talking-head clip: cut pauses and fillers, add B-roll, burn captions.' },
      section: { zh: '素材', en: 'Source' },
    },
    {
      key: 'output',
      type: 'select',
      defaultValue: 'mp4',
      label: { zh: '输出档', en: 'Output' },
      options: [
        { value: 'mp4', label: { zh: '直接出 MP4', en: 'MP4 only' } },
        { value: 'mp4-srt', label: { zh: 'MP4 + 独立字幕文件', en: 'MP4 + side-car SRT' } },
      ],
      hint: { zh: '成片始终输出 MP4；需要二次剪辑时额外保留 SRT。', en: 'The MP4 is always produced; keep the SRT when you need to re-edit.' },
      section: { zh: '素材', en: 'Source' },
    },
    {
      key: 'aspect',
      type: 'select',
      defaultValue: '9:16',
      label: { zh: '画幅', en: 'Aspect ratio' },
      options: ASPECTS.map(value => ({ value, label: { zh: value, en: value } })),
      hint: { zh: '成片按该画幅等比缩放并补黑边。', en: 'The final cut is scaled into this frame with letterboxing.' },
      section: { zh: '素材', en: 'Source' },
    },
    {
      key: 'cut_silence',
      type: 'switch',
      defaultValue: true,
      label: { zh: '静音剪', en: 'Cut pauses' },
      hint: { zh: '检测静音与停顿并按语音段裁剪拼接。', en: 'Detect silence and keep only speech spans.' },
      section: { zh: '剪辑开关', en: 'Cutting' },
    },
    {
      key: 'cut_fillers',
      type: 'switch',
      defaultValue: true,
      label: { zh: '口误剪', en: 'Cut fillers' },
      hint: { zh: '文本模型整段剔除口误、废话与重复。', en: 'The text model drops filler, repeats and flubs whole.' },
      section: { zh: '剪辑开关', en: 'Cutting' },
    },
    {
      key: 'captions',
      type: 'switch',
      defaultValue: true,
      label: { zh: '字幕', en: 'Captions' },
      hint: { zh: '按口播文本生成 SRT 并烧录进成片。', en: 'Builds an SRT from the transcript and burns it in.' },
      section: { zh: '剪辑开关', en: 'Cutting' },
    },
    {
      key: 'broll',
      type: 'switch',
      defaultValue: true,
      label: { zh: 'B-roll 画面', en: 'B-roll' },
      hint: { zh: '按口播内容生成 2-4 张画面并淡入叠加。', en: 'Generates 2-4 stills from the transcript and cross-fades them in.' },
      section: { zh: '剪辑开关', en: 'Cutting' },
    },
    {
      key: 'bgm',
      type: 'switch',
      defaultValue: false,
      label: { zh: '背景音', en: 'Background bed' },
      hint: { zh: '本地合成低音量垫音并垫在口播下。', en: 'Synthesises a low-level ambience and lays it under the voice.' },
      section: { zh: '剪辑开关', en: 'Cutting' },
    },
    {
      key: 'noise_db',
      type: 'number',
      defaultValue: -35,
      min: -60,
      max: -10,
      step: 1,
      label: { zh: '静音阈值（dB）', en: 'Silence floor (dB)' },
      hint: { zh: '越低越难判为静音；录音底噪大时上调。', en: 'Lower is stricter; raise it for noisy recordings.' },
      section: { zh: '剪辑开关', en: 'Cutting' },
    },
    {
      key: 'min_silence',
      type: 'number',
      defaultValue: 0.4,
      min: 0.1,
      max: 5,
      step: 0.1,
      label: { zh: '最短静音（秒）', en: 'Min silence (s)' },
      hint: { zh: '短于该值的停顿不剪。', en: 'Pauses shorter than this are kept.' },
      section: { zh: '剪辑开关', en: 'Cutting' },
    },
    {
      key: 'broll_max',
      type: 'number',
      defaultValue: 3,
      min: 2,
      max: 4,
      step: 1,
      label: { zh: 'B-roll 张数', en: 'B-roll count' },
      hint: { zh: '最多生成 2-4 张插入画面。', en: 'Generate between 2 and 4 insert stills.' },
      section: { zh: '剪辑开关', en: 'Cutting' },
    },
    {
      key: 'bgm_gain',
      type: 'number',
      defaultValue: 0.15,
      min: 0,
      max: 1,
      step: 0.05,
      label: { zh: '背景音音量', en: 'Bed gain' },
      hint: { zh: '0-1，口播清晰度优先时保持低值。', en: '0-1; keep it low so the voice stays clear.' },
      when: { key: 'bgm', equals: true },
      section: { zh: '剪辑开关', en: 'Cutting' },
    },
    {
      key: 'asr_model',
      type: 'model',
      modelKind: 'asr',
      required: false,
      label: { zh: '音频 / 识别模型', en: 'Audio / ASR model' },
      hint: modelFieldHint({ zh: '用于口播转写', en: 'Transcribes the narration' }),
      section: { zh: '模型与要求', en: 'Models' },
    },
    {
      key: 'text_model',
      type: 'model',
      modelKind: 'text',
      label: { zh: '文本模型', en: 'Text model' },
      hint: { zh: '用于口误判定与 B-roll 策划；留空跟随默认模型。', en: 'Judges fillers and plans B-roll; empty follows the default model.' },
      section: { zh: '模型与要求', en: 'Models' },
    },
    {
      key: 'image_model',
      type: 'model',
      modelKind: 'image',
      required: false,
      label: { zh: '图像模型', en: 'Image model' },
      hint: modelFieldHint({ zh: '用于生成 B-roll 画面', en: 'Generates B-roll stills' }),
      section: { zh: '模型与要求', en: 'Models' },
    },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '补充要求', en: 'Extra instructions' },
      placeholder: { zh: '可选：如「保留完整结论句」「B-roll 只要真人实拍感」', en: 'Optional: keep the closing line, realistic B-roll only' },
      hint: { zh: '会同时进入口误判定与 B-roll 分镜提示词。', en: 'Fed into both the filler prompt and the B-roll storyboard prompt.' },
      section: { zh: '模型与要求', en: 'Models' },
    },
  ],
  run: runNarrationSmartEdit,
}
