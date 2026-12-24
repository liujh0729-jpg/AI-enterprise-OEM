/**
 * 题材风格库：配乐情绪档、配色参考与按题材的风格建议。
 *
 * 编目熔炼自 svf（开口成片）技能包的配乐与配色参考。这里只保存可复现的元数据
 * （名称、BPM、气质、适用题材），不带任何音频或图片资产；实际配乐由用户自备或
 * 走宿主已配置的模型生成。
 */

/** 题材。 */
export type TopicKey = 'tutorial' | 'news' | 'opinion' | 'ranking' | 'story' | 'business'

/** 一个配乐档位。 */
export interface BgmSlot {
  readonly id: string
  readonly name: string
  readonly bpm: number | null
  readonly mood: string
  readonly bestFor: string
}

/** 九档配乐（默认件 + 八档情绪件）。 */
export const BGM_SLOTS: readonly BgmSlot[] = [
  { id: 'bgm-00', name: '经典默认', bpm: null, mood: '电子律动稳健', bestFor: '不确定时求稳' },
  { id: 'bgm-01', name: '轻快明亮', bpm: 110, mood: '明快电子节拍，轻巧不抢人声', bestFor: '教程演示、上手指南' },
  { id: 'bgm-02', name: '沉稳可信', bpm: 85, mood: '低饱和律动，稳重有底气', bestFor: '观点输出、商务讲解' },
  { id: 'bgm-03', name: '紧张悬念', bpm: 95, mood: '推进感铺底，牵住注意力', bestFor: '快讯追踪、揭秘向' },
  { id: 'bgm-04', name: '高能冲击', bpm: 130, mood: '强节奏驱动，冲刺感开场', bestFor: '盘点排行、高燃向' },
  { id: 'bgm-05', name: '温暖治愈', bpm: 70, mood: '柔和铺底，暖而不腻', bestFor: '故事讲述、情感话题' },
  { id: 'bgm-06', name: '干净利落', bpm: 118, mood: '清晰鼓点，克制留白', bestFor: '操作演示、工具评测' },
  { id: 'bgm-07', name: '极简留白', bpm: 70, mood: '稀疏音符，大量呼吸感', bestFor: '观点独白、深度内容' },
  { id: 'bgm-08', name: '俏皮趣味', bpm: 100, mood: '弹跳节奏，轻松俏皮', bestFor: '趣味科普、轻松话题' },
]

/** 六题材 → 配乐档位（主选 + 备选）。 */
export const TOPIC_BGM: Readonly<Record<TopicKey, { primary: string; alternate: string }>> = {
  tutorial: { primary: 'bgm-01', alternate: 'bgm-06' },
  news: { primary: 'bgm-03', alternate: 'bgm-04' },
  opinion: { primary: 'bgm-02', alternate: 'bgm-07' },
  ranking: { primary: 'bgm-04', alternate: 'bgm-04' },
  story: { primary: 'bgm-05', alternate: 'bgm-05' },
  business: { primary: 'bgm-02', alternate: 'bgm-06' },
}

/** 题材中文名。 */
export const TOPIC_LABELS: Readonly<Record<TopicKey, string>> = {
  tutorial: '教程/课程', news: '快讯/资讯', opinion: '观点/评论', ranking: '盘点/排行', story: '故事/叙事', business: '商务/合作',
}

/** 一组配色参考。 */
export interface Palette {
  readonly name: string
  readonly hex: string
  readonly mood: readonly string[]
  readonly bestFor: string
}

/** 八组配色参考。 */
export const PALETTES: readonly Palette[] = [
  { name: '蕉红', hex: '#D4042D', mood: ['热情', '力量', '浪漫'], bestFor: '节奏强的观点宣言/红色警示选题' },
  { name: '矢车菊蓝', hex: '#5A92E5', mood: ['希望', '自由', '理智'], bestFor: '科技发布/工具教学' },
  { name: '翠微', hex: '#5E8034', mood: ['生机', '自然', '平衡'], bestFor: '食品/生活/健康' },
  { name: '梅洛粉', hex: '#EB6D98', mood: ['温柔', '甜美', '优雅'], bestFor: '情感/时尚/种草' },
  { name: '碧青', hex: '#41B5C2', mood: ['治愈', '自由', '理性'], bestFor: '知识科普/清新题材' },
  { name: '柠檬黄', hex: '#FACA2E', mood: ['奢华', '阳光', '明亮'], bestFor: '提示强调/点亮色（慎作大面积底色）' },
  { name: '皇家紫', hex: '#722169', mood: ['神秘', '感性', '高贵'], bestFor: '前沿 AI/概念发布' },
  { name: '暖阳橙', hex: '#DB7A0E', mood: ['活力', '时尚', '温暖'], bestFor: '活动促销/暖调叙事' },
]

/** 各题材偏好的配色组名。 */
const TOPIC_PALETTE: Readonly<Record<TopicKey, readonly string[]>> = {
  tutorial: ['矢车菊蓝', '碧青'], news: ['蕉红', '暖阳橙'], opinion: ['皇家紫', '矢车菊蓝'],
  ranking: ['柠檬黄', '蕉红'], story: ['梅洛粉', '暖阳橙'], business: ['翠微', '矢车菊蓝'],
}

/**
 * 按题材推荐配乐与配色。
 * @param topic - 题材。
 */
export function suggestStyle(topic: TopicKey): { topic: string; bgm: BgmSlot[]; palette: Palette[] } {
  const slots = TOPIC_BGM[topic]
  const ids = slots.primary === slots.alternate ? [slots.primary] : [slots.primary, slots.alternate]
  const names = TOPIC_PALETTE[topic]
  return {
    topic: TOPIC_LABELS[topic],
    bgm: ids.flatMap(id => BGM_SLOTS.filter(slot => slot.id === id)),
    palette: PALETTES.filter(item => names.includes(item.name)),
  }
}

/** 成片响度目标：-14 LUFS / 真峰值 -1.5 dBTP / LRA 4.0。 */
export const LOUDNESS_TARGET = { lufs: -14, truePeak: -1.5, lra: 4.0, toleranceDb: 1 } as const
