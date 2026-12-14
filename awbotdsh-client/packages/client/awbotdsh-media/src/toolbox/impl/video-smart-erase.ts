import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'
import { eraseVideoFrames } from './video-erase.js'

const PROMPTS: Readonly<Record<string, string>> = {
  subtitle: '去除视频画面中的字幕与文字，保持人物、背景与运动自然，修复痕迹不可见',
  overlay: '去除视频画面中的图标、logo、角标、贴纸与水印，保持人物、背景与运动自然',
  all: '去除视频画面中的字幕、文字、图标、logo、角标、贴纸与水印，保持人物、背景与运动自然，修复痕迹不可见',
}

async function runVideoSmartErase(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请至少上传一个视频')
  const scope = oneOf(input.scope, ['subtitle', 'overlay', 'all'] as const, 'all')
  const interval = Number(input.intervalSec)
  const intervalSec = Number.isFinite(interval) && interval >= 0.5 ? Math.min(5, interval) : 1
  const custom = text(input.prompt)
  const prompt = [PROMPTS[scope], custom].filter(Boolean).join('；')
  const model = text(input.model)
  const outputs = []
  for (const [index, video] of videos.entries()) {
    run.log(`处理第 ${index + 1}/${videos.length} 个视频：${video.name}`)
    outputs.push(await eraseVideoFrames(run, {
      relative: video.relative,
      name: video.name,
      prompt,
      ...(model ? { model } : {}),
      intervalSec,
    }))
  }
  return { scope, prompt, intervalSec, videos: outputs, count: outputs.length }
}

/** Native video smart erase: frame-by-frame image edit, then reassemble at the original duration. */
export const videoSmartEraseExecutor: ToolExecutor = {
  fields: [
    {
      key: 'scope',
      type: 'select',
      defaultValue: 'all',
      label: { zh: '清理范围', en: 'Scope' },
      options: [
        { value: 'subtitle', label: { zh: '字幕 / 文字', en: 'Subtitles / text' } },
        { value: 'overlay', label: { zh: '图标 / 角标 / 水印', en: 'Icons / badges / watermark' } },
        { value: 'all', label: { zh: '全部叠加层', en: 'All overlays' } },
      ],
    },
    {
      key: 'videos',
      type: 'upload',
      accept: 'video',
      multiple: true,
      maxFiles: 5,
      label: { zh: '视频', en: 'Videos' },
      hint: { zh: '逐帧擦除较慢，建议单个视频不超过 1 分钟。', en: 'Frame-by-frame erase is slow; keep each video under about a minute.' },
    },
    {
      key: 'intervalSec',
      type: 'number',
      min: 0.5,
      max: 5,
      defaultValue: 1,
      label: { zh: '抽帧间隔（秒）', en: 'Frame interval (s)' },
      hint: { zh: '越小越干净但越慢；默认每秒一帧。', en: 'Smaller is cleaner but slower; one frame per second by default.' },
    },
    { key: 'model', type: 'model', modelKind: 'image', label: { zh: '图像模型', en: 'Image model' }, hint: modelFieldHint({ zh: '建议选择支持图生图的模型', en: 'Prefer an image-to-image model' }) },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '补充指令', en: 'Extra instruction' },
      placeholder: { zh: '可选：如「保留底部台标」', en: 'Optional: keep the bottom logo' },
    },
  ],
  run: runVideoSmartErase,
}
