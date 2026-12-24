/**
 * 短视频稿件与版式规范：稿件时长预算、CTA 三段式、人味三姿态、违禁诱导、
 * 画面安全区 / 信息重心 / 封面预算 / 行宽与孤字 / 字号集合 / 图标配方，
 * 以及按题材给配乐与配色建议。
 *
 * 熔炼自 svf（开口成片）技能包的本地纪律条款；它依赖的 svf 程序、配音网关与
 * 云端短剧服务不学，这里全部是可复现的本地规则：
 * - 稿件按全字符（含标点、英文、数字）计数，5.5 字/秒换算原速时长；
 * - 1080×1920 竖屏：左右各 160px（内容宽 760）、上 180px、下 360px；
 * 横屏 1920×1080：x 160~1760、y 120~960。
 * - 信息区重心对齐 y≈940（下留白比上留白多 20~40px）。
 */
import type { HubModule } from './hub.ts'

// ---------------------------------------------------------------------------
// 稿件预算
// ---------------------------------------------------------------------------

/** 起稿参考语速：每秒 5.5 个全字符。正式预算仍以实际配音为准。 */
export const CHARS_PER_SECOND = 5.5
/** 低于目标的 70% 提示偏短；超过 115% 视为超预算。 */
export const SHORT_RATIO = 0.7
export const OVER_RATIO = 1.15

/** 全字符计数：Unicode 标量，含标点、英文、数字与正文空格。 */
export function countChars (text: string): number {
  return [...text].length
}

/** 原速估时：全字符 ÷ 5.5，保留两位小数。 */
export function estimateSeconds (text: string): number {
  return Math.round(countChars(text) / CHARS_PER_SECOND * 100) / 100
}

export interface ScriptBudget {
  chars: number
  targetSeconds: number
  limit: number
  estimate: number
  ratio: number
  status: 'ok' | 'short' | 'over'
  advice: string
}

/** 稿件预算：上限 = 目标秒数 × 5.5；超预算建议压缩，绝不建议抬高目标。 */
export function scriptBudget (text: string, targetSeconds: number): ScriptBudget {
  const target = Math.max(1, Number(targetSeconds) || 1)
  const chars = countChars(text)
  const limit = Math.floor(target * CHARS_PER_SECOND)
  const estimate = Math.round(chars / CHARS_PER_SECOND * 100) / 100
  const ratio = Math.round(chars / limit * 1000) / 1000
  const status: ScriptBudget['status'] = ratio > OVER_RATIO ? 'over' : ratio < SHORT_RATIO ? 'short' : 'ok'
  const advice = status === 'over'
    ? `超出 ${target} 秒预算（上限 ${limit} 字，现 ${chars} 字）：请删减，不要调高目标时长或删必说词。`
    : status === 'short'
      ? `偏短（${chars} 字，约 ${estimate} 秒）：可以补充细节或缩短目标时长。`
      : `在预算内（${chars} 字，约 ${estimate} 秒 / ${target} 秒）。`
  return { chars, targetSeconds: target, limit, estimate, ratio, status, advice }
}

// ---------------------------------------------------------------------------
// 人味三姿态与 CTA 三段式
// ---------------------------------------------------------------------------

/** 三姿态句式库：〈〉为占位符。体验型只用于识别与追问，不得填空代拟。 */
export const STANCE_TEMPLATES: Record<'experience' | 'judgment' | 'analogy', string[]> = {
  experience: [
    '我第一次跑〈工具/做法〉，卡在〈具体环节〉整整〈时长〉——最后发现〈具体解法〉。',
    '〈对象〉我用了〈时段〉，最意外的不是大家夸的〈公认亮点〉，是〈不起眼细节〉。',
    '上礼拜拿它干了〈具体活〉：〈数字〉分钟出活，错〈数字〉处我手改的——能用到哪一步，我有数。',
  ],
  judgment: [
    '〈对象〉我没上手，但看〈维度〉就够了：〈一句话判断〉。',
    '这个我不急着试——〈判据〉不满足，再热也先放着。',
    '我的看法可能不讨喜：〈反共识判断〉。理由就一条：〈论据〉。',
  ],
  analogy: [
    '它这个设计让我想起我自己〈真实同域经历〉——〈当年情况〉，所以〈推论〉。',
    '〈对象〉这打法，我们〈领域〉早趟过：〈同构对照〉。',
    '我没用过它，但我做过〈同类事〉——〈共同规律〉在这类东西上跑不掉。',
  ],
}

/** 桥句库（≤10 字），按前文姿态分系。 */
export const BRIDGE_LIBRARY: Record<'experience' | 'judgment' | 'analogy', string[]> = {
  experience: ['这坑我踩过', '我试下来是这样', '这我亲手跑过一遍'],
  judgment: ['我的判断说完了', '我的看法摆在这', '我说完了，该你了'],
  analogy: ['拿我自己打个比方', '这像我当年那事', '我想起我自己那次'],
}

/** 开放式问句库（≤15 字），按内容型分系。 */
export const QUESTION_LIBRARY: Record<'playbook' | 'tool' | 'news', string[]> = {
  playbook: ['换你那行，能跑通吗？', '你先拿它干哪个活？', '你的第一步会怎么走？'],
  tool: ['你会先拿它试什么？', '这工具进你哪个流程？', '你最想让它替你干啥？'],
  news: ['你说，是真突破还是 PPT？', '这事你怎么看，利好谁？', '你会跟着调整吗？'],
}

/** 四诉求行动指令（≤10 字）与置顶评论回应钩子。 */
export const ACTION_MENU: Record<'interact' | 'follow' | 'save' | 'convert', { label: string; actions: string[]; replyHook: string }> = {
  interact: { label: '互动', actions: ['评论区聊聊', '评论区说说你的打法'], replyHook: '点赞最高的用法，我下期实测给你看。' },
  follow: { label: '涨粉', actions: ['关注我，下期实测', '关注我，追下期'], replyHook: '已关注的朋友，下期结果我置顶在这条下面。' },
  save: { label: '数据', actions: ['先收藏', '收藏起来备用'], replyHook: '收藏了别吃灰——先试哪步，评论区说一声。' },
  convert: { label: '转化', actions: ['想一块儿干的，主页找我', '要合作的，主页找我'], replyHook: '想合作的同学，主页有联系方式，备注来路。' },
}

/** 内容型 → 默认诉求。 */
export const DEFAULT_DEMAND: Record<'playbook' | 'tool' | 'news' | 'persona', 'interact' | 'follow' | 'save' | 'convert'> = {
  playbook: 'interact', tool: 'follow', news: 'save', persona: 'convert',
}

export interface CtaParts {
  bridge: string
  question: string
  action: string
}

export interface CtaCheck {
  parts: CtaParts
  lengths: { bridge: number; question: number; action: number; total: number }
  issues: string[]
  ok: boolean
}

/** CTA 字数口径：汉字与数字计，标点不计。 */
export function ctaLength (text: string): number {
  return (text.match(/[\u4e00-\u9fff0-9]/g) ?? []).length
}

/** 三段式校验：桥句 ≤10、问句 ≤15、指令 ≤10、总 ≤35，且指令不绑利益诱导。 */
export function checkCta (parts: CtaParts): CtaCheck {
  const bridge = ctaLength(parts.bridge)
  const question = ctaLength(parts.question)
  const action = ctaLength(parts.action)
  const total = bridge + question + action
  const issues: string[] = []
  if (bridge > 10) issues.push(`桥句 ${bridge} 字，超过 10 字`)
  if (question > 15) issues.push(`问句 ${question} 字，超过 15 字`)
  if (action > 10) issues.push(`行动指令 ${action} 字，超过 10 字`)
  if (total > 35) issues.push(`合计 ${total} 字，超过 35 字`)
  if (!/[?？]/.test(parts.question)) issues.push('问句建议以问号结尾')
  const inducement = findInducement(parts.action)
  if (inducement) issues.push(`行动指令含利益诱导：${inducement}`)
  if (/关注[^我]/.test(parts.action.replace('关注我', ''))) issues.push('关注类指令只写「关注我」，不要带个人 IP 名')
  return { parts, lengths: { bridge, question, action, total }, issues, ok: issues.length === 0 }
}

/** 按内容型给一套缺省 CTA。 */
export function composeCta (contentType: 'playbook' | 'tool' | 'news' | 'persona', stance: 'experience' | 'judgment' | 'analogy' = 'judgment', demand?: 'interact' | 'follow' | 'save' | 'convert'): CtaParts {
  const target = demand ?? DEFAULT_DEMAND[contentType]
  return {
    bridge: BRIDGE_LIBRARY[stance][0]!,
    question: QUESTION_LIBRARY[contentType === 'persona' ? 'playbook' : contentType][0]!,
    action: ACTION_MENU[target].actions[0]!,
  }
}

/** 利益诱导违禁：观众发指定暗号换利益（扣 1 全家族、回复 X 领取、打 666 送…）。 */
export function findInducement (text: string): string | null {
  const patterns: Array<[RegExp, string]> = [
    [/扣\s*1/i, '「扣 1」类暗号'],
    [/(回复|私信|评论)[^，。！？\n]{0,8}(领取|拿|送|领)/, '「回复 X 领取」类暗号交换'],
    [/打\s*(666|888|111)/i, '「打 666」类暗号'],
    [/(评论|留言)区?[^，。！？\n]{0,6}(暗号|口令)/, '评论区暗号'],
  ]
  for (const [pattern, label] of patterns) {
    const match = pattern.exec(text)
    if (match) return `${label}：${match[0]}`
  }
  return null
}

// ---------------------------------------------------------------------------
// 版式：安全区、信息重心、封面预算、行宽、孤字、字号集合、图标
// ---------------------------------------------------------------------------

export interface SafeArea {
  width: number
  height: number
  left: number
  right: number
  top: number
  bottom: number
}

/** 硬性安全区：竖屏 1080×1920，横屏 1920×1080。 */
export function safeAreaOf (orientation: 'vertical' | 'landscape'): SafeArea {
  return orientation === 'landscape'
    ? { width: 1920, height: 1080, left: 160, right: 1760, top: 120, bottom: 960 }
    : { width: 1080, height: 1920, left: 160, right: 920, top: 180, bottom: 1560 }
}

export interface BBox { x0: number; x1: number; y0: number; y1: number }

/** 检查元素边界是否越出安全区，返回逐边问题。 */
export function checkSafeArea (box: BBox, area: SafeArea): string[] {
  const issues: string[] = []
  if (box.x0 < area.left) issues.push(`左越界：x0=${box.x0} < ${area.left}`)
  if (box.x1 > area.right) issues.push(`右越界：x1=${box.x1} > ${area.right}`)
  if (box.y0 < area.top) issues.push(`上越界：y0=${box.y0} < ${area.top}`)
  if (box.y1 > area.bottom) issues.push(`下越界：y1=${box.y1} > ${area.bottom}`)
  return issues
}

export interface CentroidInput {
  contentTop: number
  contentBottom: number
  orientation?: 'vertical' | 'landscape'
  exempt?: boolean
}

export interface CentroidResult {
  centroid: number
  topGap: number
  bottomGap: number
  verdict: 'ok' | 'pass' | 'heavy' | 'exempt' | 'off'
  advice: string
}

/**
 * 信息区重心：竖屏对齐 y≈940（收工带 900~1000），下留白应比上留白多 20~40px；
 * 横屏对齐 y≈540（收工带 500~580）。封底 / CTA 全屏居中帧豁免。
 */
export function checkCentroid (input: CentroidInput): CentroidResult {
  const orientation = input.orientation ?? 'vertical'
  const height = orientation === 'landscape' ? 1080 : 1920
  const target = orientation === 'landscape' ? 540 : 940
  const centroid = (input.contentTop + input.contentBottom) / 2
  const topGap = input.contentTop
  const bottomGap = height - input.contentBottom
  if (input.exempt) return { centroid, topGap, bottomGap, verdict: 'exempt', advice: '封底 / CTA 居中帧豁免重心判定' }
  const diff = bottomGap - topGap
  const verdict: CentroidResult['verdict'] = Math.abs(centroid - target) > (orientation === 'landscape' ? 80 : 100)
    ? 'off'
    : diff >= 20 && diff <= 40 ? 'ok' : diff >= 0 ? 'pass' : 'heavy'
  const advice = verdict === 'ok'
    ? '重心达标：下留白比上留白多 20~40px'
    : verdict === 'pass'
      ? '均等留白，及格线：建议整体下移一点'
      : verdict === 'heavy'
        ? '上留白多于下留白，内容偏沉：整体下移'
        : `重心 ${Math.round(centroid)} 偏离定标 ${target}：检查信息区位置`
  return { centroid, topGap, bottomGap, verdict, advice }
}

export interface CoverInput {
  hook: string
  numbers?: number[]
  groups?: number
}

export interface CoverCheck {
  issues: string[]
  ok: boolean
  advice: string
}

/**
 * 封面信息预算：一个视觉钩子 + 最多一个数字背书 + 可选一行弱化辅助；
 * 同一数字全封面只出现一次。钩子须在 0.5 秒内说得出视频讲什么。
 */
export function checkCover (input: CoverInput): CoverCheck {
  const issues: string[] = []
  const numbers = (input.numbers ?? []).filter(value => Number.isFinite(value))
  const seen = new Set<number>()
  for (const value of numbers) {
    if (seen.has(value)) issues.push(`数字 ${value} 在封面上出现了两次`)
    seen.add(value)
  }
  if (numbers.length > 1) issues.push(`数字背书只留一个（现在 ${numbers.length} 个）`)
  if ((input.groups ?? 1) > 2) issues.push(`封面信息组过多（${input.groups} 组）：钩子 + 数字背书 + 可选一行辅助`)
  const hook = input.hook.trim()
  if (!hook) issues.push('封面缺少钩子')
  else if (hook.length > 18) issues.push(`钩子 ${hook.length} 字偏长：0.5 秒内说不出重点`)
  return {
    issues, ok: issues.length === 0,
    advice: issues.length ? '层次与焦点优先于信息量：收掉多余数字与并列信息组' : '封面信息预算达标',
  }
}

/** 行宽估算：CJK 每字≈字号 + 字距，拉丁大写≈0.62em、小写≈0.5em、空格≈0.3em。 */
export function estimateLineWidth (text: string, fontSize: number, letterSpacing = 0): number {
  let width = 0
  for (const char of text) {
    if (/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/.test(char)) width += fontSize + letterSpacing
    else if (char === ' ') width += fontSize * 0.3
    else if (/[A-Z0-9]/.test(char)) width += fontSize * 0.62
    else width += fontSize * 0.5
  }
  return Math.round(width * 10) / 10
}

/** 内容区宽度：竖屏 760px，横屏 1600px。 */
export function contentWidthOf (orientation: 'vertical' | 'landscape' = 'vertical'): number {
  return orientation === 'landscape' ? 1600 : 760
}

/** 行宽检查：估算宽度超出内容区就提示收字号或断行。 */
export function checkLineWidth (text: string, fontSize: number, orientation: 'vertical' | 'landscape' = 'vertical', letterSpacing = 0): { width: number; limit: number; ok: boolean; advice: string } {
  const width = estimateLineWidth(text, fontSize, letterSpacing)
  const limit = contentWidthOf(orientation)
  return {
    width, limit, ok: width <= limit,
    advice: width <= limit ? '行宽在内容区内' : `估算 ${width}px 超过内容区 ${limit}px：先收字距或字号，或受控断行`,
  }
}

/** 孤字判定：断行后次行只剩 1-2 字即须收字号/字距保单行。 */
export function orphanTail (lines: string[]): string | null {
  if (lines.length < 2) return null
  const last = (lines[lines.length - 1] ?? '').trim()
  const count = [...last].filter(char => /\S/.test(char)).length
  return count > 0 && count <= 2 ? `次行只剩 ${count} 字「${last}」：收字号/字距保单行` : null
}

/** 字号集合：整条作品（封面/正文/图表/字幕/CTA）最多 6 种。 */
export function fontSetCheck (sizes: number[]): { unique: number[]; ok: boolean; advice: string } {
  const unique = [...new Set(sizes.filter(size => Number.isFinite(size) && size > 0))].sort((a, b) => b - a)
  return {
    unique, ok: unique.length <= 6,
    advice: unique.length <= 6 ? `共用 ${unique.length} 种字号` : `${unique.length} 种字号超过 6 种上限：把相近字号归并到已有档位`,
  }
}

/** 内联 stroke 图标配方（feather 风格）：不用纯色方块占位。 */
export const ICON_RECIPE = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidthRange: [2.6, 3.5],
  rule: '零外链、零新资产、零字体依赖；禁止无信息纯色方块或圆点充当图标',
}

// ---------------------------------------------------------------------------
// 题材库：配乐与配色按题材映射
// ---------------------------------------------------------------------------

export type TopicKey = 'tutorial' | 'news' | 'opinion' | 'ranking' | 'story' | 'business'

export interface BgmSlot {
  id: string
  name: string
  bpm: number | null
  mood: string
  bestFor: string
}

/** 八档情绪件 + 默认件，与九件编目同构（这里只保留可复现的元数据，不带音频文件）。 */
export const BGM_SLOTS: BgmSlot[] = [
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
export const TOPIC_BGM: Record<TopicKey, { primary: string; alternate: string }> = {
  tutorial: { primary: 'bgm-01', alternate: 'bgm-06' },
  news: { primary: 'bgm-03', alternate: 'bgm-04' },
  opinion: { primary: 'bgm-02', alternate: 'bgm-07' },
  ranking: { primary: 'bgm-04', alternate: 'bgm-04' },
  story: { primary: 'bgm-05', alternate: 'bgm-05' },
  business: { primary: 'bgm-02', alternate: 'bgm-06' },
}

export const TOPIC_LABELS: Record<TopicKey, string> = {
  tutorial: '教程/课程', news: '快讯/资讯', opinion: '观点/评论', ranking: '盘点/排行', story: '故事/叙事', business: '商务/合作',
}

/** 8 组配色参考：组名、HEX、气质三词与适用题材。 */
export const PALETTES: Array<{ name: string; hex: string; mood: string[]; bestFor: string }> = [
  { name: '蕉红', hex: '#D4042D', mood: ['热情', '力量', '浪漫'], bestFor: '节奏强的观点宣言/红色警示选题' },
  { name: '矢车菊蓝', hex: '#5A92E5', mood: ['希望', '自由', '理智'], bestFor: '科技发布/工具教学' },
  { name: '翠微', hex: '#5E8034', mood: ['生机', '自然', '平衡'], bestFor: '食品/生活/健康' },
  { name: '梅洛粉', hex: '#EB6D98', mood: ['温柔', '甜美', '优雅'], bestFor: '情感/时尚/种草' },
  { name: '碧青', hex: '#41B5C2', mood: ['治愈', '自由', '理性'], bestFor: '知识科普/清新题材' },
  { name: '柠檬黄', hex: '#FACA2E', mood: ['奢华', '阳光', '明亮'], bestFor: '提示强调/点亮色（慎作大面积底色）' },
  { name: '皇家紫', hex: '#722169', mood: ['神秘', '感性', '高贵'], bestFor: '前沿 AI/概念发布' },
  { name: '暖阳橙', hex: '#DB7A0E', mood: ['活力', '时尚', '温暖'], bestFor: '活动促销/暖调叙事' },
]

/** 按题材推荐配乐与配色。 */
export function suggestStyle (topic: TopicKey): { topic: string; bgm: BgmSlot[]; palette: typeof PALETTES } {
  const slots = TOPIC_BGM[topic]
  const ids = slots.primary === slots.alternate ? [slots.primary] : [slots.primary, slots.alternate]
  return {
    topic: TOPIC_LABELS[topic],
    bgm: ids.flatMap(id => BGM_SLOTS.filter(slot => slot.id === id)),
    palette: PALETTES.filter(item => topic === 'tutorial' ? item.name === '矢车菊蓝' || item.name === '碧青'
      : topic === 'news' ? item.name === '蕉红' || item.name === '暖阳橙'
        : topic === 'opinion' ? item.name === '皇家紫' || item.name === '矢车菊蓝'
          : topic === 'ranking' ? item.name === '柠檬黄' || item.name === '蕉红'
            : topic === 'story' ? item.name === '梅洛粉' || item.name === '暖阳橙'
              : item.name === '翠微' || item.name === '矢车菊蓝'),
  }
}

/** 响度目标（成片终检口径）：-14 LUFS / TP -1.5 / LRA 4.0。 */
export const LOUDNESS_TARGET = { lufs: -14, truePeak: -1.5, lra: 4.0, toleranceDb: 1 }

export function createVideoScriptModule (): HubModule {
  return {
    name: 'video-script',
    actions: ['video-script'],
    read: (_deps, action) => {
      if (action !== 'video-script/meta') throw new Error('接口不存在')
      return {
        charsPerSecond: CHARS_PER_SECOND, shortRatio: SHORT_RATIO, overRatio: OVER_RATIO,
        safeAreas: { vertical: safeAreaOf('vertical'), landscape: safeAreaOf('landscape') },
        stances: Object.keys(STANCE_TEMPLATES), bridges: BRIDGE_LIBRARY,
        questions: QUESTION_LIBRARY, actions: ACTION_MENU, defaultDemand: DEFAULT_DEMAND,
        bgmSlots: BGM_SLOTS, topics: TOPIC_LABELS, palettes: PALETTES,
        iconRecipe: ICON_RECIPE, loudness: LOUDNESS_TARGET,
      }
    },
    write: (_deps, action, body) => {
      if (action === 'video-script/budget') {
        return scriptBudget(String(body.text ?? ''), Number(body.targetSeconds ?? 75))
      }
      if (action === 'video-script/cta') {
        const parts = body.bridge === undefined && body.question === undefined && body.action === undefined
          ? composeCta(
            (['playbook', 'tool', 'news', 'persona'].includes(String(body.contentType)) ? body.contentType : 'playbook') as 'playbook' | 'tool' | 'news' | 'persona',
            (['experience', 'judgment', 'analogy'].includes(String(body.stance)) ? body.stance : 'judgment') as 'experience' | 'judgment' | 'analogy',
            (['interact', 'follow', 'save', 'convert'].includes(String(body.demand)) ? body.demand : undefined) as 'interact' | 'follow' | 'save' | 'convert' | undefined)
          : { bridge: String(body.bridge ?? ''), question: String(body.question ?? ''), action: String(body.action ?? '') }
        return checkCta(parts)
      }
      if (action === 'video-script/layout') {
        const orientation = body.orientation === 'landscape' ? 'landscape' : 'vertical'
        const area = safeAreaOf(orientation)
        const raw = (body.box && typeof body.box === 'object' ? body.box : {}) as Record<string, unknown>
        const box: BBox = {
          x0: Number(raw.x0 ?? area.left), x1: Number(raw.x1 ?? area.right),
          y0: Number(raw.y0 ?? area.top), y1: Number(raw.y1 ?? area.bottom),
        }
        return {
          safeArea: area, safeAreaIssues: checkSafeArea(box, area),
          centroid: checkCentroid({ contentTop: box.y0, contentBottom: box.y1, orientation, exempt: body.exempt === true }),
        }
      }
      if (action === 'video-script/cover') {
        return checkCover({
          hook: String(body.hook ?? ''),
          numbers: Array.isArray(body.numbers) ? body.numbers.map(Number) : [],
          groups: Number(body.groups ?? 1) || 1,
        })
      }
      if (action === 'video-script/text') {
        const text = String(body.text ?? '')
        if (!text.trim()) throw new Error('请先填写要检查的文字')
        const fontSize = Math.max(1, Number(body.fontSize ?? 72))
        const orientation = body.orientation === 'landscape' ? 'landscape' : 'vertical'
        const lineWidth = checkLineWidth(text, fontSize, orientation)
        const lines = Array.isArray(body.lines) ? body.lines.map(String) : [text]
        return { lineWidth, orphan: orphanTail(lines) }
      }
      if (action === 'video-script/fonts') {
        const sizes = Array.isArray(body.sizes) ? body.sizes.map(Number) : []
        if (!sizes.length) throw new Error('请提供本片用到的字号列表')
        return fontSetCheck(sizes)
      }
      if (action === 'video-script/style') {
        const topic = String(body.topic ?? '') as TopicKey
        if (!Object.hasOwn(TOPIC_BGM, topic)) throw new Error('未知题材：可选 tutorial / news / opinion / ranking / story / business')
        return suggestStyle(topic)
      }
      throw new Error('接口不存在')
    },
  }
}


