import type { ToolExecutor } from '../fields.js'
import type { ToolFile, ToolRun } from '../run.js'
import { outroArgs, watermarkArgs, type WatermarkCorner } from '../../pipeline/branding.js'
import { count, oneOf, text, uploads } from './shared.js'

/** 角标四角选项。 */
const CORNERS = ['top-right', 'top-left', 'bottom-right', 'bottom-left'] as const

/**
 * 依次叠加角标与片尾：每步只在上一步有产物时执行，全部为空时明确报错。
 * @param run - 运行上下文。
 * @param input - 源文件、尺寸、品牌规格与中间产物命名前缀。
 * @returns 最终产物与已应用的步骤。
 */
async function applyBranding(
  run: ToolRun,
  input: {
    source: string
    width: number
    height: number
    watermarkPath?: string
    watermarkScale?: number
    corner?: WatermarkCorner
    outroText?: string
    outroSec?: number
    stamp: string
    label: string
  },
): Promise<{ file: ToolFile; steps: string[] }> {
  const steps: string[] = []
  let current = input.source
  let currentFile: ToolFile | null = null
  let index = 0
  const watermark = watermarkArgs(current, {
    ...(input.watermarkPath ? { watermarkPath: input.watermarkPath } : {}),
    ...(input.watermarkScale === undefined ? {} : { watermarkScale: input.watermarkScale }),
    ...(input.corner ? { corner: input.corner } : {}),
  }, { width: input.width, height: input.height })
  if (watermark !== null) {
    const target = await run.asset(`brand-mark-${input.stamp}-${index++}.mp4`)
    await run.ffmpeg(
      [...watermark.args, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', target.path],
      `${input.label}：加角标`,
    )
    current = target.path
    currentFile = target
    steps.push('角标水印')
  }
  const outro = outroArgs(current, {
    ...(input.outroText ? { outroText: input.outroText } : {}),
    ...(input.outroSec === undefined ? {} : { outroSec: input.outroSec }),
  }, { width: input.width, height: input.height })
  if (outro !== null) {
    const target = await run.asset(`brand-outro-${input.stamp}-${index++}.mp4`)
    await run.ffmpeg([...outro.args, target.path], `${input.label}：加片尾卡`)
    current = target.path
    currentFile = target
    steps.push(`片尾卡 ${outro.durationSec.toFixed(1)} 秒`)
  }
  if (steps.length === 0) throw new Error('角标与片尾都为空：请上传角标图片或填写片尾文字')
  if (currentFile === null) throw new Error('品牌处理没有产出文件')
  return { file: currentFile, steps }
}

async function runBranding(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请至少上传一个视频')
  const marks = uploads(input.watermark)
  const watermarkPath = marks[0] === undefined ? undefined : run.absolute(marks[0].relative)
  const watermarkScale = count(input.scale, 16, 2, 100) / 100
  const corner = oneOf(input.corner, CORNERS, 'top-right')
  const outroText = text(input.outroText)
  const outroSec = count(input.outroSec, 2.5, 0.5, 15)
  const stamp = Date.now().toString(36)
  const results: Array<Record<string, unknown>> = []
  for (const [index, video] of videos.entries()) {
    run.progress(index, videos.length, `处理第 ${index + 1}/${videos.length} 个视频`)
    const info = await run.probeStrict(video.relative)
    const applied = await applyBranding(run, {
      source: run.absolute(video.relative),
      width: info.width || 1080,
      height: info.height || 1920,
      ...(watermarkPath === undefined ? {} : { watermarkPath }),
      watermarkScale,
      corner,
      ...(outroText ? { outroText } : {}),
      outroSec,
      stamp,
      label: video.name,
    })
    const output = await run.probe(applied.file.relative)
    results.push({
      video: video.name,
      steps: applied.steps,
      output_duration: Math.round(output.durationSec * 10) / 10,
      video_url: applied.file.url,
      video_relative: applied.file.relative,
    })
  }
  run.progress(videos.length, videos.length, '完成')
  return { count: results.length, results }
}

/** 品牌片尾与角标：叠加水印与片尾卡。 */
export const brandingExecutor: ToolExecutor = {
  fields: [
    { key: 'videos', type: 'upload', accept: 'video', multiple: true, maxFiles: 10, label: { zh: '视频', en: 'Videos' } },
    { key: 'watermark', type: 'upload', accept: 'image', multiple: false, label: { zh: '角标图片（可选）', en: 'Corner logo (optional)' }, hint: { zh: 'PNG 透明底最好；不传则不加角标。', en: 'A transparent PNG works best; skip to omit.' } },
    { key: 'scale', type: 'number', defaultValue: 16, min: 2, max: 100, step: 1, label: { zh: '角标宽度（占画面 %）', en: 'Logo width (% of frame)' } },
    {
      key: 'corner',
      type: 'select',
      defaultValue: 'top-right',
      label: { zh: '角标位置', en: 'Logo corner' },
      options: [
        { value: 'top-right', label: { zh: '右上', en: 'Top right' } },
        { value: 'top-left', label: { zh: '左上', en: 'Top left' } },
        { value: 'bottom-right', label: { zh: '右下', en: 'Bottom right' } },
        { value: 'bottom-left', label: { zh: '左下', en: 'Bottom left' } },
      ],
    },
    { key: 'outroText', type: 'text', label: { zh: '片尾文字（可选）', en: 'Outro text (optional)' }, placeholder: { zh: '如：关注我们 / Thanks for watching', en: 'e.g. Thanks for watching' } },
    { key: 'outroSec', type: 'number', defaultValue: 2.5, min: 0.5, max: 15, step: 0.5, label: { zh: '片尾时长（秒）', en: 'Outro length (s)' } },
  ],
  run: runBranding,
}
