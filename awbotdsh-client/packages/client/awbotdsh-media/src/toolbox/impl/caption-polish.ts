import { writeFile } from 'node:fs/promises'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { flag, oneOf, text, uploads } from './shared.js'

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

/** 双语字幕：逐句翻译，失败时保留原句，不让整条失败。 */
async function translateCues(run: ToolRun, cues: Cue[], language: string): Promise<string[]> {
  const out: string[] = []
  for (const cue of cues) {
    try {
      const translated = await run.text({
        system: `把下面的字幕翻译成${language}，只输出译文，不要解释。`,
        user: cue.text,
        maxTokens: 300,
      })
      out.push(translated.trim())
    } catch {
      out.push('')
    }
  }
  return out
}

async function runCaptionPolish(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请至少上传一个视频')
  const style = oneOf(input.style, ['natural', 'punchy', 'douyin', 'xiaohongshu'] as const, 'natural')
  const translateTo = text(input.translateTo)
  const burnIn = flag(input.burnIn, true)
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
    const translated = translateTo !== '' ? await translateCues(run, cues, translateTo) : []
    const srt = cues.map((cue, order) => {
      const main = lines[order] ?? cue.text
      const second = translated[order] ?? ''
      const body = second !== '' ? `${main}\n${second}` : main
      const stamp = (value: number): string => {
        const pad = (n: number, size = 2): string => String(Math.floor(n)).padStart(size, '0')
        const ms = Math.round((value - Math.floor(value)) * 1000)
        return `${pad(value / 3600)}:${pad((value % 3600) / 60)}:${pad(value % 60)},${pad(ms, 3)}`
      }
      return `${order + 1}\n${stamp(cue.startSec)} --> ${stamp(cue.endSec)}\n${body}\n`
    }).join('\n')
    const srtFile = await run.asset(`captions-${Date.now().toString(36)}-${index}.srt`)
    await writeFile(srtFile.path, srt, 'utf8')
    let videoOut = video.relative
    if (burnIn) {
      const target = await run.asset(`captioned-${Date.now().toString(36)}-${index}.mp4`)
      await run.ffmpeg([
        '-y', '-i', run.absolute(video.relative),
        '-vf', `subtitles=${srtFile.path.replace(/\\/g, '/').replace(/:/g, '\\:')}`,
        '-c:a', 'copy', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p',
        target.path,
      ], `烧录字幕 ${index + 1}/${videos.length}`)
      videoOut = target.relative
    }
    outputs.push({ video: videoOut, srt: srtFile })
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
