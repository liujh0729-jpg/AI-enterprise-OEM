/**
 * 长视频高光切片：cue 分块、评分回复解析、确定性兜底、SRT 裁切，以及执行器。
 *
 * 设计参考 AutoClip（MIT）的 pipeline（大纲 → 时间点 → 评分 → 切片）与
 * local_fallback_slicer（LLM 全失败时按停顿与钩子词兜底）。
 */
import { writeFile } from 'node:fs/promises'
import { parseJsonReply } from '../../llm.js'
import { parseSrt, type SubtitleItem } from '../../pipeline/subtitle-align.js'
import { durationProfile, mergeOverlaps, selectByScore, snapToCues } from '../../pipeline/quality-guard.js'
import { quoteFilterPath } from '../../media/filter-escape.js'
import type { ToolExecutor } from '../fields.js'
import { modelFieldHint } from '../fields.js'
import type { ToolRun } from '../run.js'
import { count, oneOf, text, uploads } from './shared.js'

/** 一个带时间的 cue。 */
export interface Cue {
  readonly start: number
  readonly end: number
  readonly text: string
}

/** 候选切片。 */
export interface Candidate {
  readonly start: number
  readonly end: number
  readonly score: number
  readonly reason?: string
}

/**
 * 把 cue 按时间分块，每块跨度不超过 maxSec。
 * @param cues - 已排序的 cue。
 * @param maxSec - 每块最大跨度（秒）。
 * @returns 分好的块；空输入返回空数组。
 */
export function chunkCues(cues: readonly Cue[], maxSec: number): Cue[][] {
  const limit = Number.isFinite(maxSec) && maxSec > 0 ? maxSec : 180
  const chunks: Cue[][] = []
  let current: Cue[] = []
  let chunkStart = cues[0]?.start ?? 0
  for (const cue of cues) {
    if (current.length > 0 && cue.start - chunkStart > limit) {
      chunks.push(current)
      current = []
      chunkStart = cue.start
    }
    current.push(cue)
  }
  if (current.length > 0) chunks.push(current)
  return chunks
}

/** 钩子词/标记：越靠前的越强。 */
const HOOK_PATTERNS: readonly RegExp[] = [
  /[？?]/u, /[！!]/u, /\d/u,
  /但是|其实|关键|核心|为什么|然而|真相|秘密|一定|千万|建议|总结/u,
  /\b(?:actually|however|secret|key|why|never|always|important|truth|lesson)\b/iu,
]

/** 句末标点。 */
const SENTENCE_END = /[。！？!?…]$/u

/**
 * 确定性兜底：按停顿或句末标点切段，并按钩子词与语速密度打分。
 * @param cues - cue 列表。
 * @param options - 停顿阈值（秒）与钩子加分。
 * @returns 按分数降序的候选。
 */
export function fallbackCandidates(cues: readonly Cue[], options: { gapSec?: number; hookBonus?: number } = {}): Candidate[] {
  const gap = options.gapSec ?? 1.2
  const hookBonus = options.hookBonus ?? 0.15
  const groups: Cue[][] = []
  let current: Cue[] = []
  cues.forEach((cue, index) => {
    current.push(cue)
    const next = cues[index + 1]
    const breaks = next === undefined || next.start - cue.end >= gap || SENTENCE_END.test(cue.text.trim())
    if (breaks) {
      groups.push(current)
      current = []
    }
  })
  return groups.flatMap((group) => {
    const first = group[0]
    const last = group[group.length - 1]
    if (first === undefined || last === undefined) return []
    const duration = last.end - first.start
    // 太短（< 3 秒）或太长（> 4 分钟）的段不适合做切片。
    if (duration < 3 || duration > 240) return []
    const text = group.map(cue => cue.text).join(' ')
    const hooks = HOOK_PATTERNS.filter(pattern => pattern.test(text)).length
    const density = group.length / Math.max(1, duration)
    const score = Math.min(1, Math.round((0.5 + hooks * hookBonus + Math.min(0.3, density * 0.1)) * 100) / 100)
    return [{ start: first.start, end: last.end, score, reason: hooks > 0 ? `含 ${hooks} 类钩子，语速 ${density.toFixed(2)} 句/秒` : '按停顿切分' }]
  }).sort((a, b) => b.score - a.score)
}

/**
 * 解析模型返回的评分 JSON，容忍围栏与多余文字，缺字段的条目丢弃。
 * @param raw - 模型原文。
 * @returns 有效候选；坏回复返回空数组。
 */
export function parseScoreReply(raw: string): Candidate[] {
  let parsed: unknown
  try {
    parsed = parseJsonReply(raw)
  } catch {
    return []
  }
  const rows = Array.isArray(parsed)
    ? parsed
    : parsed !== null && typeof parsed === 'object' && Array.isArray((parsed as { clips?: unknown }).clips)
      ? (parsed as { clips: unknown[] }).clips
      : []
  return rows.flatMap((row) => {
    if (row === null || typeof row !== 'object') return []
    const item = row as Record<string, unknown>
    const start = Number(item.start ?? item.startSec)
    const end = Number(item.end ?? item.endSec)
    const score = Number(item.score)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return []
    const reason = typeof item.reason === 'string' ? item.reason.trim() : ''
    return [{ start, end, score: Number.isFinite(score) ? Math.min(1, Math.max(0, score)) : 0, ...(reason ? { reason } : {}) }]
  })
}

/**
 * 把整段 SRT 裁成 [start, end] 内的字幕并重定基准到 0。
 * 跨界的 cue 被截断；完全在外的丢弃。
 * @param srt - SRT 文本。
 * @param start - 起点（秒）。
 * @param end - 终点（秒）。
 * @returns 新的 SRT 文本。
 */
export function clipSrtFor(srt: string, start: number, end: number): string {
  const items: SubtitleItem[] = parseSrt(srt)
  const toSec = (stamp: string): number => {
    const [h = '0', m = '0', s = '0'] = stamp.replace(',', '.').split(':')
    return Number(h) * 3600 + Number(m) * 60 + Number(s)
  }
  const kept = items.flatMap((item: SubtitleItem) => {
    const [from = '', to = ''] = item[1].split('-->').map(part => part.trim())
    const cueStart = toSec(from)
    const cueEnd = toSec(to)
    const clipStart = Math.max(cueStart, start)
    const clipEnd = Math.min(cueEnd, end)
    if (clipEnd - clipStart < 0.05) return []
    return [{ start: clipStart - start, end: clipEnd - start, text: item[2] }]
  })
  return kept.map((cue, index) => `${index + 1}\n${secondsToStamp(cue.start)} --> ${secondsToStamp(cue.end)}\n${cue.text}\n`).join('\n')
}

/** 秒 → SRT 时间码。 */
function secondsToStamp(seconds: number): string {
  const totalMs = Math.round(Math.max(0, seconds) * 1000)
  const pad = (value: number, size = 2): string => String(Math.floor(value)).padStart(size, '0')
  return `${pad(totalMs / 3_600_000)}:${pad((totalMs % 3_600_000) / 60_000)}:${pad((totalMs % 60_000) / 1000)},${pad(totalMs % 1000, 3)}`
}

/** 时间码 → 秒。 */
function stampToSeconds(stamp: string): number {
  const [h = '0', m = '0', s = '0'] = stamp.replace(',', '.').split(':')
  return Number(h) * 3600 + Number(m) * 60 + Number(s)
}

/** 从 SRT 取 cue 列表。 */
export function cuesFromSrt(srt: string): Cue[] {
  return parseSrt(srt).flatMap((item: SubtitleItem) => {
    const [from = '', to = ''] = item[1].split('-->').map(part => part.trim())
    const start = stampToSeconds(from)
    const end = stampToSeconds(to)
    return end > start ? [{ start, end, text: item[2] }] : []
  })
}

/** 每个目标风格对应的标题提示词。 */
const TITLE_STYLE: Readonly<Record<'natural' | 'douyin' | 'xiaohongshu', string>> = {
  natural: '写一个简洁准确的标题，不超过 20 字。',
  douyin: '写一个有钩子、口语化的抖音风格标题，不超过 20 字，可带一个感叹号。',
  xiaohongshu: '写一个小红书风格标题，亲切有信息量，不超过 20 字。',
}

/** 让模型对一块 cue 评分；失败时返回空数组。 */
async function scoreChunk(run: ToolRun, chunk: readonly Cue[], goal: string, model: string): Promise<Candidate[]> {
  const lines = chunk.map((cue, index) => `[${index + 1}] ${cue.start.toFixed(1)}-${cue.end.toFixed(1)}s ${cue.text}`).join('\n')
  const reply = await run.text({
    system: `你在为「${goal}」目标从长视频字幕里挑选可直接发布的短视频切片。只输出 JSON 数组，每项 {"start": 秒数, "end": 秒数, "score": 0到1, "reason": 一句中文理由}。切片尽量 15-90 秒、观点完整、开头有钩子。不要输出其他文字。`,
    user: lines,
    maxTokens: 2000,
    ...(model ? { model } : {}),
  }).catch(() => '')
  return reply ? parseScoreReply(reply) : []
}

/** 某时间段内的 cue 文本。 */
function cueTextIn(cues: readonly Cue[], start: number, end: number): string {
  return cues.filter(cue => cue.end > start && cue.start < end).map(cue => cue.text).join(' ')
}

function round(value: number, digits = 2): number {
  return Math.round(value * 10 ** digits) / 10 ** digits
}

async function runHighlightClip(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请至少上传一个视频')
  const goal = oneOf(input.goal, ['content', 'highlight', 'promo'] as const, 'highlight')
  const maxClips = count(input.maxClips, 5, 1, 20)
  const minScore = Math.min(1, Math.max(0, Number(input.minScore) || 0.6))
  const style = oneOf(input.style, ['natural', 'douyin', 'xiaohongshu'] as const, 'natural')
  const burnCaptions = input.burnCaptions !== false
  const model = text(input.model)
  const goalLabel = goal === 'content' ? '内容精选' : goal === 'promo' ? '宣传' : '高光'
  const clips: Array<Record<string, unknown>> = []
  let anyFallback = false
  for (const [index, video] of videos.entries()) {
    run.progress(index, videos.length, `识别第 ${index + 1}/${videos.length} 个视频`)
    const info = await run.probeStrict(video.relative)
    const asr = await run.transcribe({ name: video.name, bytes: await run.read(video.relative), format: 'srt', ...(model ? { model } : {}) })
    if (!asr.text.trim()) throw new Error(`没有识别到可用的字幕文本：${video.name}。请换一段带人声的视频。`)
    const cues = cuesFromSrt(asr.text)
    if (cues.length === 0) throw new Error(`字幕里没有有效的时间片段：${video.name}`)
    const profile = durationProfile(info.durationSec)
    run.progress(index, videos.length, `评分第 ${index + 1}/${videos.length} 个视频`)
    const scored: Candidate[] = []
    const textModel = text(input.model_text)
    for (const chunk of chunkCues(cues, 180)) scored.push(...await scoreChunk(run, chunk, `${goalLabel}（${profile.promptHint}）`, textModel))
    const aligned = mergeOverlaps(scored.flatMap((item) => {
      const snapped = snapToCues(item, cues, { minSec: profile.minClipSec, maxSec: profile.maxClipSec })
      return snapped ? [{ ...snapped, score: item.score }] : []
    }))
    const toScored = (items: readonly { start: number; end: number; score?: number }[]): { start: number; end: number; score: number }[] =>
      items.map(item => ({ start: item.start, end: item.end, score: item.score ?? 0 }))
    let chosen = selectByScore(toScored(aligned), { threshold: minScore, minKeep: 1, maxClips })
    let fallback = false
    if (chosen.length === 0) {
      fallback = true
      anyFallback = true
      chosen = selectByScore(toScored(fallbackCandidates(cues)), { threshold: 0, minKeep: 1, maxClips })
      run.log(`模型没有给出可用候选，已改用本地兜底：${video.name}`)
    }
    for (const [order, item] of chosen.entries()) {
      run.progress(order, chosen.length, `切片 ${order + 1}/${chosen.length}（${video.name}）`)
      const target = await run.asset(`highlight-${Date.now().toString(36)}-${index}-${order}.mp4`)
      const srtClip = clipSrtFor(asr.text, item.start, item.end)
      const srtFile = burnCaptions && srtClip.trim() ? await run.asset(`highlight-${Date.now().toString(36)}-${index}-${order}.srt`) : null
      if (srtFile) await writeFile(srtFile.path, srtClip, 'utf8')
      await run.ffmpeg([
        '-y', '-ss', item.start.toFixed(3), '-t', (item.end - item.start).toFixed(3), '-i', run.absolute(video.relative),
        ...(srtFile ? ['-vf', `subtitles=filename=${quoteFilterPath(srtFile.path)}`] : []),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k',
        target.path,
      ], `切片 ${order + 1}/${chosen.length}`)
      const title = await run.text({
        system: `${TITLE_STYLE[style]}只输出标题本身。`,
        user: srtClip.slice(0, 600) || cueTextIn(cues, item.start, item.end),
        maxTokens: 100,
        ...(textModel ? { model: textModel } : {}),
      }).then(reply => reply.trim().replace(/^["「『]+|["」』]+$/gu, '')).catch(() => '')
      clips.push({
        title: title || cueTextIn(cues, item.start, item.end).slice(0, 20) || `高光 ${order + 1}`,
        start: round(item.start),
        end: round(item.end),
        score: round(item.score ?? 0),
        source: fallback ? 'local-fallback' : 'model',
        video_url: target.url,
        video_relative: target.relative,
        ...(srtFile ? { srt_url: srtFile.url } : {}),
      })
    }
  }
  run.progress(videos.length, videos.length, '完成')
  return { clips, count: clips.length, fallback: anyFallback }
}

/** 长视频高光切片：ASR → 模型评分 → 对齐筛选 → 裁剪（模型失败走本地兜底）。 */
export const highlightClipExecutor: ToolExecutor = {
  fields: [
    { key: 'videos', type: 'upload', accept: 'video', multiple: true, maxFiles: 5, label: { zh: '视频', en: 'Videos' }, hint: { zh: '长视频（访谈、播客、课程）效果最好。', en: 'Best for long videos such as interviews, podcasts and lectures.' } },
    {
      key: 'goal',
      type: 'select',
      defaultValue: 'highlight',
      label: { zh: '切什么', en: 'Goal' },
      options: [
        { value: 'highlight', label: { zh: '高光', en: 'Highlights' } },
        { value: 'content', label: { zh: '内容精选', en: 'Best content' } },
        { value: 'promo', label: { zh: '宣传', en: 'Promo' } },
      ],
    },
    { key: 'maxClips', type: 'number', defaultValue: 5, min: 1, max: 20, step: 1, label: { zh: '最多几条', en: 'Max clips' } },
    { key: 'minScore', type: 'number', defaultValue: 0.6, min: 0, max: 1, step: 0.05, label: { zh: '最低评分', en: 'Min score' } },
    {
      key: 'style',
      type: 'select',
      defaultValue: 'natural',
      label: { zh: '标题风格', en: 'Title style' },
      options: [
        { value: 'natural', label: { zh: '自然', en: 'Natural' } },
        { value: 'douyin', label: { zh: '抖音', en: 'Douyin' } },
        { value: 'xiaohongshu', label: { zh: '小红书', en: 'Xiaohongshu' } },
      ],
    },
    { key: 'burnCaptions', type: 'switch', defaultValue: true, label: { zh: '烧录字幕', en: 'Burn captions' } },
    { key: 'model', type: 'model', modelKind: 'asr', required: false, label: { zh: '识别模型', en: 'ASR model' }, hint: modelFieldHint() },
    { key: 'model_text', type: 'model', modelKind: 'text', required: false, label: { zh: '评分与标题模型', en: 'Scoring and title model' }, hint: modelFieldHint() },
  ],
  run: runHighlightClip,
}
