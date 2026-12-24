import { writeFile } from 'node:fs/promises'
import { modelFieldHint } from '../fields.js'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { checkCaptions, type CaptionCue, type CaptionIssue } from '../../studio/captions/qc.js'
import { resegmentCaptions } from '../../studio/captions/resegment.ts'
import { captionTemplate, listCaptionTemplates, resolveTemplateLayout } from '../../pipeline/caption-templates.ts'
import { timeWords } from '../../pipeline/caption-document.ts'
import { wrapCaption } from '../../pipeline/caption-layout.ts'
import { CRT_PRESETS, crtFilter, type CrtPreset } from '../../pipeline/crt-effect.ts'
import { quoteFilterPath } from '../../media/filter-escape.js'
import { flag, oneOf, text, uploads } from './shared.js'

/** 可选的 CRT 后期预设 id。 */
const CRT_IDS = ['vhs', 'crt', 'subtle'] as const

/** 读取 CRT 预设：未知或留空时返回 undefined。 */
function crtPresetOf(value: unknown): CrtPreset | undefined {
  const id = text(value)
  return (CRT_IDS as readonly string[]).includes(id) ? CRT_PRESETS[id as (typeof CRT_IDS)[number]] : undefined
}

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
      // 按词分配时长（与显示宽度成正比），而不是按字平均分：长词停留更久，节奏更自然。
      const plain = caption.replace(/\\N/g, '')
      const words = timeWords(plain, start, end)
      body = words.map(word => {
        const span = Math.max(1, Math.round((word.end - word.start) * 100))
        // ASS 的 \k 单位是厘秒；空白并入前一个词，避免多出空档。
        return `{\\k${span}}${word.text}${word === words[words.length - 1] ? '' : ' '}`
      }).join('').replace(/ $/u, '')
    }
    events.push(`Dialogue: 0,${assTime(start)},${assTime(end)},Caption,,0,0,0,,${body}`)
  }
  return events.join('\n')
}

/** SRT → cue 列表（时间与文本）；坏块跳过。 */
function cuesFromSrt(srt: string): CaptionCue[] {
  const cues: CaptionCue[] = []
  for (const [index, block] of srt.trim().split(/\n{2,}/).entries()) {
    const lines = block.split('\n')
    const timeLine = lines.find(line => line.includes('-->'))
    if (!timeLine) continue
    const [from, to] = timeLine.split('-->')
    const parse = (value: string | undefined): number | null => {
      const match = /(\d{2}):(\d{2}):(\d{2}),(\d{3})/u.exec((value ?? '').trim())
      if (!match) return null
      return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000
    }
    const start = parse(from)
    const end = parse(to)
    const body = lines.filter(line => line !== timeLine && !/^\d+$/.test(line)).join('\n').trim()
    if (start === null || end === null || end <= start || !body) continue
    cues.push({ id: `cue-${index + 1}`, startSec: start, endSec: end, text: body })
  }
  return cues
}

/** cue 列表 → SRT。 */
function cuesToSrt(cues: readonly CaptionCue[]): string {
  return cues.map((cue, index) => `${index + 1}\n${srtTime(cue.startSec)} --> ${srtTime(cue.endSec)}\n${cue.text}\n`).join('\n')
}

/** 逐条按显示宽度折行：全角 1、拉丁 0.55，标点优先断行并避头尾。 */
function wrapCues(cues: readonly CaptionCue[], maxWidth: number): CaptionCue[] {
  return cues.map((cue) => {
    const lines = wrapCaption(cue.text, { maxWidth })
    return lines.length === 0 ? cue : { ...cue, text: lines.join('\n') }
  })
}

/**
 * 识别后处理：可选按阅读速度重分段，按行宽折行，并做 QC。
 * @returns 处理后的 SRT 与未解决的问题。
 */
function polishCaptions(srt: string, resegment: boolean, maxCharsPerLine: number): { srt: string; issues: CaptionIssue[] } {
  const cues = cuesFromSrt(srt)
  if (cues.length === 0) return { srt, issues: [] }
  const resegmented = resegment ? resegmentCaptions(cues, { maxCharsPerLine }) : cues
  const next = wrapCues(resegmented, maxCharsPerLine)
  return { srt: cuesToSrt(next), issues: checkCaptions(next, { maxCharsPerLine }) }
}

async function runDynamicCaptions(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请至少上传一个视频')
  const position = oneOf(input.position, ['bottom', 'middle', 'top'] as const, 'bottom')
  const color = oneOf(input.color, ['white', 'yellow', 'black'] as const, 'white')
  const highlight = flag(input.highlight)
  const resegment = flag(input.resegment, true)
  // 模板可选：选了就按模板的行宽与字号覆盖默认值；留空完全沿用原行为。
  const templateId = text(input.template)
  const template = templateId ? captionTemplate(templateId) : null
  const maxChars = template
    ? resolveTemplateLayout(template, { width: 1080, height: 1920 }).maxWidth
    : Math.max(8, Math.round(Number(input.maxCharsPerLine) || 42))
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
    const raw = toSrt(asr, info.durationSec)
    if (!raw.trim()) throw new Error(`没有识别到可用的字幕文本：${video.name}`)
    // 重分段 + QC：读得太快或版面超限的字幕在烧录前修正，剩余问题如实返回。
    const polished = polishCaptions(raw, resegment, maxChars)
    const srt = polished.srt
    const size = Number.isFinite(fontSize) && fontSize > 0
      ? Math.round(fontSize)
      : template
        ? resolveTemplateLayout(template, { width: info.width || 1080, height: info.height || 1920 }).fontPx
        : Math.max(28, Math.round((info.height || 1920) / 32))
    const ass = assHeader(info.width, info.height, size, COLORS[color], POSITIONS[position])
      + '\n' + srtToAssEvents(srt, highlight)
    const assFile = await run.asset(`captions-${Date.now().toString(36)}-${index}.ass`)
    await writeFile(assFile.path, ass, 'utf8')
    const srtFile = await run.asset(`captions-${Date.now().toString(36)}-${index}.srt`)
    await writeFile(srtFile.path, srt, 'utf8')
    const target = await run.asset(`captioned-${Date.now().toString(36)}-${index}.mp4`)
    // 可选复古后期：字幕烧录之后再叠加，滤镜顺序是先字幕后 CRT。
    const crt = crtPresetOf(input.crt)
    const crtChain = crt === undefined ? '' : crtFilter(crt, { width: info.width || 1080, height: info.height || 1920 })
    const filters = [`ass=filename=${quoteFilterPath(assFile.path)}`, ...(crtChain ? [crtChain] : [])].join(',')
    await run.ffmpeg([
      '-y', '-i', run.absolute(video.relative),
      '-vf', filters,
      '-c:a', 'copy', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p',
      target.path,
    ], `烧录字幕 ${index + 1}/${videos.length}`)
    outputs.push({ video: target, srt: srtFile, ass: assFile, issues: polished.issues.slice(0, 50) })
  }
  run.progress(videos.length, videos.length, '完成')
  return { position, color, highlight, resegment, captions: outputs, count: outputs.length }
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
    {
      key: 'resegment',
      type: 'switch',
      defaultValue: true,
      label: { zh: '按阅读速度重分段', en: 'Resegment by reading speed' },
      hint: { zh: '读取速度超限时自动借用静音并拆分字幕。', en: 'Borrow silence and split cues that read too fast.' },
    },
    {
      key: 'template',
      type: 'select',
      defaultValue: '',
      label: { zh: '字幕模板（可选）', en: 'Caption template (optional)' },
      hint: { zh: '选中后按模板的字号与行宽排版；留空用下方手动参数。', en: 'Applies the template font and line width; empty uses the manual settings below.' },
      options: [{ value: '', label: { zh: '不使用模板', en: 'No template' } }, ...listCaptionTemplates().map(item => ({ value: item.id, label: { zh: item.name.zh, en: item.name.en } }))],
    },
    {
      key: 'maxCharsPerLine',
      type: 'number',
      min: 8,
      max: 80,
      defaultValue: 42,
      label: { zh: '每行最大字数', en: 'Max characters per line' },
    },
    { key: 'fontSize', type: 'number', min: 16, max: 160, label: { zh: '字号（留空自适应）', en: 'Font size (auto when empty)' } },
    {
      key: 'crt',
      type: 'select',
      defaultValue: '',
      label: { zh: '复古后期（可选）', en: 'Retro post (optional)' },
      hint: { zh: '在字幕烧录后叠加扫描线/噪点/暗角等 CRT 效果。', en: 'Adds scanlines, noise and vignette after the captions are burned.' },
      options: [
        { value: '', label: { zh: '不加效果', en: 'None' } },
        { value: 'subtle', label: { zh: '轻微做旧', en: 'Subtle' } },
        { value: 'crt', label: { zh: '显示器 CRT', en: 'CRT' } },
        { value: 'vhs', label: { zh: '录像带 VHS', en: 'VHS' } },
      ],
    },
    { key: 'language', type: 'text', label: { zh: '识别语言（可选）', en: 'Language (optional)' }, placeholder: { zh: '如 zh、en；留空自动', en: 'e.g. zh, en; empty to auto-detect' } },
    { key: 'model', type: 'model', modelKind: 'asr', required: false, label: { zh: '识别模型', en: 'ASR model' }, hint: modelFieldHint() },
  ],
  run: runDynamicCaptions,
}
