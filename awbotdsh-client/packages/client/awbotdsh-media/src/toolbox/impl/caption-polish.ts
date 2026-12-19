import { writeFile } from 'node:fs/promises'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { wrapCaption } from '../../pipeline/caption-layout.ts'
import { checkLegibility, parseColor } from '../../pipeline/caption-style.ts'
import { correctSubtitle, parseSrt, secondsToSrtTime } from '../../pipeline/subtitle-align.ts'
import { toSrt } from '../../pipeline/srt-export.ts'
import { checkCaptions } from '../../studio/captions/qc.ts'
import { translateCaptions } from '../../studio/captions/translate.ts'
import { quoteFilterPath } from '../../media/filter-escape.js'
import { flag, oneOf, text, uploads } from './shared.js'

/** 单行最大显示宽度：按 42 个全角格（与旧的每行字数默认值一致）折算。 */
const LINE_WIDTH = 42

/** 秒 → SRT 时间码，供对齐校正使用。 */
const srtStamp = secondsToSrtTime

/** SRT 时间码 → 秒，供对齐校正回读使用。 */
function srtSeconds(stamp: string): number {
  const [h = '0', m = '0', s = '0'] = stamp.replace(',', '.').split(':')
  return Number(h) * 3600 + Number(m) * 60 + Number(s)
}

/** 烧录字幕的默认配色（ASS 的 &HAABBGGRR 与 CSS 十六进制对应）。 */
const BURN_COLORS = { font: '#FFFFFF', outline: '#000000' } as const

/**
 * 烧录前预检配色：文字与描边对比度过低时直接失败，而不是生成看不清的成片。
 * @param font - 文字色（CSS 颜色）。
 * @param outline - 描边色（CSS 颜色）。
 */
export function assertCaptionLegibility(font: string, outline: string): { ratio: number } {
  const check = checkLegibility(parseColor(font), parseColor(outline))
  if (!check.readable) throw new Error(`字幕配色不可读（对比度 ${check.ratio}）：${check.advice}`)
  return { ratio: check.ratio }
}

/** 按句切分字幕文本：中文标点后断开，保留标点。 */
export function sentences(raw: string): string[] {
  return raw
    .split(/(?<=[。！？!?；;])|\n+/u)
    .map(line => line.trim())
    .filter(line => line !== '')
}

/** 一句字幕及其在时间线上的起止（秒）。 */
export interface Cue {
  readonly text: string
  readonly startSec: number
  readonly endSec: number
}

/** SRT 时间码 HH:MM:SS,mmm 的一行；组顺序为 序号、起、止、正文。 */
// eslint-disable-next-line @stylistic/max-len -- 正则整体不可读地拆行
const SRT_BLOCK = /(\d+)\s*\n(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*\n([\s\S]*?)(?=\n\s*\n|\n\d+\s*\n|$)/g

/** 把 ASR 结果收成逐句列表：优先按 SRT 时间轴解析，否则按标点切分均分时长。 */
export function cuesOf(result: { text: string; raw?: unknown }, durationSec: number): Cue[] {
  const toSec = (h = '0', m = '0', s = '0', ms = '0'): number => Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000
  const blocks = [...result.text.matchAll(SRT_BLOCK)]
  if (blocks.length > 0) {
    return blocks
      .map(match => ({
        startSec: toSec(match[2], match[3], match[4], match[5]),
        endSec: toSec(match[6], match[7], match[8], match[9]),
        text: (match[10] ?? '').trim(),
      }))
      .filter(cue => cue.text !== '')
  }
  const lines = sentences(result.text)
  const span = durationSec > 0 && lines.length > 0 ? durationSec / lines.length : 3
  return lines.map((line, index) => ({ text: line, startSec: index * span, endSec: (index + 1) * span }))
}

/** 双语字幕：整批翻译（保持条数与顺序），翻译后按目标语言重分段，失败时保留原句。 */
interface TranslationResult {
  lines: string[]
  issues: ReturnType<typeof checkCaptions>
}

async function translateCues(run: ToolRun, cues: Cue[], language: string): Promise<TranslationResult> {
  const captions = cues.map((cue, index) => ({ id: `cue-${index + 1}`, startSec: cue.startSec, endSec: cue.endSec, text: cue.text }))
  try {
    const result = await translateCaptions(
      captions,
      language,
      prompt => run.text({ system: '你是字幕翻译。按编号逐行输出译文，不要解释。', user: prompt, maxTokens: 4000 }),
      { maxCharsPerLine: LINE_WIDTH },
    )
    // 重分段后条数可能变化：按时间中点把每条译文归回原 cue。
    const lines = cues.map((cue) => {
      const middle = (cue.startSec + cue.endSec) / 2
      const hit = result.cues.find(item => middle >= item.startSec && middle < item.endSec)
        ?? result.cues.filter(item => item.startSec <= cue.endSec).at(-1)
      return hit?.text ?? ''
    })
    return { lines, issues: result.issues }
  } catch {
    return { lines: cues.map(() => ''), issues: [] }
  }
}

async function runCaptionPolish(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请至少上传一个视频')
  const style = oneOf(input.style, ['natural', 'punchy', 'douyin', 'xiaohongshu'] as const, 'natural')
  const translateTo = text(input.translateTo)
  const burnIn = flag(input.burnIn, true)
  const script = text(input.script)
  const STYLE_PROMPTS: Readonly<Record<string, string>> = {
    natural: '去掉口头禅和重复词，补全标点，保持原意。',
    punchy: '改成短句、节奏感强，保留关键信息，可适度精炼。',
    douyin: '改成抖音风格：口语化、有钩子、短句，适当用感叹。',
    xiaohongshu: '改成小红书风格：亲切、分点清楚，可加少量表情词。',
  }
  const outputs = []
  for (const [index, video] of videos.entries()) {
    run.progress(index, videos.length, `识别第 ${index + 1}/${videos.length} 个视频`)
    const info = await run.probeStrict(video.relative)
    const asr = await run.transcribe({ name: video.name, bytes: await run.read(video.relative), format: 'srt' })
    const cues = cuesOf(asr, info.durationSec)
    if (cues.length === 0) throw new Error(`没有识别到可用的字幕文本：${video.name}`)
    const polished = await run.text({
      system: `你是字幕编辑。${STYLE_PROMPTS[style]}按行输出，行数保持 ${cues.length} 行，不要合并或拆分。`,
      user: cues.map((cue, order) => `${order + 1}. ${cue.text}`).join('\n'),
      maxTokens: 4000,
    })
    const lines = polished.split(/\r?\n/).map(line => line.replace(/^\s*\d+[.、)]\s*/, '').trim()).filter(line => line !== '')
    const translation = translateTo !== '' ? await translateCues(run, cues, translateTo) : { lines: [], issues: [] }
    const translated = translation.lines
    // 有口播稿时，用稿件校正 ASR 的时间轴（cue 边界对齐），校正不可靠则保留原字幕。
    let alignedCues = cues
    if (script !== '') {
      const body = cues.map((cue, order) => `${order + 1}\n${srtStamp(cue.startSec)} --> ${srtStamp(cue.endSec)}\n${cue.text}\n`).join('\n')
      const corrected = correctSubtitle(body, script)
      if (corrected !== null) {
        alignedCues = parseSrt(corrected).map((item) => {
          const [from, to] = item[1].split('-->').map(part => part.trim())
          return { text: item[2], startSec: srtSeconds(from ?? ''), endSec: srtSeconds(to ?? '') }
        })
        run.log(`已按口播稿校正 ${alignedCues.length} 条字幕时间`)
      } else {
        run.log('口播稿与识别字幕差异过大，保留识别时间轴')
      }
    }
    const exported = toSrt(alignedCues.map((cue, order) => {
      const main = lines[order] ?? cue.text
      // 校正后行数与识别结果可能不同：译文按下标取，取不到就留空。
      const second = translated[order] ?? ''
      // 原文与译文各占一行：分别折行，每行独立限宽，双语不被挤在同一行。
      const mainLines = wrapCaption(main, { maxWidth: LINE_WIDTH }).join('\n')
      const secondLines = wrapCaption(second, { maxWidth: LINE_WIDTH }).join('\n')
      return { start: cue.startSec, end: cue.endSec, text: secondLines !== '' ? `${mainLines}\n${secondLines}` : mainLines }
    }))
    for (const warning of exported.warnings) run.log(warning)
    const srt = exported.srt
    const srtFile = await run.asset(`captions-${Date.now().toString(36)}-${index}.srt`)
    await writeFile(srtFile.path, srt, 'utf8')
    let videoOut = video.relative
    if (burnIn) {
      // 烧录前先确认配色可读，避免白底白字这种看不出字幕的成片。
      assertCaptionLegibility(BURN_COLORS.font, BURN_COLORS.outline)
      const target = await run.asset(`captioned-${Date.now().toString(36)}-${index}.mp4`)
      await run.ffmpeg([
        '-y', '-i', run.absolute(video.relative),
        '-vf', `subtitles=filename=${quoteFilterPath(srtFile.path)}`,
        '-c:a', 'copy', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p',
        target.path,
      ], `烧录字幕 ${index + 1}/${videos.length}`)
      videoOut = target.relative
    }
    // 最终字幕再跑一次 QC：问题随结果返回，不阻断烧录。
    const finalIssues = checkCaptions(
      alignedCues.map((cue, order) => ({ id: `final-${order + 1}`, startSec: cue.startSec, endSec: cue.endSec, text: lines[order] ?? cue.text })),
      { maxCharsPerLine: LINE_WIDTH },
    ).slice(0, 50)
    outputs.push({ video: videoOut, srt: srtFile, issues: [...translation.issues, ...finalIssues].slice(0, 50) })
  }
  run.progress(videos.length, videos.length, '完成')
  return { style, translateTo, burnIn, captions: outputs, count: outputs.length }
}

async function runVoiceoverEdit(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请至少上传一个视频')
  const script = text(input.script)
  const voice = text(input.voice)
  const keepOriginalAudio = flag(input.keepOriginalAudio, false)
  const outputs = []
  for (const [index, video] of videos.entries()) {
    run.progress(index, videos.length, `处理第 ${index + 1}/${videos.length} 个视频`)
    const info = await run.probeStrict(video.relative)
    const narration = script !== ''
      ? script
      : await run.text({
        system: '根据视频字幕写一段口播稿：先钩子，再三点讲清，最后号召，不超过 120 字。',
        user: (await run.transcribe({ name: video.name, bytes: await run.read(video.relative), format: 'text' })).text,
        maxTokens: 800,
      })
    const audio = await run.speech({ text: narration, format: 'mp3', ...(voice ? { voice } : {}) })
    const target = await run.asset(`voiceover-${Date.now().toString(36)}-${index}.mp4`)
    await run.ffmpeg([
      '-y', '-i', run.absolute(video.relative), '-i', audio.path,
      ...(keepOriginalAudio
        ? ['-filter_complex', '[0:a]volume=0.4[bg];[1:a]volume=1.0[vo];[bg][vo]amix=inputs=2:duration=first[a]', '-map', '0:v', '-map', '[a]']
        : ['-map', '0:v', '-map', '1:a', '-shortest']),
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k',
      target.path,
    ], `合成配音 ${index + 1}/${videos.length}`)
    outputs.push({ video: target.relative, narration, durationSec: info.durationSec })
  }
  run.progress(videos.length, videos.length, '完成')
  return { outputs, count: outputs.length }
}

/** 字幕一键成片：ASR → 模型润色（可选翻译）→ SRT（可选烧录）。 */
export const captionPolishExecutor: ToolExecutor = {
  fields: [
    { key: 'videos', type: 'upload', accept: 'video', multiple: true, maxFiles: 10, label: { zh: '视频', en: 'Videos' } },
    {
      key: 'style', type: 'select', defaultValue: 'natural', label: { zh: '字幕风格', en: 'Style' },
      options: [
        { value: 'natural', label: { zh: '自然', en: 'Natural' } },
        { value: 'punchy', label: { zh: '紧凑有节奏', en: 'Punchy' } },
        { value: 'douyin', label: { zh: '抖音', en: 'Douyin' } },
        { value: 'xiaohongshu', label: { zh: '小红书', en: 'Xiaohongshu' } },
      ],
    },
    { key: 'translateTo', type: 'text', label: { zh: '翻译成（可选，如 English）', en: 'Translate to (optional)' } },
    { key: 'script', type: 'textarea', label: { zh: '口播稿（可选，用于校正字幕时间轴）', en: 'Script (optional, aligns caption timing)' } },
    { key: 'burnIn', type: 'switch', defaultValue: true, label: { zh: '烧录进视频', en: 'Burn into video' } },
  ],
  run: runCaptionPolish,
}

/** 口播配音剪辑：视频 → 口播稿（或给定稿）→ TTS → 合成配音。 */
export const voiceoverEditExecutor: ToolExecutor = {
  fields: [
    { key: 'videos', type: 'upload', accept: 'video', multiple: true, maxFiles: 10, label: { zh: '视频', en: 'Videos' } },
    { key: 'script', type: 'textarea', label: { zh: '口播稿（留空按视频内容自动写）', en: 'Script (auto from video when empty)' } },
    { key: 'voice', type: 'text', label: { zh: '音色（可选）', en: 'Voice (optional)' } },
    { key: 'keepOriginalAudio', type: 'switch', defaultValue: false, label: { zh: '保留原声（压低做背景）', en: 'Keep original audio (ducked)' } },
  ],
  run: runVoiceoverEdit,
}
