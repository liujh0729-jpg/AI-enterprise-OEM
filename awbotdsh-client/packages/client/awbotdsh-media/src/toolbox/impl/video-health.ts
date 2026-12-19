import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { detectVisualIssues, type FrameStats } from '../../pipeline/visual-qa.js'
import { slideshowRisk, type RiskScene } from '../../pipeline/quality-guard.js'
import { count, uploads } from './shared.js'

/** 一帧的灰度均值与标准差（在降采样灰度图上计算，足够判黑帧与平板）。 */
export interface FrameLuma {
  readonly luma: number
  readonly stddev: number
}

/**
 * 由 RGBA 像素求灰度均值与标准差。
 * @param rgba - 长度为 width*height*4 的像素。
 * @returns 灰度均值（0-255）与标准差。
 */
export function frameLuma(rgba: Uint8Array): FrameLuma {
  const pixels = Math.floor(rgba.length / 4)
  if (pixels === 0) return { luma: 0, stddev: 0 }
  let sum = 0
  let sumSq = 0
  for (let index = 0; index < pixels; index += 1) {
    const r = rgba[index * 4] ?? 0
    const g = rgba[index * 4 + 1] ?? 0
    const b = rgba[index * 4 + 2] ?? 0
    // Rec.601 灰度：人眼对绿最敏感。
    const y = 0.299 * r + 0.587 * g + 0.114 * b
    sum += y
    sumSq += y * y
  }
  const mean = sum / pixels
  return { luma: mean, stddev: Math.sqrt(Math.max(0, sumSq / pixels - mean * mean)) }
}

/** 把一次抽帧的像素转成逐帧统计。 */
export function statsFromFrames(frames: readonly Uint8Array[]): FrameStats[] {
  return frames.map((frame) => {
    const { luma, stddev } = frameLuma(frame)
    return { luma, stddev }
  })
}

/** 从场景布局粗略评估 PPT 化风险：有运动与镜头数的场景更不单调。 */
export function riskFromStats(stats: readonly FrameStats[]): RiskScene[] {
  if (stats.length === 0) return []
  const moving = stats.filter((frame, index) => index > 0 && Math.abs(frame.luma - (stats[index - 1]?.luma ?? frame.luma)) > 0.5).length
  const motion = moving / stats.length > 0.2 ? 'measured' : 'none'
  const distinctLayouts = new Set(stats.map(frame => Math.round(frame.luma / 32))).size
  return Array.from({ length: Math.min(8, Math.max(1, distinctLayouts)) }, (_, index) => ({
    layout: `band-${index}`,
    motion,
    shots: moving > 0 ? 2 : 0,
    textOnly: (stats[index]?.stddev ?? 0) < 6,
  }))
}

const round = (value: number, digits = 2): number => Math.round(value * 10 ** digits) / 10 ** digits

async function runVideoHealth(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请至少上传一个视频')
  const sampleCount = count(input.samples, 24, 4, 60)
  const results: Array<Record<string, unknown>> = []
  for (const [index, video] of videos.entries()) {
    run.progress(index, videos.length, `体检第 ${index + 1}/${videos.length} 个视频`)
    const info = await run.probeStrict(video.relative)
    // 抽帧交给渲染管线：frames() 返回图片产物，再读回像素统计。
    const frames = await run.frames(video.relative, sampleCount)
    const stats: FrameStats[] = []
    for (const frame of frames) {
      const pixels = await decodeGrayPixels(run, frame.relative)
      stats.push(pixels)
    }
    const fps = stats.length > 1 && info.durationSec > 0 ? stats.length / info.durationSec : 30
    const issues = detectVisualIssues(stats, fps, { minSec: 0.3 })
    const risk = slideshowRisk(riskFromStats(stats))
    const darkest = stats.reduce((min, frame) => Math.min(min, frame.luma), 255)
    const brightest = stats.reduce((max, frame) => Math.max(max, frame.luma), 0)
    results.push({
      video: video.name,
      duration: round(info.durationSec),
      sampled: stats.length,
      luma: {
        min: round(darkest, 1),
        max: round(brightest, 1),
        mean: round(stats.reduce((sum, frame) => sum + frame.luma, 0) / Math.max(1, stats.length), 1),
      },
      issues: issues.map(issue => ({ kind: issue.kind, start: issue.startSec, end: issue.endSec, detail: issue.detail })),
      slideshow_risk: { score: risk.score, verdict: risk.verdict },
    })
  }
  run.progress(videos.length, videos.length, '完成')
  return { count: results.length, results }
}

/** 用 ffmpeg 把一帧图片缩成小灰度图并读出像素统计。 */
async function decodeGrayPixels(run: ToolRun, relative: string): Promise<FrameStats> {
  const target = await run.asset(`qa-${Date.now().toString(36)}.raw`)
  await run.ffmpeg(['-y', '-i', run.absolute(relative), '-vf', 'scale=64:36,format=gray', '-f', 'rawvideo', target.path], '灰度采样')
  const bytes = await run.read(target.relative)
  let sum = 0
  let sumSq = 0
  for (const value of bytes) {
    sum += value
    sumSq += value * value
  }
  const mean = bytes.length > 0 ? sum / bytes.length : 0
  return { luma: mean, stddev: Math.sqrt(Math.max(0, (bytes.length > 0 ? sumSq / bytes.length : 0) - mean * mean)) }
}

/** 画质体检：抽帧统计亮度/黑帧/过曝/静止，并给出 PPT 化风险。 */
export const videoHealthExecutor: ToolExecutor = {
  fields: [
    {
      key: 'videos',
      type: 'upload',
      accept: 'video',
      multiple: true,
      maxFiles: 5,
      label: { zh: '视频', en: 'Videos' },
      hint: { zh: '本地抽帧体检，不上传视频内容。', en: 'Sampled locally; the video is not uploaded.' },
    },
    {
      key: 'samples',
      type: 'number',
      defaultValue: 24,
      min: 4,
      max: 60,
      step: 2,
      label: { zh: '抽帧数', en: 'Sample frames' },
      hint: { zh: '越多越准也越慢；均匀抽帧。', en: 'More is more accurate but slower; frames are sampled evenly.' },
    },
  ],
  run: runVideoHealth,
}
