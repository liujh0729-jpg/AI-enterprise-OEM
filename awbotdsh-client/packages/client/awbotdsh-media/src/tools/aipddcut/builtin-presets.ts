import type { PresetPlaceholder, PresetSummary, PresetTextItem, AipddCutPreset } from './presets.js'

/**
 * 内置文字预设：纯文字字卡，不引用任何外部素材。
 * 与磁盘上的用户预设走同一套结构，applyPreset / inspectPreset 无需分支即可套用。
 */

/** 内置预设固定时间戳：内置内容不随时间变化，保持列举与快照稳定。 */
const BUILTIN_STAMP = '2026-01-01T00:00:00.000Z'

const BUILTIN_WIDTH = 1080
const BUILTIN_HEIGHT = 1920
const BUILTIN_FPS = 30

interface BuiltinTextLine {
  readonly text: string
  readonly label: string
  readonly startUs: number
  readonly durationUs: number
  readonly fontSize: number
  readonly color?: string
  readonly bold?: boolean
  readonly backgroundColor?: string
  readonly backgroundAlpha?: number
  readonly transformY?: number
}

interface BuiltinPresetInput {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly category: string
  readonly lines: readonly BuiltinTextLine[]
}

function textItemOf(line: BuiltinTextLine, index: number): PresetTextItem {
  return {
    kind: 'text',
    placeholder: `text${index + 1}`,
    text: line.text,
    startUs: line.startUs,
    durationUs: line.durationUs,
    // 空轨道交给 selectTrack 自动挑一条不冲突的文字轨。
    track: '',
    fontSize: line.fontSize,
    color: line.color ?? '#FFFFFF',
    bold: line.bold ?? false,
    backgroundColor: line.backgroundColor ?? '#000000',
    backgroundAlpha: line.backgroundAlpha ?? 0.55,
    transformX: 0,
    transformY: line.transformY ?? 0.28,
    scale: 1,
  }
}

function placeholderOf(line: BuiltinTextLine, index: number): PresetPlaceholder {
  return { key: `text${index + 1}`, kind: 'text', label: line.label, defaultValue: line.text }
}

function builtinPreset(input: BuiltinPresetInput): AipddCutPreset {
  const items = input.lines.map(textItemOf)
  const placeholders = input.lines.map(placeholderOf)
  const durationUs = input.lines.reduce((max, line) => Math.max(max, line.startUs + line.durationUs), 0)
  return {
    schemaVersion: 1,
    id: input.id,
    name: input.name,
    description: input.description,
    category: input.category,
    width: BUILTIN_WIDTH,
    height: BUILTIN_HEIGHT,
    fps: BUILTIN_FPS,
    profile: 'jianying_pro_10',
    durationUs,
    placeholders,
    items,
    createdAt: BUILTIN_STAMP,
    updatedAt: BUILTIN_STAMP,
  }
}

export const BUILTIN_PRESETS: readonly AipddCutPreset[] = [
  builtinPreset({
    id: 'builtin-opening-hook',
    name: '开场钩子',
    description: '两句话开场：先抛痛点和反常识，再给一句承诺，适合口播或剧情的第一屏。',
    category: '开场',
    lines: [
      { text: '别再这样做了，90% 的人都踩过这个坑', label: '痛点钩子', startUs: 0, durationUs: 3_000_000, fontSize: 48, bold: true },
      { text: '今天用 30 秒告诉你正确做法', label: '承诺句', startUs: 3_000_000, durationUs: 3_000_000, fontSize: 44 },
    ],
  }),
  builtinPreset({
    id: 'builtin-three-points',
    name: '三点卖点',
    description: '一条一条报卖点，每条一句，字幕带行号，方便观众跟上节奏。',
    category: '卖点',
    lines: [
      { text: '第一点：24 小时保温，通勤一整天还是热的', label: '卖点一', startUs: 0, durationUs: 3_000_000, fontSize: 42, backgroundColor: '#1F6FEB', backgroundAlpha: 0.6 },
      { text: '第二点：单手开盖，等红灯也能喝', label: '卖点二', startUs: 3_000_000, durationUs: 3_000_000, fontSize: 42, backgroundColor: '#1F6FEB', backgroundAlpha: 0.6 },
      { text: '第三点：316 不锈钢内胆，清洗不残留', label: '卖点三', startUs: 6_000_000, durationUs: 3_000_000, fontSize: 42, backgroundColor: '#1F6FEB', backgroundAlpha: 0.6 },
    ],
  }),
  builtinPreset({
    id: 'builtin-price-offer',
    name: '价格权益',
    description: '价格放大加粗，权益和库存分开两行，适合带货和门店促销的转化段。',
    category: '转化',
    lines: [
      { text: '限时到手价 99 元', label: '价格', startUs: 0, durationUs: 2_500_000, fontSize: 56, bold: true, color: '#FFD43B', backgroundColor: '#000000', backgroundAlpha: 0.35 },
      { text: '下单立减 20 元，再送一年保修', label: '权益', startUs: 2_500_000, durationUs: 3_000_000, fontSize: 44 },
      { text: '库存有限，售完即止', label: '库存提示', startUs: 5_500_000, durationUs: 2_500_000, fontSize: 40 },
    ],
  }),
  builtinPreset({
    id: 'builtin-ending-cta',
    name: '片尾 CTA',
    description: '片尾两句话：先给收藏理由，再指一个明确入口，适合所有成片收尾。',
    category: '转化',
    lines: [
      { text: '觉得有用就先收藏，别到时候找不到', label: '收藏引导', startUs: 0, durationUs: 3_000_000, fontSize: 44, bold: true },
      { text: '点左下角进入店铺，主页还有更多款式', label: '入口引导', startUs: 3_000_000, durationUs: 3_000_000, fontSize: 44 },
    ],
  }),
  builtinPreset({
    id: 'builtin-compare-review',
    name: '对比测评',
    description: '先标出对比对象，再逐项给结论，最后一句按需求分流，适合双品测评。',
    category: '测评',
    lines: [
      { text: '左边 A 款，右边 B 款，同价位对比', label: '对比对象', startUs: 0, durationUs: 3_000_000, fontSize: 40 },
      { text: '续航：A 款 32 小时，B 款 26 小时', label: '对比项一', startUs: 3_000_000, durationUs: 3_000_000, fontSize: 40 },
      { text: '通话降噪：地铁里 B 款更清楚', label: '对比项二', startUs: 6_000_000, durationUs: 3_000_000, fontSize: 40 },
      { text: '要续航选 A，要通话选 B', label: '结论', startUs: 9_000_000, durationUs: 3_000_000, fontSize: 48, bold: true, color: '#FFD43B' },
    ],
  }),
  builtinPreset({
    id: 'builtin-store-info',
    name: '门店信息',
    description: '地址、营业时间和使用方式三行照读，适合门店团购视频的结尾信息卡。',
    category: '本地生活',
    lines: [
      { text: 'XX 路 12 号，地铁 2 号线 B 口步行 3 分钟', label: '门店地址', startUs: 0, durationUs: 4_000_000, fontSize: 40 },
      { text: '营业时间 10:00-22:00，周末不休息', label: '营业时间', startUs: 4_000_000, durationUs: 4_000_000, fontSize: 40 },
      { text: '团购套餐到店出示券码即可使用', label: '使用方式', startUs: 8_000_000, durationUs: 3_000_000, fontSize: 44, bold: true },
    ],
  }),
  builtinPreset({
    id: 'builtin-tutorial-steps',
    name: '教程步骤',
    description: '三个操作步骤加一句检查提醒，适合软件操作和家电使用教程套用。',
    category: '教程',
    lines: [
      { text: '第一步：打开设置，找到「导出」', label: '步骤一', startUs: 0, durationUs: 3_000_000, fontSize: 44 },
      { text: '第二步：分辨率选 1080P，帧率 30', label: '步骤二', startUs: 3_000_000, durationUs: 3_000_000, fontSize: 44 },
      { text: '第三步：确认比例后点开始导出', label: '步骤三', startUs: 6_000_000, durationUs: 3_000_000, fontSize: 44 },
      { text: '导出完成先预览一遍再发布', label: '检查提醒', startUs: 9_000_000, durationUs: 3_000_000, fontSize: 44, bold: true },
    ],
  }),
  builtinPreset({
    id: 'builtin-suspense-teaser',
    name: '剧情悬念',
    description: '三句台词递进留悬念，字幕压在画面下方，适合剧情预告的结尾钩子。',
    category: '剧情',
    lines: [
      { text: '结婚三年，她第一次翻了他的手机', label: '开场冲突', startUs: 0, durationUs: 3_500_000, fontSize: 48, bold: true, backgroundAlpha: 0.65 },
      { text: '通讯录里存着一个从没提过的名字', label: '悬念推进', startUs: 3_500_000, durationUs: 3_500_000, fontSize: 44, backgroundAlpha: 0.65 },
      { text: '下一集，她做了一个决定', label: '结尾钩子', startUs: 7_000_000, durationUs: 2_500_000, fontSize: 44, bold: true, backgroundAlpha: 0.65 },
    ],
  }),
]

const BUILTIN_INDEX: ReadonlyMap<string, AipddCutPreset> = new Map(BUILTIN_PRESETS.map(preset => [preset.id, preset] as const))

/** 按 id 查内置预设；空白 id 视为不存在。 */
export function builtinPresetById(id: string): AipddCutPreset | undefined {
  const key = (id || '').trim()
  return key === '' ? undefined : BUILTIN_INDEX.get(key)
}

/** 内置预设的列举投影，字段与磁盘预设的 PresetSummary 一致。 */
export function listBuiltinPresets(): PresetSummary[] {
  return BUILTIN_PRESETS.map(preset => ({
    id: preset.id,
    name: preset.name,
    description: preset.description,
    category: preset.category,
    durationUs: preset.durationUs,
    itemCount: preset.items.length,
    placeholderCount: preset.placeholders.length,
    placeholders: preset.placeholders.map(item => item.key),
    updatedAt: preset.updatedAt,
    builtin: true,
  }))
}
