import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import {
  cutsAsTimeline, envelopeFromSamples, exportInterchange, interchangeExtension, normalizeSpans,
  parseSpeakerSpans, planExport, planMulticam, planSync, type InterchangeFormat,
} from '../../pipeline/edit-workbench.js'
import { flag, oneOf, text, uploads } from './shared.js'

const FORMATS = ['otio', 'fcpxml', 'edl'] as const

/** 包络采样率：每秒样本数（解码为 16kHz 单声道后按 50ms 窗口求 RMS）。 */
const ENVELOPE_RATE = 16000

/**
 * 解码一个机位的音频并求音量包络：ffmpeg 输出 s16le 单声道 PCM，再按窗口求 RMS。
 * 失败时返回 null（对齐是可选项，不因此中断）。
 */
async function envelopeOf(run: ToolRun, relative: string): Promise<ReturnType<typeof envelopeFromSamples> | null> {
  try {
    const captured = await run.ffmpegCapture([
      '-i', run.absolute(relative),
      '-vn', '-ac', '1', '-ar', String(ENVELOPE_RATE), '-f', 's16le', '-',
    ], `读取机位音频 ${relative}`)
    if (captured.code !== 0) return null
    const bytes = Buffer.from(captured.stdout, 'binary')
    const samples = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2))
    const floats = Array.from(samples, value => value / 32768)
    return envelopeFromSamples(floats, ENVELOPE_RATE, 0.05)
  } catch {
    return null
  }
}

/**
 * 混剪工作台：多机位自动切镜 → 导出计划 → OTIO/FCPXML/EDL。
 *
 * 熔炼自 OpenReel 的 multicam / export / interchange：切点、对齐与格式全部本地计算，
 * 只用 ffmpeg 探测时长与解码音频、写文本工程文件；不调用任何外部服务。
 */
async function runEditWorkbench(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const files = uploads(input.angles)
  if (files.length === 0) throw new Error('请至少上传一个机位素材')
  const format = oneOf(input.format, FORMATS, 'otio') as InterchangeFormat
  const fps = Math.max(1, Math.min(120, Number(input.fps) || 30))
  const minShotSec = Math.max(0.2, Math.min(5, Number(input.minShotSec) || 0.8))
  const autoSync = flag(input.autoSync, true)
  const spans = normalizeSpans(parseSpeakerSpans(text(input.spans)))
  const total = files.length
  run.progress(0, total * 2 + 3, '探测机位时长')
  const angles = []
  for (const [index, file] of files.entries()) {
    const info = await run.probeStrict(file.relative)
    angles.push({ file: file.relative, durationSec: info.durationSec })
    run.progress(index + 1, total * 2 + 3, `机位 ${index + 1}/${total}`)
  }
  // 多机位按拍板/音乐对齐：有多个机位且开启时，用音量包络互相关求起点。
  let starts: number[] | undefined
  let sync: { starts: number[]; results: Array<{ aligned: boolean; offsetSec: number; confidence: number }> } | undefined
  if (autoSync && angles.length > 1) {
    const envelopes = []
    for (const [index, angle] of angles.entries()) {
      const envelope = await envelopeOf(run, angle.file)
      if (envelope) envelopes.push(envelope)
      run.progress(total + index + 1, total * 2 + 3, `对齐机位 ${index + 1}/${total}`)
    }
    if (envelopes.length === angles.length) {
      sync = planSync(envelopes)
      starts = sync.starts
      run.log(`机位对齐：${starts.map((value, index) => `#${index + 1}@${value.toFixed(2)}s`).join(' ')}`)
    } else {
      run.log('部分机位没有可用音轨，已跳过自动对齐')
    }
  }
  run.progress(total * 2 + 1, total * 2 + 3, '生成切点表')
  const { cuts, totalSec } = planMulticam(angles, spans, minShotSec, starts)
  const timeline = cutsAsTimeline(cuts, angles)
  run.progress(total * 2 + 2, total * 2 + 3, '导出计划与互操作文件')
  const { plan, summary } = planExport(timeline)
  const interchangeText = exportInterchange(timeline, format, { title: text(input.title) || '多机位混剪', fps })
  const stamp = Date.now().toString(36)
  const interchange = await run.save(`multicam-${stamp}.${interchangeExtension(format)}`, Buffer.from(interchangeText, 'utf8'))
  const planFile = await run.save(`multicam-${stamp}.plan.json`, Buffer.from(JSON.stringify({ totalSec, starts: starts ?? [], cuts, plan, summary }, null, 2), 'utf8'))
  run.progress(total * 2 + 3, total * 2 + 3, '完成')
  return {
    format,
    fps,
    total_sec: Math.round(totalSec * 10) / 10,
    sync: sync === undefined
      ? null
      : sync.results.map((result, index) => ({ angle: index + 1, startSec: sync?.starts[index] ?? 0, ...result })),
    cuts: cuts.length,
    cut_table: cuts,
    plan_summary: summary,
    interchange,
    plan_file: planFile,
  }
}

/** 混剪工作台：多机位切点 + 导出计划 + OTIO/FCPXML/EDL。 */
export const editWorkbenchExecutor: ToolExecutor = {
  fields: [
    { key: 'angles', type: 'upload', accept: 'video', multiple: true, maxFiles: 8, label: { zh: '机位素材', en: 'Camera angles' }, hint: { zh: '按机位顺序上传；第一条为主机位，其余按音量自动对齐。', en: 'Upload in angle order; the first is the master and the rest align by audio.' } },
    { key: 'autoSync', type: 'switch', defaultValue: true, label: { zh: '按音频自动对齐机位', en: 'Auto-align angles by audio' }, hint: { zh: '用各机位音轨的包络互相关求偏移；没有音轨时自动跳过。', en: 'Cross-correlates each angle audio envelope; skipped when an angle has no audio.' } },
    { key: 'spans', type: 'textarea', label: { zh: '说话人区间（可选）', en: 'Speaker spans (optional)' }, placeholder: { zh: '每行：起-止 说话人\n0-8.5 1\n8.5-20 2', en: 'One per line: start-end speaker\n0-8.5 1\n8.5-20 2' }, hint: { zh: '说话人编号对应机位序号；不填则整条用第一个机位。', en: 'Speaker numbers map to angles; empty uses the first angle throughout.' } },
    { key: 'minShotSec', type: 'number', defaultValue: 0.8, min: 0.2, max: 5, step: 0.1, label: { zh: '最短片段（秒）', en: 'Min shot (s)' } },
    {
      key: 'format', type: 'select', defaultValue: 'otio', label: { zh: '导出格式', en: 'Export format' },
      options: [
        { value: 'otio', label: { zh: 'OTIO（时间轴 JSON）', en: 'OTIO (timeline JSON)' } },
        { value: 'fcpxml', label: { zh: 'FCPXML（Final Cut）', en: 'FCPXML (Final Cut)' } },
        { value: 'edl', label: { zh: 'EDL（CMX3600）', en: 'EDL (CMX3600)' } },
      ],
    },
    { key: 'fps', type: 'number', defaultValue: 30, min: 1, max: 120, step: 1, label: { zh: '帧率', en: 'FPS' }, hint: { zh: '时间码按该帧率换算。', en: 'Timecodes are computed at this rate.' } },
    { key: 'title', type: 'text', label: { zh: '工程标题', en: 'Project title' } },
  ],
  run: runEditWorkbench,
}
