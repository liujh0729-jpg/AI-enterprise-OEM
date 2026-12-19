/**
 * 字幕动效模板库：模板声明排版参数与动效，执行器按模板覆盖字号、行宽与动效帧数。
 *
 * 模板设计参考 AutoClip（MIT）templates-catalog 的 template.yaml 与共享 SDK
 * 的 slots / caption_layout 思路，独立实现；不复制上游 CSS/JS。
 */

/** 分页方式：按短语还是按整句。 */
export type PagingMode = 'phrase' | 'sentence'

/** 模板排版参数。 */
export interface CaptionLayoutSpec {
  /** 字号占画面高度的比例（0-1），按画布换算成像素。 */
  readonly fontScale: number
  /** 左右内距占画面宽度的比例。 */
  readonly insetScale: number
  /** 单行最多显示的源字符数。 */
  readonly sourceLimit: number
  readonly pagingMode: PagingMode
  /** 双语时按 cue 对齐还是按行对齐。 */
  readonly bilingualAlign: 'per_cue' | 'per_line'
  readonly keepPunctuation: boolean
  readonly stripSpeakerPrefix: boolean
}

/** 模板动效预设。 */
export type MotionKind = 'fade' | 'pop' | 'slide-up' | 'slam' | 'type-on' | 'none'

/** 模板定义。 */
export interface CaptionTemplate {
  readonly id: string
  readonly name: { readonly zh: string; readonly en: string }
  readonly description: { readonly zh: string; readonly en: string }
  readonly captionLayout: CaptionLayoutSpec
  readonly motion: {
    readonly enter: MotionKind
    readonly emphasis: MotionKind
    readonly exit: MotionKind
    /** 入场时长（秒），按 fps 换成帧数。 */
    readonly enterSec: number
    /** 强调词放大倍数（1 表示不放大）。 */
    readonly emphasisScale: number
  }
}

/** 内置模板；第一个是默认模板，参数与原执行器默认值一致（42 宽、无强调放大）。 */
const TEMPLATES: readonly CaptionTemplate[] = [
  {
    id: 'classic',
    name: { zh: '经典白字', en: 'Classic' },
    description: { zh: '白字黑边，稳定不抢戏，适合口播与讲解。', en: 'White text with a dark edge; calm and readable.' },
    captionLayout: { fontScale: 0.026, insetScale: 0.06, sourceLimit: 42, pagingMode: 'sentence', bilingualAlign: 'per_cue', keepPunctuation: true, stripSpeakerPrefix: false },
    motion: { enter: 'fade', emphasis: 'none', exit: 'fade', enterSec: 0.15, emphasisScale: 1 },
  },
  {
    id: 'word-pop',
    name: { zh: '逐字弹出', en: 'Word pop' },
    description: { zh: '每个词逐个弹出，节奏感强，适合短视频。', en: 'Words pop in one by one for a punchy short-form feel.' },
    captionLayout: { fontScale: 0.034, insetScale: 0.07, sourceLimit: 18, pagingMode: 'phrase', bilingualAlign: 'per_line', keepPunctuation: false, stripSpeakerPrefix: true },
    motion: { enter: 'pop', emphasis: 'pop', exit: 'none', enterSec: 0.12, emphasisScale: 1.15 },
  },
  {
    id: 'keyword-slam',
    name: { zh: '关键词重锤', en: 'Keyword slam' },
    description: { zh: '关键词放大重锤强调，适合金句与观点输出。', en: 'Key words slam in larger for quotable lines.' },
    captionLayout: { fontScale: 0.038, insetScale: 0.08, sourceLimit: 16, pagingMode: 'phrase', bilingualAlign: 'per_line', keepPunctuation: false, stripSpeakerPrefix: true },
    motion: { enter: 'slam', emphasis: 'slam', exit: 'fade', enterSec: 0.1, emphasisScale: 1.3 },
  },
  {
    id: 'bilingual-stack',
    name: { zh: '双语上下排', en: 'Bilingual stack' },
    description: { zh: '原文上、译文下，逐 cue 对齐，适合出海内容。', en: 'Source above translation, aligned per cue, for cross-border content.' },
    captionLayout: { fontScale: 0.024, insetScale: 0.06, sourceLimit: 30, pagingMode: 'sentence', bilingualAlign: 'per_cue', keepPunctuation: true, stripSpeakerPrefix: false },
    motion: { enter: 'slide-up', emphasis: 'none', exit: 'fade', enterSec: 0.18, emphasisScale: 1 },
  },
  {
    id: 'progress-pill',
    name: { zh: '进度胶囊', en: 'Progress pill' },
    description: { zh: '底部胶囊底板配进度条，信息密度高。', en: 'A bottom pill with a progress bar for dense information.' },
    captionLayout: { fontScale: 0.028, insetScale: 0.1, sourceLimit: 24, pagingMode: 'phrase', bilingualAlign: 'per_line', keepPunctuation: false, stripSpeakerPrefix: true },
    motion: { enter: 'slide-up', emphasis: 'none', exit: 'slide-up', enterSec: 0.15, emphasisScale: 1 },
  },
  {
    id: 'typewriter',
    name: { zh: '打字机', en: 'Typewriter' },
    description: { zh: '逐字打出，适合叙述与知识类。', en: 'Types out character by character for narration and explainers.' },
    captionLayout: { fontScale: 0.026, insetScale: 0.06, sourceLimit: 32, pagingMode: 'sentence', bilingualAlign: 'per_cue', keepPunctuation: true, stripSpeakerPrefix: false },
    motion: { enter: 'type-on', emphasis: 'none', exit: 'fade', enterSec: 0.3, emphasisScale: 1 },
  },
  {
    id: 'hook-card',
    name: { zh: '开场钩子', en: 'Hook card' },
    description: { zh: '前几秒的大字钩子，适合短视频开头。', en: 'A big opening hook for the first seconds of a short.' },
    captionLayout: { fontScale: 0.05, insetScale: 0.08, sourceLimit: 12, pagingMode: 'phrase', bilingualAlign: 'per_line', keepPunctuation: true, stripSpeakerPrefix: true },
    motion: { enter: 'slam', emphasis: 'pop', exit: 'fade', enterSec: 0.12, emphasisScale: 1.2 },
  },
  {
    id: 'karaoke-glow',
    name: { zh: '卡拉OK发光', en: 'Karaoke glow' },
    description: { zh: '当前字高亮发光，适合口播与歌词。', en: 'The active word glows, for talking heads and lyrics.' },
    captionLayout: { fontScale: 0.032, insetScale: 0.07, sourceLimit: 20, pagingMode: 'phrase', bilingualAlign: 'per_line', keepPunctuation: false, stripSpeakerPrefix: true },
    motion: { enter: 'fade', emphasis: 'pop', exit: 'none', enterSec: 0.1, emphasisScale: 1.12 },
  },
  {
    id: 'lower-third',
    name: { zh: '下三分之一', en: 'Lower third' },
    description: { zh: '左下角名牌样式，适合采访与讲解。', en: 'A name-plate in the lower third for interviews and explainers.' },
    captionLayout: { fontScale: 0.024, insetScale: 0.05, sourceLimit: 36, pagingMode: 'sentence', bilingualAlign: 'per_cue', keepPunctuation: true, stripSpeakerPrefix: true },
    motion: { enter: 'slide-up', emphasis: 'none', exit: 'slide-up', enterSec: 0.2, emphasisScale: 1 },
  },
  {
    id: 'news-ticker',
    name: { zh: '新闻跑马灯', en: 'News ticker' },
    description: { zh: '紧凑小字横排，适合信息密集的资讯。', en: 'Compact small text for information-dense news content.' },
    captionLayout: { fontScale: 0.02, insetScale: 0.04, sourceLimit: 48, pagingMode: 'sentence', bilingualAlign: 'per_line', keepPunctuation: true, stripSpeakerPrefix: false },
    motion: { enter: 'slide-up', emphasis: 'none', exit: 'slide-up', enterSec: 0.12, emphasisScale: 1 },
  },
  {
    id: 'minimal-serif',
    name: { zh: '衬线极简', en: 'Minimal serif' },
    description: { zh: '大留白衬线文字，适合纪录片与故事。', en: 'Spacious serif type for documentaries and stories.' },
    captionLayout: { fontScale: 0.028, insetScale: 0.1, sourceLimit: 28, pagingMode: 'sentence', bilingualAlign: 'per_cue', keepPunctuation: true, stripSpeakerPrefix: false },
    motion: { enter: 'fade', emphasis: 'none', exit: 'fade', enterSec: 0.25, emphasisScale: 1 },
  },
  {
    id: 'bounce-words',
    name: { zh: '弹跳词', en: 'Bounce words' },
    description: { zh: '每个词弹性落地，活泼适合娱乐内容。', en: 'Each word lands with a spring; playful for entertainment.' },
    captionLayout: { fontScale: 0.036, insetScale: 0.07, sourceLimit: 16, pagingMode: 'phrase', bilingualAlign: 'per_line', keepPunctuation: false, stripSpeakerPrefix: true },
    motion: { enter: 'pop', emphasis: 'pop', exit: 'none', enterSec: 0.08, emphasisScale: 1.18 },
  },
  {
    id: 'outline-bold',
    name: { zh: '粗描边大字', en: 'Bold outline' },
    description: { zh: '粗描边高对比大字，适合激烈与游戏内容。', en: 'Heavy outline and high contrast for intense or gaming content.' },
    captionLayout: { fontScale: 0.042, insetScale: 0.06, sourceLimit: 14, pagingMode: 'phrase', bilingualAlign: 'per_line', keepPunctuation: false, stripSpeakerPrefix: true },
    motion: { enter: 'slam', emphasis: 'slam', exit: 'none', enterSec: 0.08, emphasisScale: 1.22 },
  },
]

/** 默认模板 id。 */
export const DEFAULT_TEMPLATE_ID = 'classic'

/** 列出全部模板。 */
export function listCaptionTemplates(): readonly CaptionTemplate[] {
  return TEMPLATES
}

/**
 * 按 id 取模板。
 * @param id - 模板 id；空串返回默认模板。
 * @returns 模板；未知 id 明确报错并列出可用项。
 */
export function captionTemplate(id: string): CaptionTemplate {
  const key = id.trim()
  if (!key) {
    const first = TEMPLATES[0]
    if (first === undefined) throw new Error('字幕模板库为空')
    return first
  }
  const found = TEMPLATES.find(template => template.id === key)
  if (found === undefined) throw new Error(`未知字幕模板「${id}」：可用模板为 ${TEMPLATES.map(template => template.id).join(' / ')}`)
  return found
}

/** 解析后的实际排版像素值。 */
export interface ResolvedLayout {
  readonly fontPx: number
  readonly insetPx: number
  readonly maxWidth: number
  readonly maxRows: number
}

/**
 * 按画布把模板换算成实际像素。
 * @param template - 模板。
 * @param canvas - 画面尺寸。
 * @returns 字号、内距、单行最大全角宽度与每屏行数。
 */
export function resolveTemplateLayout(template: CaptionTemplate, canvas: { width: number; height: number }): ResolvedLayout {
  const width = Number.isFinite(canvas.width) && canvas.width > 0 ? canvas.width : 1080
  const height = Number.isFinite(canvas.height) && canvas.height > 0 ? canvas.height : 1920
  const fontPx = Math.max(16, Math.round(height * template.captionLayout.fontScale))
  const insetPx = Math.round(width * template.captionLayout.insetScale)
  // 可用宽度（全角格数）：(画宽 - 两侧内距) / 字号。与现有 42 宽默认值同一折算口径。
  const maxWidth = Math.max(8, Math.floor((width - insetPx * 2) / Math.max(1, fontPx)))
  return { fontPx, insetPx, maxWidth: Math.min(maxWidth, template.captionLayout.sourceLimit + 12), maxRows: template.captionLayout.bilingualAlign === 'per_cue' ? 2 : 3 }
}

/** 一条 cue 的动效时间轴（帧）。 */
export interface MotionPlan {
  readonly enter: { readonly frames: number; readonly kind: MotionKind }
  readonly emphasis: { readonly wordIndex: number; readonly scale: number }
  readonly exit: { readonly frames: number; readonly kind: MotionKind }
}

/**
 * 规划一条 cue 的动效帧数。
 * @param template - 模板。
 * @param options - 帧率、cue 时长（秒）与词数（用于选强调词）。
 * @returns 入场/强调/出场帧数计划；帧数按 fps 取整，不超过 cue 时长的一半。
 */
export function planTemplateMotion(template: CaptionTemplate, options: { fps?: number; cueSec?: number; words?: number } = {}): MotionPlan {
  const fps = Math.max(1, Math.round(options.fps ?? 30))
  const cueFrames = Math.max(2, Math.round((options.cueSec ?? 2) * fps))
  const cap = Math.max(1, Math.floor(cueFrames / 2))
  const enter = Math.min(cap, Math.round(template.motion.enterSec * fps))
  const exit = template.motion.exit === 'none' ? 0 : enter
  // 强调：多词时选第 1 个词（关键词常在开头），单词时选第 0 个。
  const wordIndex = (options.words ?? 1) > 1 ? 1 : 0
  return {
    enter: { frames: enter, kind: template.motion.enter },
    emphasis: { wordIndex, scale: template.motion.emphasisScale },
    exit: { frames: exit, kind: template.motion.exit },
  }
}
