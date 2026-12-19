import type { ToolExecutor } from '../fields.js'
import type { ToolFile, ToolRun } from '../run.js'
import { atempoFactors } from './silence-cut.js'
import { count, oneOf, text, uploads } from './shared.js'
import { mediaProfile, mediaProfileIds, profileIssues } from '../../pipeline/media-profile.js'
import { CRT_PRESETS, crtFilter, type CrtPreset } from '../../pipeline/crt-effect.js'
import { rotationFilter } from '../../pipeline/orientation.js'

/** 统一的重编码参数：每段一致才能无损 concat。 */
const ENCODE_ARGS: readonly string[] = [
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '160k',
]

/** 操作模式的合法取值。 */
const MODES = ['cut', 'speed', 'concat'] as const

/** 可解析的用户区间：「mm:ss」「hh:mm:ss」或纯秒数。 */
export function parseTimePoint(value: string): number | null {
  const raw = value.trim()
  if (!raw) return null
  const parts = raw.split(':')
  if (parts.length > 3 || parts.some(part => part === '' || !/^\d+(?:\.\d+)?$/u.test(part))) return null
  return parts.reduce((sum, part) => sum * 60 + Number(part), 0)
}

/**
 * 规整裁剪区间：起点缺省为 0，终点缺省为总时长；越界夹取，空区间返回 null。
 * @param start - 用户起点（秒或时间串），可为空。
 * @param end - 用户终点，可为空。
 * @param total - 总时长（秒）。
 */
export function cutWindow(start: string, end: string, total: number): { start: number; end: number } | null {
  const from = start.trim() ? parseTimePoint(start) : 0
  const to = end.trim() ? parseTimePoint(end) : total
  if (from === null || to === null) throw new Error(`时间格式无效：${from === null ? start : end}（示例 00:01:30 或 90）`)
  const limit = total > 0 ? total : Math.max(from, to)
  const s = Math.min(Math.max(0, from), limit)
  const e = Math.min(Math.max(0, to), limit)
  if (e - s < 0.1) return null
  return { start: s, end: e }
}

/** concat 清单：正斜杠 + 转义单引号，兼容 Windows 盘符。 */
export function concatList(paths: readonly string[]): string {
  return paths.map(path => `file '${path.split('\\').join('/').replace(/'/g, "'\\''")}'`).join('\n') + '\n'
}

/** 可选的 CRT 后期预设 id（空串表示不加效果）。 */
const CRT_IDS = ['vhs', 'crt', 'subtle'] as const
type CrtId = (typeof CRT_IDS)[number]

/** 读取 CRT 预设字段：未知或留空时返回 undefined，即不加效果。 */
function crtPresetOf(value: unknown): CrtPreset | undefined {
  const id = text(value)
  return (CRT_IDS as readonly string[]).includes(id) ? CRT_PRESETS[id as CrtId] : undefined
}

/**
 * 合并现有视频滤镜与 CRT 后期滤镜：基础滤镜保持原顺序，CRT 串追加在最后。
 * @param base - 现有滤镜（如 setpts 变速）。
 * @param crt - crtFilter 生成的滤镜串；空串表示不加效果。
 * @returns 供 `-vf` 以逗号连接的滤镜列表；两者都为空时返回空数组。
 */
export function combineFilters(base: readonly string[], crt: string): string[] {
  const filters = base.filter(part => part.trim() !== '')
  const post = crt.trim()
  if (post) filters.push(post)
  return filters
}

/**
 * 从宽高判断是否需要转正：竖拍视频存在旋转元数据时，ffprobe 常报横宽高。
 * 这是不依赖模型的保守判定：横倒（宽 > 高）且用户要求竖屏时旋转 90 度。
 * @param width - 探测宽。
 * @param height - 探测高。
 * @param target - 目标画幅：portrait 转成 9:16，landscape 转成 16:9，auto 不旋转。
 * @returns 旋转角度。
 */
export function rotationFor(width: number, height: number, target: 'auto' | 'portrait' | 'landscape'): 0 | 90 | 270 {
  if (!(width > 0) || !(height > 0)) return 0
  const isLandscape = width >= height
  if (target === 'portrait' && isLandscape) return 90
  if (target === 'landscape' && !isLandscape) return 270
  return 0
}

async function encodeSpan(run: ToolRun, input: {
  source: string
  start: number
  end: number
  speed: number
  target: string
  label: string
  crtPreset?: CrtPreset
  rotate?: 0 | 90 | 180 | 270
}): Promise<void> {
  const args = ['-y', '-ss', input.start.toFixed(3), '-t', (input.end - input.start).toFixed(3), '-i', input.source]
  const filters: string[] = []
  // 旋转最先做：之后的所有滤镜（变速、后期）都在转正后的画面上进行。
  const rotation = rotationFilter(input.rotate ?? 0)
  if (rotation) filters.push(rotation)
  if (input.speed > 1.0001) filters.push(`setpts=(PTS-STARTPTS)/${input.speed.toFixed(4)}`)
  // CRT 后期排在变速之后：先改时间轴，再对成片做扫描线/噪点/暗角。
  const vf = combineFilters(filters, input.crtPreset === undefined ? '' : crtFilter(input.crtPreset))
  if (vf.length > 0) args.push('-vf', vf.join(','))
  if (input.speed > 1.0001) {
    args.push('-af', `asetpts=PTS-STARTPTS,${atempoFactors(input.speed).map(value => `atempo=${value}`).join(',')}`)
  }
  args.push(...ENCODE_ARGS, '-avoid_negative_ts', 'make_zero', input.target)
  await run.ffmpeg(args, input.label)
}

/**
 * 按目标平台校验成片：时长超限直接报错，其余问题作为提示返回。
 * @param platform - 平台 id；空串表示不校验。
 * @param facts - 成片时长（秒）与文件大小（MB）。
 * @returns 需要提醒的问题；时长超限时抛出。
 */
export function checkPlatform(platform: string, facts: { durationSec: number; sizeMb: number }): string[] {
  if (!platform.trim()) return []
  const profile = mediaProfile(platform)
  const issues = profileIssues(profile, facts)
  const blocking = issues.filter(issue => issue.includes('时长'))
  if (blocking.length > 0) throw new Error(`${blocking.join('；')}。请缩短区间、降低倍速或换成更短的片段`)
  return issues
}

async function runTrimmer(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const videos = uploads(input.videos)
  if (videos.length === 0) throw new Error('请至少上传一个视频')
  const mode = oneOf(input.mode, MODES, 'cut')
  const start = text(input.start)
  const end = text(input.end)
  const speed = count(input.speed, 1, 1, 4)
  const platform = text(input.platform)
  const crtPreset = crtPresetOf(input.crt)
  const upright = oneOf(input.upright, ['auto', 'portrait', 'landscape'] as const, 'auto')
  const stamp = Date.now().toString(36)
  const results: Array<Record<string, unknown>> = []
  for (const [index, video] of videos.entries()) {
    run.progress(index, videos.length, `处理第 ${index + 1}/${videos.length} 个视频`)
    const info = await run.probeStrict(video.relative)
    const source = run.absolute(video.relative)
    if (mode === 'concat') {
      // 拼接模式在循环后统一重编码再相连，这里只探测时长供汇报。
      results.push({ video: video.name, durationSec: info.durationSec })
      continue
    }
    const window = cutWindow(start, end, info.durationSec)
    if (window === null) {
      run.log(`区间为空或过短，已跳过：${video.name}`)
      results.push({ video: video.name, message: '区间为空或过短，已跳过' })
      continue
    }
    const target = await run.asset(`${mode}-${stamp}-${index}.mp4`)
    const rotate = rotationFor(info.width, info.height, upright)
    if (rotate !== 0) run.log(`检测到横倒画面（${info.width}x${info.height}），将旋转 ${rotate} 度转正：${video.name}`)
    await encodeSpan(run, {
      source,
      start: window.start,
      end: window.end,
      speed: mode === 'speed' ? speed : 1,
      target: target.path,
      label: `${mode === 'speed' ? `变速 ${speed}x` : '裁剪'}：${video.name}`,
      ...(crtPreset === undefined ? {} : { crtPreset }),
      rotate,
    })
    const output = await run.probe(target.relative)
    // 指定了目标平台时按平台规格校验：时长超限报错，其余提醒写进结果。
    const sizeMb = (target.bytes ?? 0) / (1024 * 1024)
    const platformNotes = checkPlatform(platform, { durationSec: output.durationSec, sizeMb })
    for (const note of platformNotes) run.log(note)
    results.push({
      video: video.name,
      source_duration: round(info.durationSec),
      output_duration: round(output.durationSec),
      start: round(window.start),
      end: round(window.end),
      speed,
      ...(platform ? { platform, platform_notes: platformNotes } : {}),
      video_url: target.url,
      video_relative: target.relative,
    })
  }
  if (mode === 'concat') {
    const parts: string[] = []
    for (const [index, video] of videos.entries()) {
      const info = await run.probeStrict(video.relative)
      const target = await run.asset(`concat-part-${stamp}-${index}.mp4`)
      await encodeSpan(run, { source: run.absolute(video.relative), start: 0, end: info.durationSec, speed: 1, target: target.path, label: `重编码第 ${index + 1}/${videos.length} 段`, ...(crtPreset === undefined ? {} : { crtPreset }), rotate: rotationFor(info.width, info.height, upright) })
      parts.push(target.path)
    }
    const listFile: ToolFile = await run.save(`concat-${stamp}.txt`, Buffer.from(concatList(parts), 'utf8'))
    const final = await run.asset(`concat-${stamp}.mp4`)
    await run.ffmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', listFile.path, '-c', 'copy', '-movflags', '+faststart', final.path], '拼接视频')
    const output = await run.probe(final.relative)
    const platformNotes = checkPlatform(platform, { durationSec: output.durationSec, sizeMb: (final.bytes ?? 0) / (1024 * 1024) })
    for (const note of platformNotes) run.log(note)
    results.push({ mode: 'concat', segments: parts.length, output_duration: round(output.durationSec), ...(platform ? { platform, platform_notes: platformNotes } : {}), video_url: final.url, video_relative: final.relative })
  }
  run.progress(videos.length, videos.length, '完成')
  return { mode, count: results.length, results }
}

function round(value: number, digits = 2): number {
  return Math.round(value * 10 ** digits) / 10 ** digits
}

/** 视频裁剪/变速/拼接：纯本机 ffmpeg。 */
export const videoTrimmerExecutor: ToolExecutor = {
  fields: [
    {
      key: 'videos',
      type: 'upload',
      accept: 'video',
      multiple: true,
      maxFiles: 20,
      label: { zh: '视频', en: 'Videos' },
      hint: { zh: '裁剪/变速逐条处理；拼接按顺序合成一条。', en: 'Cut/speed runs per video; concat joins them in order.' },
    },
    {
      key: 'mode',
      type: 'select',
      defaultValue: 'cut',
      label: { zh: '操作', en: 'Action' },
      options: [
        { value: 'cut', label: { zh: '裁剪区间', en: 'Cut' } },
        { value: 'speed', label: { zh: '变速', en: 'Speed' } },
        { value: 'concat', label: { zh: '顺序拼接', en: 'Concat' } },
      ],
    },
    {
      key: 'start',
      type: 'text',
      label: { zh: '起点（可空，如 00:01:30 或 90）', en: 'Start (optional, 00:01:30 or 90)' },
      when: { key: 'mode', in: ['cut', 'speed'] },
    },
    {
      key: 'end',
      type: 'text',
      label: { zh: '终点（可空，留空到结尾）', en: 'End (optional)' },
      when: { key: 'mode', in: ['cut', 'speed'] },
    },
    {
      key: 'speed',
      type: 'number',
      defaultValue: 1,
      min: 1,
      max: 4,
      step: 0.1,
      label: { zh: '倍速', en: 'Speed' },
      hint: { zh: '1-4 倍；大于 1 时画面与声音同步加速。', en: '1-4x; above 1 speeds picture and sound together.' },
      when: { key: 'mode', equals: 'speed' },
    },
    {
      key: 'platform',
      type: 'select',
      label: { zh: '目标平台（可选）', en: 'Target platform (optional)' },
      hint: { zh: '选定时按该平台的时长/大小上限校验成片。', en: 'When set, the output is checked against that platform\'s limits.' },
      options: mediaProfileIds().map(id => ({ value: id, label: { zh: mediaProfile(id).name, en: mediaProfile(id).name } })),
    },
    {
      key: 'crt',
      type: 'select',
      defaultValue: '',
      label: { zh: '复古后期（可选）', en: 'Retro post (optional)' },
      hint: {
        zh: '给成片加 CRT/录像带质感：扫描线、噪点、暗角、色偏等。留空不加效果。',
        en: 'Adds a CRT/VHS look to the output: scanlines, noise, vignette, color shift. Leave empty for none.',
      },
      options: [
        { value: '', label: { zh: '不加效果', en: 'None' } },
        { value: 'vhs', label: { zh: 'VHS 录像带', en: 'VHS tape' } },
        { value: 'crt', label: { zh: 'CRT 显示器', en: 'CRT monitor' } },
        { value: 'subtle', label: { zh: '轻微做旧', en: 'Subtle' } },
      ],
    },
    {
      key: 'upright',
      type: 'select',
      defaultValue: 'auto',
      label: { zh: '画面转正', en: 'Upright' },
      hint: {
        zh: '手机竖拍视频有时被识别成横倒：选竖屏会旋转 90 度转正。自动=不旋转。',
        en: 'Phone footage is sometimes read as sideways: choose portrait to rotate it upright. Auto = no rotation.',
      },
      options: [
        { value: 'auto', label: { zh: '自动（不旋转）', en: 'Auto (no rotation)' } },
        { value: 'portrait', label: { zh: '转成竖屏 9:16', en: 'To portrait 9:16' } },
        { value: 'landscape', label: { zh: '转成横屏 16:9', en: 'To landscape 16:9' } },
      ],
    },
  ],
  run: runTrimmer,
}
