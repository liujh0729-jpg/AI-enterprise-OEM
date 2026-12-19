import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { flag, oneOf, uploads } from './shared.js'

/**
 * 音频增强（本机 ffmpeg）：
 * - denoise：频谱降噪（afftdn），噪声底按强度换算；
 * - dereverb：高通 + 轻压限，抑制低频混响堆积（没有专用去混响器时的近似）；
 * - voice：人声增强（高通 + 动态压缩 + 轻度去齿音）；
 * - loudness：只做响度归一（loudnorm）。
 *
 * 输入可以是视频或音频文件；视频保留画面（视频流直接复制）。
 * 强度 1–3 依次加强。
 */

interface Chain {
  readonly filters: string[]
  readonly label: string
}

function chainOf(mode: 'denoise' | 'dereverb' | 'voice' | 'loudness', strength: 1 | 2 | 3, targetLufs: number): Chain {
  const noiseFloor = mode === 'denoise' ? [-30, -25, -20][strength - 1] : 0
  if (mode === 'denoise') {
    return {
      label: '降噪',
      filters: [`afftdn=nf=${noiseFloor}:tn=1`, `highpass=f=${[40, 60, 80][strength - 1]}`],
    }
  }
  if (mode === 'dereverb') {
    return {
      label: '去混响',
      filters: [
        `highpass=f=${[80, 100, 120][strength - 1]}`,
        `deesser=i=${[0.2, 0.35, 0.5][strength - 1]}`,
        `acompressor=threshold=-18dB:ratio=${[1.5, 2, 3][strength - 1]}:attack=8:release=120`,
      ],
    }
  }
  if (mode === 'voice') {
    return {
      label: '人声增强',
      filters: [
        'highpass=f=90',
        `acompressor=threshold=-20dB:ratio=${[2, 3, 4][strength - 1]}:attack=5:release=80:makeup=${[1, 2, 3][strength - 1]}`,
        'deesser=i=0.3',
        `lowshelf=f=200:g=-${[1, 2, 3][strength - 1]}`,
      ],
    }
  }
  return { label: '响度归一', filters: [`loudnorm=I=${targetLufs}:TP=-1.5:LRA=11`] }
}

async function runAudioEnhance(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const files = uploads(input.files)
  if (files.length === 0) throw new Error('请至少上传一个音频或视频文件')
  const mode = oneOf(input.mode, ['denoise', 'dereverb', 'voice', 'loudness'] as const, 'denoise')
  const rawStrength = input.strength
  const strength = oneOf(
    typeof rawStrength === 'string' || typeof rawStrength === 'number' ? String(rawStrength) : '',
    ['1', '2', '3'] as const,
    '2',
  )
  const targetLufs = Math.min(-9, Math.max(-24, Number(input.targetLufs) || -16))
  const normalize = flag(input.normalize, true)
  const chain = chainOf(mode, Number(strength) as 1 | 2 | 3, targetLufs)
  const filters = [...chain.filters, ...(normalize && mode !== 'loudness' ? [`loudnorm=I=${targetLufs}:TP=-1.5:LRA=11`] : [])]
  const outputs = []
  for (const [index, file] of files.entries()) {
    run.progress(index, files.length, `${chain.label} ${index + 1}/${files.length}`)
    // 音频文件没有画面；视频文件时长由 probe 读取。
    const isVideo = /\.(mp4|mov|webm|mkv)$/iu.test(file.name)
    const info = await run.probe(file.relative)
    const extension = file.name.toLowerCase().endsWith('.wav') ? 'wav' : isVideo ? 'mp4' : 'm4a'
    const target = await run.asset(`audio-${mode}-${Date.now().toString(36)}-${index}.${extension}`)
    const codec = extension === 'wav' ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'aac', '-b:a', '192k']
    await run.ffmpeg([
      '-y', '-i', run.absolute(file.relative),
      '-af', filters.join(','),
      // 视频保留画面；音频输入没有视频流。
      ...(isVideo ? ['-c:v', 'copy'] : ['-vn']),
      ...codec,
      target.path,
    ], `${chain.label} ${index + 1}/${files.length}`)
    const after = await run.probe(target.relative)
    outputs.push({ ...target, fromSec: info.durationSec, toSec: after.durationSec })
  }
  run.progress(files.length, files.length, '完成')
  return { mode, strength: Number(strength), filters, files: outputs, count: outputs.length }
}

/** Native audio enhance: local ffmpeg denoise / dereverb / voice / loudness chains. */
export const audioEnhanceExecutor: ToolExecutor = {
  fields: [
    {
      key: 'files',
      type: 'upload',
      accept: 'audio-or-video',
      multiple: true,
      maxFiles: 10,
      label: { zh: '音频 / 视频文件', en: 'Audio / video files' },
      hint: { zh: '支持批量；视频保留画面只处理声音。', en: 'Batch supported; video keeps its picture while audio is processed.' },
    },
    {
      key: 'mode',
      type: 'select',
      defaultValue: 'denoise',
      label: { zh: '处理方式', en: 'Mode' },
      options: [
        { value: 'denoise', label: { zh: '降噪', en: 'Denoise' } },
        { value: 'dereverb', label: { zh: '去混响', en: 'Dereverb' } },
        { value: 'voice', label: { zh: '人声增强', en: 'Voice enhance' } },
        { value: 'loudness', label: { zh: '响度归一', en: 'Loudness only' } },
      ],
    },
    {
      key: 'strength',
      type: 'select',
      defaultValue: '2',
      label: { zh: '强度', en: 'Strength' },
      options: [
        { value: '1', label: { zh: '轻', en: 'Light' } },
        { value: '2', label: { zh: '中', en: 'Medium' } },
        { value: '3', label: { zh: '强', en: 'Strong' } },
      ],
    },
    { key: 'normalize', type: 'switch', defaultValue: true, label: { zh: '同时做响度归一', en: 'Also normalize loudness' } },
    { key: 'targetLufs', type: 'number', min: -24, max: -9, defaultValue: -16, label: { zh: '目标响度 (LUFS)', en: 'Target loudness (LUFS)' } },
  ],
  run: runAudioEnhance,
}
