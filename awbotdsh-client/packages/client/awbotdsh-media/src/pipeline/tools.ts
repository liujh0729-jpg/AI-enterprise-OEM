/**
 * 音视频加工工具集（MCP 可见）：把熔炼进来的纯算法以 Agent 工具形式暴露。
 *
 * 这些工具只做本地确定性计算，不调模型、不访问网络：
 *   - media_subtitle_align：用口播稿校正 ASR 字幕时间轴
 *   - media_srt_export：整理并导出 SRT（裁重叠、丢零长度、毫秒进位）
 *   - media_caption_layout：按显示宽度折行并排屏
 *   - media_caption_contrast：字幕配色可读性预检
 *   - media_beat_grid：对拍点序列拟合等距网格，给出 BPM/相位/帧号
 *   - media_keyframe_track：单调不过冲的关键帧曲线求值
 *   - media_palette_dither：像素风抖动阈值与最近调色板色
 *
 * 注册后经 /mcp 自动对 MCP Hub 可见（见 src/index.ts）。
 *
 * @module media/tools
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ParameterPropertySpec, ToolDefinition } from '@deepseek-ai/dsh-tools'
import { wrapCaption, layoutScreens } from './caption-layout.js'
import { checkLegibility, parseColor } from './caption-style.js'
import { correctSubtitle, parseSrt } from './subtitle-align.js'
import { toSrt } from './srt-export.js'
import { beatFrame, fitBeatGrid, gridAccepts, tempoAmbiguity } from './beat-grid.js'
import { monotone } from './keyframe-track.js'
import { ditherThreshold, nearestPaletteIndex, type DitherKind } from './pixel-dither.js'
import { listCaptionTemplates } from './caption-templates.js'
import { rankBoardHtml } from './rank-board.js'
import { planCommentStickers } from './sticker.js'
import { exportNle, fromAipddCutProject, type NleFormat } from '../tools/aipddcut/nle-export.js'
import type { Project } from '../tools/aipddcut/types.js'

const tool: typeof defineTool = defineTool

const output = {
  schema: { type: 'string' } as const,
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
} as const

/** 读取字符串参数并 trim。 */
function text(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  return typeof value === 'string' ? value.trim() : ''
}

/** 读取数字参数；非法时用默认值。 */
function number(args: Record<string, unknown>, key: string, fallback: number): number {
  const value = args[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 读取数字数组；非数字项被丢弃。 */
function numbers(args: Record<string, unknown>, key: string): number[] {
  const value = args[key]
  return Array.isArray(value) ? value.filter((item): item is number => typeof item === 'number' && Number.isFinite(item)) : []
}

const srtTime = (seconds: number): string => {
  const ms = Math.round(Math.max(0, seconds) * 1000)
  const pad = (v: number, n = 2): string => String(Math.floor(v)).padStart(n, '0')
  return `${pad(ms / 3_600_000)}:${pad((ms / 60_000) % 60)}:${pad((ms / 1000) % 60)},${pad(ms % 1000, 3)}`
}

/** 整型参数的公共声明。 */
const integer: ParameterPropertySpec = { type: 'integer' }

/**
 * 注册音视频加工工具。
 * @returns 工具定义数组，由 src/index.ts 逐个注册。
 */
export function mediaTools(): ToolDefinition[] {
  return [
    tool({
      name: 'media_subtitle_align',
      description: '用口播稿校正 ASR 字幕的时间轴：按编辑距离对齐稿件行与字幕 cue，检测「一行 cue 装了两行稿件」并切分，带歧义防护。'
        + ' Align ASR subtitles to a spoken script by edit distance, splitting cues that hold two script lines, with guards against wrong cuts. Returns the corrected SRT or says it kept the original.',
      parameters: {
        srt: { type: 'string', required: true, description: 'ASR 产出的 SRT 文本' },
        script: { type: 'string', required: true, description: '口播稿（一行一句）' },
        cutCues: { type: 'boolean', description: '是否允许切分 cue，默认 true' },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；同步实现由 defineTool 包装成拒绝
      async execute(rawArgs: Record<string, unknown>) {
        const srt = text(rawArgs, 'srt')
        const script = text(rawArgs, 'script')
        if (!srt || !script) throw new Error('请提供 srt 与 script')
        const corrected = correctSubtitle(srt, script, { cutCues: rawArgs.cutCues !== false })
        return corrected === null
          ? '字幕与稿件一致或对齐不可靠：保留原时间轴，未改动。'
          : `已校正 ${parseSrt(corrected).length} 条字幕：\n${corrected}`
      },
    }),
    tool({
      name: 'media_srt_export',
      description: '整理并导出 SRT：按时间排序、相邻重叠裁切、丢弃零长度 cue（带警告）、毫秒级进位安全。'
        + ' Tidy and export SRT: sort by time, clip overlapping neighbours, drop zero-length cues with warnings, carry-safe milliseconds.',
      parameters: {
        cues: {
          type: 'array',
          required: true,
          description: '字幕数组，每条 {start, end, text}（秒）',
          items: { type: 'object', additionalProperties: true },
        },
        tidy: { type: 'boolean', description: '是否裁切重叠，默认 true' },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；同步实现由 defineTool 包装成拒绝
      async execute(rawArgs: Record<string, unknown>) {
        const rows = Array.isArray(rawArgs.cues) ? rawArgs.cues : []
        const cues = rows.flatMap((row) => {
          if (typeof row !== 'object' || row === null) return []
          const item = row as Record<string, unknown>
          const start = Number(item.start)
          const end = Number(item.end)
          const body = typeof item.text === 'string' ? item.text : ''
          if (!Number.isFinite(start) || !Number.isFinite(end) || !body) return []
          return [{ start, end, text: body }]
        })
        if (cues.length === 0) throw new Error('没有有效字幕：每条都需要数值 start/end 与非空 text')
        const { srt, warnings } = toSrt(cues, { tidy: rawArgs.tidy !== false })
        const head = warnings.length ? `警告 ${warnings.length} 条：\n${warnings.join('\n')}\n\n` : ''
        return `${head}${srt}`
      },
    }),
    tool({
      name: 'media_caption_layout',
      description: '字幕排版：按显示宽度（全角 1 / 拉丁 0.55）折行、标点优先断行、避头尾，并可排成每屏最多 N 行的屏幕。'
        + ' Lay out captions by display width with punctuation-first wrapping, kinsoku line rules and optional multi-row screens.',
      parameters: {
        cues: {
          type: 'array',
          required: true,
          description: '字幕数组，每条 {text, start?, end?}',
          items: { type: 'object', additionalProperties: true },
        },
        maxWidth: { ...integer, description: '单行最大显示宽度，默认 42' },
        maxRows: { ...integer, description: '每屏最多行数，默认 2' },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；同步实现由 defineTool 包装成拒绝
      async execute(rawArgs: Record<string, unknown>) {
        const rows = Array.isArray(rawArgs.cues) ? rawArgs.cues : []
        const cues = rows.flatMap((row) => {
          if (typeof row !== 'object' || row === null) return []
          const item = row as Record<string, unknown>
          const body = typeof item.text === 'string' ? item.text : ''
          if (!body.trim()) return []
          return [{ text: body, startSec: Number(item.start ?? 0) || 0, endSec: Number(item.end ?? 0) || 0 }]
        })
        if (cues.length === 0) throw new Error('没有有效字幕文本')
        const maxWidth = Math.max(4, Math.round(number(rawArgs, 'maxWidth', 42)))
        const maxRows = Math.max(1, Math.round(number(rawArgs, 'maxRows', 2)))
        const screens = layoutScreens(cues, { maxWidth, maxRows })
        return screens.map((screen, index) => `#${index + 1} [${srtTime(screen.startSec)} → ${srtTime(screen.endSec)}]\n${screen.lines.join('\n')}`).join('\n\n')
          + `\n\n（${wrapCaption(cues[0]?.text ?? '', { maxWidth }).join(' | ')} 为第一句折行示例）`
      },
    }),
    tool({
      name: 'media_caption_contrast',
      description: '字幕配色可读性预检：按 WCAG 对比度判断文字与背景（含透明度混合）是否可读，并给出改色建议。'
        + ' Check caption colour legibility by WCAG contrast, blending translucent backgrounds over black, with advice.',
      parameters: {
        font: { type: 'string', required: true, description: '文字色，如 #FFFFFF 或 white' },
        outline: { type: 'string', required: true, description: '背景/描边色，支持 #RRGGBBAA' },
        minimum: { type: 'number', description: '最低对比度，默认 4.5' },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；同步实现由 defineTool 包装成拒绝
      async execute(rawArgs: Record<string, unknown>) {
        const check = checkLegibility(parseColor(text(rawArgs, 'font')), parseColor(text(rawArgs, 'outline')), number(rawArgs, 'minimum', 4.5))
        return `对比度 ${check.ratio}：${check.readable ? '可读' : '不可读'}。${check.advice}`
      },
    }),
    tool({
      name: 'media_beat_grid',
      description: '对拍点时刻（秒）做最小二乘等距网格拟合，返回 BPM、首拍相位、最大残差、半倍/双倍歧义与给定时间的帧号。'
        + ' Fit an evenly spaced beat grid to beat times by least squares; returns BPM, phase, residuals, tempo ambiguity and frame indices.',
      parameters: {
        beats: { type: 'array', required: true, description: '拍点时刻（秒），升序或乱序均可', items: { type: 'number' } },
        fps: { ...integer, description: '成片帧率，默认 30' },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；同步实现由 defineTool 包装成拒绝
      async execute(rawArgs: Record<string, unknown>) {
        const beats = numbers(rawArgs, 'beats')
        const grid = fitBeatGrid(beats)
        if (grid === null) throw new Error('拍点不足或无效：至少需要两个不同时刻')
        const fps = Math.max(1, Math.round(number(rawArgs, 'fps', 30)))
        const ambiguity = tempoAmbiguity(grid, beats)
        const beatsFrames = [0, 1, 2, 3].map(n => `第 ${n} 拍 = 帧 ${beatFrame(grid, n, fps)}`).join('，')
        return [
          `BPM ${grid.bpm.toFixed(2)}，每拍 ${grid.periodSec.toFixed(4)} 秒，首拍 ${grid.phaseSec.toFixed(4)} 秒`,
          `最大残差 ${grid.maxResidualMs.toFixed(1)} ms，异常拍 ${grid.outlierCount} 个，验收${gridAccepts(grid, fps) ? '通过' : '未通过'}`,
          ambiguity ?? '未发现半倍/双倍歧义',
          beatsFrames,
        ].join('\n')
      },
    }),
    tool({
      name: 'media_keyframe_track',
      description: '由关键帧生成单调不过冲的插值曲线（Fritsch–Carlson），返回在给定时间点上的取值。'
        + ' Build a monotone (overshoot-free) interpolated curve from keyframes and sample it at given times.',
      parameters: {
        keys: {
          type: 'array',
          required: true,
          description: '关键帧数组 [[时间, 值], ...]',
          items: { type: 'array', items: { type: 'number' } },
        },
        at: { type: 'array', description: '要采样的时间点；省略时采样每个关键帧', items: { type: 'number' } },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；同步实现由 defineTool 包装成拒绝
      async execute(rawArgs: Record<string, unknown>) {
        const rows = Array.isArray(rawArgs.keys) ? rawArgs.keys : []
        const keys = rows.flatMap((row) => {
          if (!Array.isArray(row) || row.length < 2) return []
          const t: unknown = row[0]
          const v: unknown = row[1]
          return typeof t === 'number' && typeof v === 'number' ? [[t, v] as const] : []
        })
        if (keys.length === 0) throw new Error('关键帧无效：每帧需要 [时间, 数值]')
        const curve = monotone(keys)
        const times = numbers(rawArgs, 'at')
        const points = times.length > 0 ? times : keys.map(key => key[0])
        return points.map(t => `t=${t} → ${curve(t).toFixed(4)}`).join('\n')
      },
    }),
    tool({
      name: 'media_palette_dither',
      description: '像素风：给出某像素坐标的抖动阈值，或把颜色映射到最近调色板色（Oklab 感知距离）。'
        + ' Pixel-art helper: the dither threshold at a pixel, or the nearest palette colour by Oklab distance.',
      parameters: {
        x: { ...integer, description: '像素 x' },
        y: { ...integer, description: '像素 y' },
        kind: { type: 'string', enum: ['bayer4', 'bayer8', 'ign'], description: '抖动种类，默认 bayer4' },
        color: { type: 'string', description: '要映射的颜色 #RRGGBB；给出时返回最近调色板下标' },
        palette: { type: 'array', description: '调色板（#RRGGBB 字符串数组）', items: { type: 'string' } },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；同步实现由 defineTool 包装成拒绝
      async execute(rawArgs: Record<string, unknown>) {
        const x = Math.round(number(rawArgs, 'x', 0))
        const y = Math.round(number(rawArgs, 'y', 0))
        const kind = (['bayer4', 'bayer8', 'ign'].includes(text(rawArgs, 'kind')) ? text(rawArgs, 'kind') : 'bayer4') as DitherKind
        const color = text(rawArgs, 'color')
        const paletteRows = Array.isArray(rawArgs.palette) ? rawArgs.palette : []
        if (color) {
          const palette = paletteRows.flatMap((row) => {
            const hex = typeof row === 'string' ? /^#?([0-9a-f]{6})$/iu.exec(row.trim()) : null
            return hex?.[1] ? [Number.parseInt(hex[1], 16)] : []
          })
          if (palette.length === 0) throw new Error('调色板为空：请给 palette 传 #RRGGBB 数组')
          const target = /^#?([0-9a-f]{6})$/iu.exec(color)
          if (!target?.[1]) throw new Error('颜色格式应为 #RRGGBB')
          const index = nearestPaletteIndex(Number.parseInt(target[1], 16), palette)
          return `#${(palette[index] ?? 0).toString(16).padStart(6, '0')}（调色板第 ${index} 色）`
        }
        return `像素 (${x}, ${y}) 的 ${kind} 抖动阈值：${ditherThreshold(x, y, kind).toFixed(4)}`
      },
    }),
    tool({
      name: 'media_caption_templates',
      description: '列出可用的字幕动效模板（id、中英文名、排版参数摘要），字幕工具可用 template 参数引用。'
        + ' List the available caption motion templates with their ids and layout summary.',
      parameters: {},
      output,
      // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；同步实现由 defineTool 包装成拒绝
      async execute() {
        return listCaptionTemplates()
          .map(template => `- ${template.id}｜${template.name.zh} / ${template.name.en}：${template.description.zh}（每行约 ${String(template.captionLayout.sourceLimit)} 字，${template.captionLayout.pagingMode}）`)
          .join('\n')
      },
    }),
    tool({
      name: 'media_nle_export',
      description: '把 AIPDDCut 项目 JSON 导出成其他剪辑软件可导入的工程：premiere_xml（Premiere 等）、fcpxml（Final Cut Pro 7 风格 xmeml）、edl（CMX3600）。'
        + ' Export a AIPDDCut project JSON to an importable NLE project: premiere_xml, fcpxml or edl.',
      parameters: {
        project: { type: 'object', required: true, additionalProperties: true, description: 'AIPDDCut 项目 JSON（含 width/height/fps/items）' },
        format: { type: 'string', enum: ['premiere_xml', 'fcpxml', 'edl'], description: '导出格式，默认 premiere_xml' },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；同步实现由 defineTool 包装成拒绝
      async execute(rawArgs: Record<string, unknown>) {
        const project = rawArgs.project
        if (project === null || typeof project !== 'object' || Array.isArray(project)) throw new Error('project 必须是 AIPDDCut 项目对象')
        const format = (['premiere_xml', 'fcpxml', 'edl'].includes(text(rawArgs, 'format')) ? text(rawArgs, 'format') : 'premiere_xml') as NleFormat
        const timeline = fromAipddCutProject(project as unknown as Project)
        const content = exportNle(timeline, format)
        return `已导出 ${format}（${timeline.tracks.length} 轨，${timeline.width}x${timeline.height} @ ${String(timeline.fps)}fps）：\n${content}`
      },
    }),
    tool({
      name: 'media_rank_board',
      description: '生成排名榜/对比榜的 HTML（竖屏、横屏或方图），逐项入场；适合 S/A/B/C 分级。'
        + ' Build a ranking board HTML in portrait, landscape or square with staggered entrances.',
      parameters: {
        title: { type: 'string', required: true, description: '榜单标题' },
        items: {
          type: 'array',
          required: true,
          description: '条目数组，每条 {label, tier, note?}',
          items: { type: 'object', additionalProperties: true },
        },
        format: { type: 'string', enum: ['portrait', 'landscape', 'square'], description: '画幅，默认 portrait' },
        accent: { type: 'string', description: '强调色，如 #FF7A45' },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；同步实现由 defineTool 包装成拒绝
      async execute(rawArgs: Record<string, unknown>) {
        const title = text(rawArgs, 'title')
        if (!title) throw new Error('请提供标题 title')
        const rows = Array.isArray(rawArgs.items) ? rawArgs.items : []
        const items = rows.flatMap((row) => {
          if (typeof row !== 'object' || row === null) return []
          const item = row as Record<string, unknown>
          const label = typeof item.label === 'string' ? item.label.trim() : ''
          if (!label) return []
          const tier = typeof item.tier === 'string' && item.tier.trim() ? item.tier.trim() : 'C'
          const note = typeof item.note === 'string' && item.note.trim() ? item.note.trim() : undefined
          return [{ label, tier, ...(note ? { note } : {}) }]
        })
        if (items.length === 0) throw new Error('items 至少需要一条带 label 的条目')
        const format = text(rawArgs, 'format')
        const canvas = format === 'landscape' ? { width: 1920, height: 1080 } : format === 'square' ? { width: 1080, height: 1080 } : { width: 1080, height: 1920 }
        const accent = text(rawArgs, 'accent')
        return rankBoardHtml({ title, items: items.slice(0, 12), ...canvas, ...(accent ? { accent } : {}) })
      },
    }),
    tool({
      name: 'media_sticker_plan',
      description: '规划评论贴纸轮播：错峰出现、左右交替、点赞越多越大、同屏超出时最早的让位。返回每条的起止时间与缩放。'
        + ' Plan a comment-sticker carousel: staggered entrances, alternating lanes, size from likes, oldest displaced when full.',
      parameters: {
        comments: {
          type: 'array',
          required: true,
          description: '评论数组，每条 {text, likes?, author?}',
          items: { type: 'object', additionalProperties: true },
        },
        staggerSec: { type: 'number', description: '逐条间隔秒数，默认 0.8' },
        maxVisible: { ...integer, description: '同屏最多几条，默认 4' },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- execute 契约要求返回 Promise；同步实现由 defineTool 包装成拒绝
      async execute(rawArgs: Record<string, unknown>) {
        const rows = Array.isArray(rawArgs.comments) ? rawArgs.comments : []
        const comments = rows.flatMap((row) => {
          if (typeof row !== 'object' || row === null) return []
          const item = row as Record<string, unknown>
          const body = typeof item.text === 'string' ? item.text.trim() : ''
          if (!body) return []
          const likes = typeof item.likes === 'number' && Number.isFinite(item.likes) ? item.likes : 0
          const author = typeof item.author === 'string' && item.author.trim() ? item.author.trim() : undefined
          return [{ text: body, likes, ...(author ? { author } : {}) }]
        })
        if (comments.length === 0) throw new Error('comments 至少需要一条带 text 的评论')
        const plan = planCommentStickers(comments, {
          staggerSec: number(rawArgs, 'staggerSec', 0.8),
          maxVisible: Math.round(number(rawArgs, 'maxVisible', 4)),
        })
        return plan.map(item => `${String(item.index + 1).padStart(2, '0')} ${item.enterSec.toFixed(1)}–${item.exitSec.toFixed(1)}s 轨道${item.lane === 0 ? '左' : '右'} 缩放${item.scale.toFixed(2)}  ♥${String(item.likes)}  ${item.author}：${item.text}`).join('\n')
      },
    }),
  ]
}
