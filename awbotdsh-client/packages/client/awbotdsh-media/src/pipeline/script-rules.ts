/**
 * 稿件规范：按全字符计的字速预算、CTA 三段式（桥句 / 开放问句 / 行动指令）、
 * 利益诱导违禁判定。
 *
 * 规则熔炼自 svf（开口成片）技能包的稿件纪律，只保留本地可复现的部分：
 * - 起稿参考语速 5.5 全字符/秒（含标点、英文、数字与正文空格），正式时长以实际配音为准；
 * - 低于目标 70% 提示偏短，超过 115% 视为超预算，应压缩文案而不是抬高目标；
 * - CTA 字数口径：汉字与数字计，标点不计；桥句 ≤10、问句 ≤15、指令 ≤10、合计 ≤35；
 * - 「扣 1」「回复 X 领取」等「发暗号换利益」结构一律禁止。
 */

/** 起稿参考语速：每秒 5.5 个全字符。 */
export const CHARS_PER_SECOND = 5.5
/** 偏短提示线。 */
export const SHORT_RATIO = 0.7
/** 超预算拦截线。 */
export const OVER_RATIO = 1.15

/**
 * 全字符计数：Unicode 标量，含标点、英文、数字与正文空格。
 * @param text - 稿件正文。
 */
export function countChars(text: string): number {
  return [...text].length
}

/**
 * 原速估时（秒），保留两位小数。
 * @param text - 稿件正文。
 */
export function estimateSeconds(text: string): number {
  return Math.round(countChars(text) / CHARS_PER_SECOND * 100) / 100
}

/** 稿件预算结果。 */
export interface ScriptBudget {
  readonly chars: number
  readonly targetSeconds: number
  readonly limit: number
  readonly estimate: number
  readonly ratio: number
  readonly status: 'ok' | 'short' | 'over'
  readonly advice: string
}

/**
 * 核对稿件是否符合目标时长。
 * @param text - 稿件正文。
 * @param targetSeconds - 目标时长（秒）。
 */
export function scriptBudget(text: string, targetSeconds: number): ScriptBudget {
  const target = Math.max(1, Number(targetSeconds) || 1)
  const chars = countChars(text)
  const limit = Math.floor(target * CHARS_PER_SECOND)
  const estimate = Math.round(chars / CHARS_PER_SECOND * 100) / 100
  const ratio = Math.round(chars / limit * 1000) / 1000
  const status: ScriptBudget['status'] = ratio > OVER_RATIO ? 'over' : ratio < SHORT_RATIO ? 'short' : 'ok'
  const advice = status === 'over'
    ? `超出 ${String(target)} 秒预算（上限 ${String(limit)} 字，现 ${String(chars)} 字）：请删减，不要调高目标时长或删必说词。`
    : status === 'short'
      ? `偏短（${String(chars)} 字，约 ${String(estimate)} 秒）：可以补充细节或缩短目标时长。`
      : `在预算内（${String(chars)} 字，约 ${String(estimate)} 秒 / ${String(target)} 秒）。`
  return { chars, targetSeconds: target, limit, estimate, ratio, status, advice }
}

/** CTA 三段。 */
export interface CtaParts {
  readonly bridge: string
  readonly question: string
  readonly action: string
}

/** CTA 校验结果。 */
export interface CtaCheck {
  readonly parts: CtaParts
  readonly lengths: { bridge: number; question: number; action: number; total: number }
  readonly issues: string[]
  readonly ok: boolean
}

/**
 * CTA 字数口径：汉字与数字计，标点不计。
 * @param text - 单段文字。
 */
export function ctaLength(text: string): number {
  return (text.match(/[\u4e00-\u9fff0-9]/gu) ?? []).length
}

/** 桥句库（≤10 字），按前文姿态分系。 */
export const BRIDGE_LIBRARY: Readonly<Record<'experience' | 'judgment' | 'analogy', readonly string[]>> = {
  experience: ['这坑我踩过', '我试下来是这样', '这我亲手跑过一遍'],
  judgment: ['我的判断说完了', '我的看法摆在这', '我说完了，该你了'],
  analogy: ['拿我自己打个比方', '这像我当年那事', '我想起我自己那次'],
}

/** 开放问句库（≤15 字），按内容型分系。 */
export const QUESTION_LIBRARY: Readonly<Record<'playbook' | 'tool' | 'news', readonly string[]>> = {
  playbook: ['换你那行，能跑通吗？', '你先拿它干哪个活？', '你的第一步会怎么走？'],
  tool: ['你会先拿它试什么？', '这工具进你哪个流程？', '你最想让它替你干啥？'],
  news: ['你说，是真突破还是 PPT？', '这事你怎么看，利好谁？', '你会跟着调整吗？'],
}

/** 四诉求行动指令（≤10 字）与置顶评论回应钩子。 */
export const ACTION_MENU: Readonly<Record<'interact' | 'follow' | 'save' | 'convert', { label: string; actions: readonly string[]; replyHook: string }>> = {
  interact: { label: '互动', actions: ['评论区聊聊', '评论区说说你的打法'], replyHook: '点赞最高的用法，我下期实测给你看。' },
  follow: { label: '涨粉', actions: ['关注我，下期实测', '关注我，追下期'], replyHook: '已关注的朋友，下期结果我置顶在这条下面。' },
  save: { label: '数据', actions: ['先收藏', '收藏起来备用'], replyHook: '收藏了别吃灰——先试哪步，评论区说一声。' },
  convert: { label: '转化', actions: ['想一块儿干的，主页找我', '要合作的，主页找我'], replyHook: '想合作的同学，主页有联系方式，备注来路。' },
}

/** 内容型 → 默认诉求。 */
export const DEFAULT_DEMAND: Readonly<Record<'playbook' | 'tool' | 'news' | 'persona', keyof typeof ACTION_MENU>> = {
  playbook: 'interact', tool: 'follow', news: 'save', persona: 'convert',
}

/**
 * 校验 CTA 三段。
 * @param parts - 桥句、问句与行动指令。
 */
export function checkCta(parts: CtaParts): CtaCheck {
  const bridge = ctaLength(parts.bridge)
  const question = ctaLength(parts.question)
  const action = ctaLength(parts.action)
  const total = bridge + question + action
  const issues: string[] = []
  if (bridge > 10) issues.push(`桥句 ${String(bridge)} 字，超过 10 字`)
  if (question > 15) issues.push(`问句 ${String(question)} 字，超过 15 字`)
  if (action > 10) issues.push(`行动指令 ${String(action)} 字，超过 10 字`)
  if (total > 35) issues.push(`合计 ${String(total)} 字，超过 35 字`)
  if (!/[?？]/u.test(parts.question)) issues.push('问句建议以问号结尾')
  const inducement = findInducement(parts.action)
  if (inducement !== null) issues.push(`行动指令含利益诱导：${inducement}`)
  if (/关注[^我]/u.test(parts.action.replace('关注我', ''))) issues.push('关注类指令只写「关注我」，不要带个人 IP 名')
  return { parts, lengths: { bridge, question, action, total }, issues, ok: issues.length === 0 }
}

/**
 * 按内容型给一套缺省 CTA。
 * @param contentType - 内容型。
 * @param stance - 前文姿态（决定桥句）。
 * @param demand - 诉求；缺省按内容型。
 */
export function composeCta(contentType: keyof typeof DEFAULT_DEMAND, stance: keyof typeof BRIDGE_LIBRARY = 'judgment', demand?: keyof typeof ACTION_MENU): CtaParts {
  const target = demand ?? DEFAULT_DEMAND[contentType]
  return {
    bridge: BRIDGE_LIBRARY[stance][0] ?? '',
    question: QUESTION_LIBRARY[contentType === 'persona' ? 'playbook' : contentType][0] ?? '',
    action: ACTION_MENU[target].actions[0] ?? '',
  }
}

/**
 * 利益诱导违禁：观众发指定暗号（数字/字母/emoji/口号）换利益。
 * @param text - 待检查文字。
 * @returns 命中的家族说明；未命中返回 null。
 */
export function findInducement(text: string): string | null {
  const patterns: readonly (readonly [RegExp, string])[] = [
    [/扣\s*1/iu, '「扣 1」类暗号'],
    [/(回复|私信|评论)[^，。！？\n]{0,8}(领取|拿|送|领)/u, '「回复 X 领取」类暗号交换'],
    [/打\s*(666|888|111)/iu, '「打 666」类暗号'],
    [/(评论|留言)区?[^，。！？\n]{0,6}(暗号|口令)/u, '评论区暗号'],
  ]
  for (const [pattern, label] of patterns) {
    const match = pattern.exec(text)
    if (match) return `${label}：${match[0]}`
  }
  return null
}
