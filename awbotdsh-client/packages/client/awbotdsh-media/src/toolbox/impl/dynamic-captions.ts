import { writeFile } from 'node:fs/promises'
import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { flag, oneOf, text, uploads } from './shared.js'

const POSITIONS: Readonly<Record<'bottom' | 'middle' | 'top', number>> = {
  bottom: 0.86,
  middle: 0.5,
  top: 0.14,
}

const COLORS: Readonly<Record<'white' | 'yellow' | 'black', string>> = {
  white: '&H00FFFFFF',
  yellow: '&H0000E6FF',
  black: '&H00000000',
}

const STYLE_PROMPT = '这是有下列内容的视频；请为口播 / 解说生成逐句字幕，保留标点，不增删内容'

/** SRT 时间码：HH:MM:SS,mmm。 */
function srtTime(seconds: number): string {
  const total = Math.max(0, seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = Math.floor(total % 60)
  const ms = Math.round((total - Math.floor(total)) * 1000)
  const pad = (value: number, size = 2): string => String(value).padStart(size, '0')
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`
}

/** 均分时长给每句，生成带序号的最小 SRT；ASR 只回纯文本时用它兜底。 */
function srtFromLines(lines: string[], durationSec: number): string {
  const clean = lines.map(line => line.trim()).filter(Boolean)
  if (clean.length === 0) return ''
  const span = durationSec > 0 ? durationSec / clean.length : 3
  return clean.map((line, index) => {
    const start = index * span
    const end = (index + 1) * span
    return `${index + 1}\n${srtTime(start)} --> ${srtTime(end)}\n${line}\n`
  }).join('\n')
}

/** 把 ASR 的任意返回收成 SRT：本身像 SRT 就原样用，否则按行均分。 */
function toSrt(result: { text: string; raw?: unknown }, durationSec: number): string {
  const text = result.text
  if (/\d+\s*\n\d{2}:\d{2}:\d{2},\d{3} -->/.test(text)) return text
  return srtFromLines(text.split(/\n+|(?<=[。！？!?])/u), durationSec)
}

/** ASS 头：PlayRes 跟随视频尺寸，样式按用户选择生成。 */
function assHeader(width: number, height: number, size: number, color: string, position: number): string {
  const marginV = Math.round(position * height)
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width || 1080}`,
    `PlayResY: ${height || 1920}`,
    'WrapStyle: 0',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Caption,Microsoft YaHei,${size},${color},&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,3,1,2,40,40,${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ].join('\n')
}

function assTime(seconds: number): string {
  const total = Math.max(0, seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (value: number, size = 2): string => String(value).padStart(size, '0')
  return `${Math.floor(h)}:${pad(m)}:${pad(Math.floor(s))}.${pad(Math.round((s - Math.floor(s)) * 100), 2)}`
}

/** SRT → ASS 事件行；逐词高亮用 karaoke 标签，把一行拆成字级时长。 */
function srtToAssEvents(srt: string, highlight: boolean): string {
  const blocks = srt.trim().split(/\n{2,}/)
  const events: string[] = []
  for (const block of blocks) {
    const lines = block.split('\n')
    const timeLine = lines.find(line => line.includes('-->'))
    if (timeLine === undefined) continue
    const match = /(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})/.exec(timeLine)
    if (match === null) continue
    const toSec = (h: string, m: string, s: string, ms: string): number => Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000
    const start = toSec(match[1] ?? '0', match[2] ?? '0', match[3] ?? '0', match[4] ?? '0')
    const end = toSec(match[5] ?? '0', match[6] ?? '0', match[7] ?? '0', match[8] ?? '0')
    const caption = lines.filter(line => line !== timeLine && !/^\d+$/.test(line)).join('\\N').trim()
    if (!caption) continue
    let body = caption
    if (highlight) {
      const chars = Array.from(caption.replace(/\\N/g, ''))
      const span = Math.max(1, Math.round(((end - start) * 100) / Math.max(1, chars.length)))
      body = chars.map(char => `{\\k${span}}${char}`).join('')
    }
    events.push(`Dialogue: 0,${assTime(start)},${assTime(end)},Caption,,0,0,0,,${body}`)
  }
  return events.join('\n')
}

async function runDynamicCaptions(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请至少上传一个视频')
  const position = oneOf(input.position, ['bottom', 'middle', 'top'] as const, 'bottom')
  const color = oneOf(input.color, ['white', 'yellow', 'black'] as const, 'white')
  const highlight = flag(input.highlight)
  const language = text(input.language)
  const fontSize = Number(input.fontSize)
  const model = text(input.model)
  const outputs = []
  for (const [index, video] of videos.entries()) {
    run.progress(index, videos.length, `识别第 ${index + 1}/${videos.length} 个视频`)
    const info = await run.probeStrict(video.relative)
    const bytes = await run.read(video.relative)
    const asr = await run.transcribe({
      name: video.name,
      bytes,
      ...(model ? { model } : {}),
      ...(language ? { language } : {}),
      prompt: STYLE_PROMPT,
      format: 'json',
    })
    const srt = toSrt(asr, info.durationSec)
    if (!srt.trim()) throw new Error(`没有识别到可用的字幕文本：${video.name}`)
    const size = Number.isFinite(fontSize) && fontSize > 0 ? Math.round(fontSize) : Math.max(28, Math.round((info.height || 1920) / 32))
    const ass = assHeader(info.width, info.height, size, COLORS[color], POSITIONS[position])
      + '\n' + srtToAssEvents(srt, highlight)
    const assFile = await run.asset(`captions-${Date.now().toString(36)}-${index}.ass`)
    await writeFile(assFile.path, ass, 'utf8')
    const srtFile = await run.asset(`captions-${Date.now().toString(36)}-${index}.srt`)
    await writeFile(srtFile.path, srt, 'utf8')
    const target = await run.asset(`captioned-${Date.now().toString(36)}-${index}.mp4`)
    await run.ffmpeg([
      '-y', '-i', run.absolute(video.relative),
      '-vf', `ass=${assFile.path.replace(/\\/g, '/').replace(/:/g, '\\:')}`,
      '-c:a', 'copy', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p',
      target.path,
    ], `烧录字幕 ${index + 1}/${videos.length}`)
    outputs.push({ video: target, srt: srtFile, ass: assFile })
  }
  run.progress(videos.length, videos.length, '完成')
  return { position, color, highlight, captions: outputs, count: outputs.length }
}

/** Native dynamic captions: ASR → SRT → styled ASS → burned-in video, with sidecar SRT/ASS. */
export const dynamicCaptionsExecutor: ToolExecutor = {
  fields: [
    {
      key: 'videos',
      type: 'upload',
      accept: 'video',
      multiple: true,
      maxFiles: 10,
      label: { zh: '视频', en: 'Videos' },
      hint: { zh: '支持批量；逐条识别口播并烧录字幕。', en: 'Batch supported; each video is transcribed and captioned.' },
    },
    {
      key: 'position',
      type: 'select',
      defaultValue: 'bottom',
      label: { zh: '字幕位置', en: 'Position' },
      options: [
        { value: 'bottom', label: { zh: '底部', en: 'Bottom' } },
        { value: 'middle', label: { zh: '居中', en: 'Middle' } },
        { value: 'top', label: { zh: '顶部', en: 'Top' } },
      ],
    },
    {
      key: 'color',
      type: 'select',
      defaultValue: 'white',
      label: { zh: '字幕颜色', en: 'Color' },
      options: [
        { value: 'white', label: { zh: '白色', en: 'White' } },
        { value: 'yellow', label: { zh: '黄色', en: 'Yellow' } },
        { value: 'black', label: { zh: '黑色', en: 'Black' } },
      ],
    },
    {
      key: 'highlight',
      type: 'switch',
      defaultValue: false,
      label: { zh: '逐词高亮', en: 'Word highlight' },
      hint: { zh: '按字级卡拉 OK 效果高亮当前词。', en: 'Karaoke-style per-character highlight.' },
    },
    { key: 'fontSize', type: 'number', min: 16, max: 160, label: { zh: '字号（留空自适应）', en: 'Font size (auto when empty)' } },
    { key: 'language', type: 'text', label: { zh: '识别语言（可选）', en: 'Language (optional)' }, placeholder: { zh: '如 zh、en；留空自动', en: 'e.g. zh, en; empty to auto-detect' } },
    { key: 'model', type: 'model', modelKind: 'asr', required: false, label: { zh: '识别模型', en: 'ASR model' }, hint: modelFieldHint() },
  ],
  run: runDynamicCaptions,
}
