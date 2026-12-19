import { writeFile } from 'node:fs/promises'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { quoteFilterPath } from '../../media/filter-escape.js'
import { oneOf, text, uploads } from './shared.js'

/** 强调色：进度条用 ffmpeg 的 0xRRGGBB。 */
const ACCENTS: Readonly<Record<'blue' | 'yellow' | 'pink', string>> = {
  blue: '0x5BA0FF',
  yellow: '0xFACC15',
  pink: '0xFF5BA0',
}

function assTime(seconds: number): string {
  const total = Math.max(0, seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (value: number, size = 2): string => String(value).padStart(size, '0')
  return `${h}:${pad(m)}:${pad(Math.floor(s))}.${pad(Math.round((s - Math.floor(s)) * 100), 2)}`
}

/** ASS 文件：开场/结尾卡片与可选进度条文案层。 */
function buildAss(options: {
  width: number
  height: number
  duration: number
  hook: string
  cta: string
}): string {
  const { width, height, duration, hook, cta } = options
  const w = width || 1080
  const h = height || 1920
  const fontSize = Math.round(h / 22)
  const hookEnd = Math.min(1.8, Math.max(0.6, duration / 3))
  const ctaStart = Math.max(hookEnd, duration - 1.8)
  const events: string[] = []
  const card = (start: number, end: number, body: string): void => {
    if (!body) return
    events.push(`Dialogue: 1,${assTime(start)},${assTime(end)},Card,,0,0,0,,{\\fad(200,200)}${body}`)
  }
  card(0, hookEnd, hook.replace(/[{}]/g, ''))
  if (duration > hookEnd + 1) card(ctaStart, duration, cta.replace(/[{}]/g, ''))
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${w}`,
    `PlayResY: ${h}`,
    'WrapStyle: 0',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Card,Microsoft YaHei,${fontSize},&H00FFFFFF,&H000000FF,&H00000000,&HA0000000,-1,0,0,0,100,100,0,0,3,10,0,5,60,60,60,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
  ].join('\n')
}

async function runViralTemplate(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请至少上传一个视频')
  const template = oneOf(input.template, ['hook', 'progress', 'hook-progress', 'cta'] as const, 'hook-progress')
  const accentKey = oneOf(input.color, ['blue', 'yellow', 'pink'] as const, 'blue')
  const accent = ACCENTS[accentKey]
  const hook = text(input.hook)
  const cta = text(input.cta)
  const wantHook = template === 'hook' || template === 'hook-progress' || template === 'cta'
  const wantProgress = template === 'progress' || template === 'hook-progress'
  const wantCta = template === 'cta'
  if (wantHook && !hook) throw new Error('请填写开场钩子文案')
  if (wantCta && !cta) throw new Error('「钩子 + 结尾引导」模板需要填写结尾引导文案')
  const outputs = []
  for (const [index, video] of videos.entries()) {
    run.progress(index, videos.length, `包装第 ${index + 1}/${videos.length} 个视频`)
    const info = await run.probeStrict(video.relative)
    const duration = info.durationSec > 0 ? info.durationSec : 8
    const assFile = await run.asset(`wrapper-${Date.now().toString(36)}-${index}.ass`)
    await writeFile(assFile.path, buildAss({
      width: info.width,
      height: info.height,
      duration,
      hook: wantHook ? hook : '',
      cta: wantCta ? cta : '',
    }), 'utf8')
    const barHeight = Math.max(6, Math.round((info.height || 1920) / 120))
    const filters = [`ass=filename=${quoteFilterPath(assFile.path)}`]
    if (wantProgress) {
      filters.push(`drawbox=x=0:y=ih-${barHeight}:w='iw*t/${duration}':h=${barHeight}:color=${accent}@0.9:t=fill`)
    }
    const target = await run.asset(`wrapped-${Date.now().toString(36)}-${index}.mp4`)
    await run.ffmpeg([
      '-y', '-i', run.absolute(video.relative),
      '-vf', filters.join(','),
      '-c:a', 'copy', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p',
      target.path,
    ], `网感包装 ${index + 1}/${videos.length}`)
    outputs.push(target)
  }
  run.progress(videos.length, videos.length, '完成')
  return { template, color: accentKey, videos: outputs, count: outputs.length }
}

/** Native viral wrapper: hook/CTA cards in ASS plus an animated progress bar via drawbox. */
export const viralTemplateExecutor: ToolExecutor = {
  fields: [
    {
      key: 'videos',
      type: 'upload',
      accept: 'video',
      multiple: true,
      maxFiles: 10,
      label: { zh: '视频', en: 'Videos' },
      hint: { zh: '支持批量；每个视频套用同一套包装。', en: 'Batch supported; the same wrapper applies to every video.' },
    },
    {
      key: 'template',
      type: 'select',
      defaultValue: 'hook-progress',
      label: { zh: '模板', en: 'Template' },
      options: [
        { value: 'hook', label: { zh: '开场钩子卡', en: 'Hook card' } },
        { value: 'progress', label: { zh: '进度条', en: 'Progress bar' } },
        { value: 'hook-progress', label: { zh: '钩子 + 进度条', en: 'Hook + progress' } },
        { value: 'cta', label: { zh: '钩子 + 结尾引导', en: 'Hook + CTA' } },
      ],
    },
    {
      key: 'hook',
      type: 'text',
      label: { zh: '开场钩子文案', en: 'Hook text' },
      placeholder: { zh: '如「3 分钟看懂这个反转」', en: 'e.g. This twist in 3 minutes' },
    },
    {
      key: 'cta',
      type: 'text',
      label: { zh: '结尾引导文案', en: 'CTA text' },
      placeholder: { zh: '如「点赞关注不迷路」；模板为「钩子 + 结尾引导」时生效', en: 'e.g. Like and follow; used by the Hook + CTA template' },
    },
    {
      key: 'color',
      type: 'select',
      defaultValue: 'blue',
      label: { zh: '强调色', en: 'Accent color' },
      options: [
        { value: 'blue', label: { zh: '蓝色', en: 'Blue' } },
        { value: 'yellow', label: { zh: '黄色', en: 'Yellow' } },
        { value: 'pink', label: { zh: '粉色', en: 'Pink' } },
      ],
    },
  ],
  run: runViralTemplate,
}
