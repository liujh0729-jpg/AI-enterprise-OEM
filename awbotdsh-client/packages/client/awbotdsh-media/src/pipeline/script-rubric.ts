/**
 * 短视频口播脚本的 10 维优化规则与分镜硬约束（熔炼自 douyin-video-skill 的中游脚本优化器）。
 *
 * 技能包的核心方法论（平台推荐机制、留存生死线、钩子菜单、shot_plan 声画对齐）
 * 在这里变成可检查的纯函数：给一段脚本，返回各维度的检查结果；
 * 给一个时长，返回分镜草稿并校验每槽的硬约束。
 */

/** 开头钩子类型（6 选 1）。 */
export const HOOK_TYPES: ReadonlyArray<{ readonly id: string; readonly label: string; readonly example: string }> = [
  { id: 'data', label: '数据冲击', example: '90% 的人涂防晒都白涂了' },
  { id: 'counter', label: '反常识', example: '越贵的洗面奶越毁脸' },
  { id: 'benefit', label: '利益前置', example: '今天这个成分，能让你少花 3000 块' },
  { id: 'fear', label: '恐惧放大', example: '不改掉这个习惯，账号永远做不起来' },
  { id: 'identity', label: '身份认同', example: '如果你也是敏感肌，这条一定要看完' },
  { id: 'suspense', label: '悬念设置', example: '我用这个方法，3 天涨了 5000 粉' },
]

/** 一个优化维度：名称、检查方法与人话说明。 */
export interface ScriptDimension {
  readonly id: string
  readonly label: string
  readonly advice: string
}

/** 10 个优化维度（顺序即展示顺序）。 */
export const SCRIPT_DIMENSIONS: readonly ScriptDimension[] = [
  { id: 'hook', label: '钩子', advice: '前 2 秒抛悬念/利益/反差，禁止“大家好我是…”开场' },
  { id: 'retention', label: '前 5 秒留存', advice: '前 3 秒出现核心冲突或结果预告，前 5 秒完成“问题→代价”' },
  { id: 'concrete', label: '具体性', advice: '用具体数字、案例、场景替代“很多、很好、显著”' },
  { id: 'structure', label: '五段式', advice: '钩子 → 痛点放大 → 方案 → 证据 → 行动引导' },
  { id: 'colloquial', label: '口语化', advice: '禁“首先/其次/此外/综上所述”，每 2–3 句一个口语表达' },
  { id: 'rhythm', label: '节奏', advice: '单句尽量 ≤25 字；长短句交替，避免一口气念不完' },
  { id: 'empathy', label: '共鸣', advice: '先替观众说出没说出口的话（痛点、防御、想象）' },
  { id: 'proof', label: '证据', advice: '案例、对比、实测、截图；承诺不超过手里的证据' },
  { id: 'cta', label: '收尾', advice: '最有力的一句后 15–35 字收束，不要求关注流程' },
  { id: 'label', label: 'AI 标识', advice: 'AI 生成内容必须带标识，且前 5 秒可见 ≥3 秒' },
]

/** 单维检查结果。 */
export interface DimensionCheck {
  readonly id: string
  readonly label: string
  readonly passed: boolean
  readonly note: string
}

const BOOKISH_CONNECTORS = /(?:首先|其次|再次|此外|综上所述|总而言之|与此同时)/gu

/**
 * 逐维检查一段口播稿（可解释的启发式，不调用模型）。
 * @param script - 口播稿正文。
 * @returns 每维是否通过与一句说明。
 */
export function checkScript(script: string): DimensionCheck[] {
  const text = script.trim()
  const sentences = text.split(/[。！？!?\n]/u).map(item => item.trim()).filter(Boolean)
  const firstSentence = sentences[0] ?? ''
  const firstFive = [...text].slice(0, 60).join('')
  const lengths = sentences.map(item => [...item].length)
  const connectors = text.match(BOOKISH_CONNECTORS) ?? []
  const numbers = text.match(/\d/gu) ?? []
  return [
    { id: 'hook', label: '钩子', passed: firstSentence.length >= 6 && !/(大家好|我是[\u4e00-\u9fa5]{1,6}[，,]?今天)/u.test(firstSentence), note: `首句：${firstSentence.slice(0, 24)}…` },
    { id: 'retention', label: '前 5 秒留存', passed: /[？?！!]|\d|竟然|反而|其实/u.test(firstFive), note: '前 5 秒需冲突或结果预告' },
    { id: 'concrete', label: '具体性', passed: numbers.length >= 2, note: `数字出现 ${numbers.length} 次` },
    { id: 'structure', label: '五段式', passed: sentences.length >= 5, note: `共 ${sentences.length} 句` },
    { id: 'colloquial', label: '口语化', passed: connectors.length === 0, note: connectors.length ? `书面连接词 ${connectors.join('、')}` : '无书面连接词' },
    { id: 'rhythm', label: '节奏', passed: lengths.every(length => length <= 40), note: `最长句 ${Math.max(0, ...lengths)} 字` },
    { id: 'empathy', label: '共鸣', passed: /(你是不是|有没有|如果你也|是不是也)/u.test(text), note: '出现了对观众处境的指认' },
    { id: 'proof', label: '证据', passed: /(我试|实测|对比|比如|案例|截图|数据)/u.test(text), note: '需一件具体的事撑起结论' },
    { id: 'cta', label: '收尾', passed: !/(点赞|关注|评论|转发|三连)/u.test(sentences.at(-1) ?? ''), note: '结尾不要求关注流程' },
    { id: 'label', label: 'AI 标识', passed: true, note: '由合规闸门统一检查' },
  ]
}

/** 通过率（0–1）。 */
export function passRate(checks: readonly DimensionCheck[]): number {
  return checks.length === 0 ? 0 : checks.filter(item => item.passed).length / checks.length
}

/** 质量分换算成 10–100 制（满分 100，四舍五入到整数）：通过率 0–1 映射到 10–100，与短剧计划的 70 分阈值同口径。 */
export function qualityScore(checks: readonly DimensionCheck[]): number {
  return Math.round(passRate(checks) * 90 + 10)
}

/** 分镜一槽：与技能包的 shot_plan 对齐。 */
export interface ShotSlot {
  readonly index: number
  /** 该段口播起止（秒）。 */
  readonly startSec: number
  readonly endSec: number
  /** 画面提示：必须具体。 */
  readonly visualPrompt: string
  /** 画面来源：ai_gen（AI 生图）或 asset（已有素材）。 */
  readonly source: 'ai_gen' | 'asset'
}

/** 每槽最长秒数：超过就拆。 */
export const MAX_SHOT_SEC = 5
/** visual_prompt 最短字数。 */
export const MIN_VISUAL_CHARS = 15

/**
 * 分镜硬约束校验：每槽 ≤5s、时长为正、提示词 ≥15 字且含具象名词、来源非空。
 * @param slots - 分镜。
 * @returns 问题列表（空表示通过）。
 */
export function validateShotPlan(slots: readonly ShotSlot[]): string[] {
  const problems: string[] = []
  if (slots.length === 0) problems.push('分镜为空')
  slots.forEach((slot, index) => {
    const where = `第 ${index + 1} 槽`
    const span = slot.endSec - slot.startSec
    if (!(span > 0)) problems.push(`${where}：时长必须为正`)
    if (span > MAX_SHOT_SEC + 1e-6) problems.push(`${where}：跨度 ${span.toFixed(1)}s 超过 ${MAX_SHOT_SEC}s，请拆分`)
    if ([...slot.visualPrompt.trim()].length < MIN_VISUAL_CHARS) problems.push(`${where}：画面提示少于 ${MIN_VISUAL_CHARS} 字`)
    if (!/[\u4e00-\u9fa5a-zA-Z0-9]/u.test(slot.visualPrompt)) problems.push(`${where}：画面提示需要具体名词`)
    if (slot.source !== 'ai_gen' && slot.source !== 'asset') problems.push(`${where}：来源必须为 ai_gen 或 asset`)
  })
  return problems
}

/**
 * 按时长均分出分镜草稿（供模型再填充画面提示）。
 * @param durationSec - 目标时长。
 * @param source - 画面来源。
 * @returns 每槽 ≤5s 的等距槽位。
 */
export function draftShotPlan(durationSec: number, source: 'ai_gen' | 'asset' = 'ai_gen'): ShotSlot[] {
  const total = Math.max(1, durationSec)
  const count = Math.max(1, Math.ceil(total / MAX_SHOT_SEC))
  const span = total / count
  return Array.from({ length: count }, (_value, index) => ({
    index,
    startSec: Math.round(index * span * 1000) / 1000,
    endSec: Math.round(Math.min(total, (index + 1) * span) * 1000) / 1000,
    visualPrompt: '',
    source,
  }))
}

/** 字数参考：中文口播约 4.8 字/秒。 */
export function expectedChars(durationSec: number, charsPerSecond = 4.8): { min: number; ideal: number; max: number } {
  const ideal = Math.round(durationSec * charsPerSecond)
  return { min: Math.round(ideal * 0.75), ideal, max: Math.round(ideal * 1.25) }
}
