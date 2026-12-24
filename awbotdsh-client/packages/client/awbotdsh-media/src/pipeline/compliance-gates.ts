/**
 * 抖音 AI 生产合规六闸（熔炼自 douyin-video-skill 的大脑层）。
 *
 * 六闸：标注 / 人设 / 红线 / 导流 / 质量 / 矩阵。全部是纯函数：
 * 输入文案与配置，输出「通过 / 不通过 + 命中详情」，不访问网络也不调用模型。
 * 规则基准是 2026 年平台口径，词库与阈值是可维护的数据，不是硬编码判断。
 */

/** 单闸结果：通过与否，以及给用户看的原因。 */
export interface GateResult {
  readonly passed: boolean
  readonly detail: string
  /** 命中的词或片段，便于界面高亮。 */
  readonly hits: readonly string[]
}

/** AI 标识配置：发布页勾选 + 前 5 秒可见标识 ≥ 3 秒。 */
export interface AiLabelConfig {
  readonly enabled: boolean
  readonly mode: 'overlay' | 'embed' | ''
  /** 标识在片头持续可见的秒数。 */
  readonly durationSec: number
  readonly text: string
}

/** 六闸的输入：各闸关心的字段都在这里，缺省按安全默认值处理。 */
export interface ComplianceInput {
  readonly aiLabel: AiLabelConfig
  /** 人工二次修改记录（口播改写、画面调序、素材替换、表情微调…）。 */
  readonly modificationLog: readonly string[]
  /** 口播/字幕文案。 */
  readonly script: string
  /** 画面上的叠加文字（贴纸、花字、标题条）。 */
  readonly overlayText: string
  /** 开头钩子（前 2 秒那一句）。 */
  readonly hookText: string
  /** 同矩阵的其他脚本，用于跨账号结构雷同检查。 */
  readonly matrixScripts: readonly string[]
}

/** 六闸总结果：任一不通过即拦截。 */
export interface ComplianceReport {
  readonly allPassed: boolean
  readonly gates: Readonly<Record<'label' | 'persona' | 'redline' | 'leak' | 'quality' | 'matrix', GateResult>>
}

/** 红线四类词：稀缺逼单、虚假价格、售后造假、极限词。 */
export const REDLINE_WORDS: Readonly<Record<string, readonly string[]>> = {
  稀缺逼单: ['最后一件', '错过再无', '仅剩', '抢完即止', '最后一天', '手慢无', '马上涨价'],
  虚假价格: ['全网最低', '史上最低价', '原价999', '一分钱', '白送', '零成本'],
  售后造假: ['假一赔十', '终身保修', '无条件退款', '包退包换'],
  极限词: ['最', '第一', '国家级', '100%', '百分百', '绝对', '终身', '唯一', '顶级', '极致'],
}

/**
 * 私域导流模式：号码、社交账号与谐音变体。
 * 只匹配明确的导流形态，避免把「加 1 个鸡蛋」这类正常表达误判。
 */
export const LEAK_PATTERNS: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: '手机号', pattern: /(?<!\d)1[3-9]\d{9}(?!\d)/u },
  { label: '微信号', pattern: /(?:微信|vx|wx|weixin)\s*[:：]?\s*[a-z][-_a-z0-9]{5,19}/iu },
  { label: 'QQ号', pattern: /(?:qq|扣扣)\s*[:：]?\s*\d{5,11}/iu },
  { label: '谐音变体', pattern: /(?:薇\s*♥|威\s*新|加\s*v|加\s*V|❤\s*v|v\s*❤)/u },
  { label: '二维码/扫码', pattern: /(?:扫码|二维码|扫一扫)\s*(?:加|进|领|关注)?/u },
]

/**
 * ① 标注闸门：AI 标识必须开启、有文案，且前 5 秒可见 ≥ 3 秒。
 * @param config - AI 标识配置。
 */
export function checkLabel(config: AiLabelConfig): GateResult {
  const hits: string[] = []
  if (!config.enabled) hits.push('未勾选 AI 标识')
  if (!config.text.trim()) hits.push('标识文案为空')
  if (config.durationSec < 3) hits.push(`可见时长 ${config.durationSec}s < 3s`)
  if (!config.mode) hits.push('未选择标识方式')
  return { passed: hits.length === 0, detail: hits.length === 0 ? 'AI 标识完整' : hits.join('；'), hits }
}

/** 待人工复核标记：程序写入的 AI 初稿记录带这个后缀，不能当作人工修改证据。 */
export const PERSONA_PENDING_MARK = '待人工复核'

/**
 * ② 人设闸门：至少有 1 条有效人工二次修改记录。
 * 带「待人工复核」标记的记录是 AI 初稿的自述，只作待确认，不自动通过。
 * @param log - 修改记录。
 */
export function checkPersona(log: readonly string[]): GateResult {
  const entries = log.filter(item => item.trim().length >= 2)
  const pending = entries.filter(item => item.includes(PERSONA_PENDING_MARK))
  const valid = entries.filter(item => !item.includes(PERSONA_PENDING_MARK))
  if (valid.length >= 1) return { passed: true, detail: `已记录 ${valid.length} 条人工修改`, hits: [] }
  if (pending.length >= 1) return { passed: false, detail: `人设待确认：${pending.join('、')}，需本人审改后再判定`, hits: pending }
  return { passed: false, detail: '缺少人工二次修改记录（口播改写/画面调序/素材替换/表情微调）', hits: [] }
}

/**
 * ③ 红线闸门：扫描四类违规词。
 * 极限词里的单字「最」「第一」只在明确修饰语里算，避免「最近」「第一步」误伤。
 * @param text - 口播与字幕全文。
 */
export function checkRedline(text: string): GateResult {
  const hits: string[] = []
  for (const [category, words] of Object.entries(REDLINE_WORDS)) {
    for (const word of words) {
      if (!text.includes(word)) continue
      if (word === '最' && !/(?:最(?:低|高|好|便宜|贵|全|新|快)|全网最)/u.test(text)) continue
      if (word === '第一' && !/(?:第一(?:名|品牌|选择|家)|全国第一|全球第一)/u.test(text)) continue
      hits.push(`${category}：${word}`)
    }
  }
  return { passed: hits.length === 0, detail: hits.length === 0 ? '未命中红线词' : `命中 ${hits.length} 个红线词`, hits }
}

/**
 * ④ 导流闸门：口播、字幕与画面叠加文字都不得含私域信息。
 * @param script - 口播/字幕。
 * @param overlay - 画面叠加文字。
 */
export function checkNoLeak(script: string, overlay: string): GateResult {
  const text = `${script}\n${overlay}`
  const hits: string[] = []
  for (const { label, pattern } of LEAK_PATTERNS) {
    const match = text.match(pattern)
    if (match) hits.push(`${label}：${match[0]}`)
  }
  return { passed: hits.length === 0, detail: hits.length === 0 ? '无私域导流信息' : `命中 ${hits.length} 处导流信息`, hits }
}

/**
 * ⑤ 质量闸门：按 L1 冷启动生死线粗略评估开头钩子。
 *
 * 估算规则（可解释、可复现）：
 * - 基础分 40；
 * - 前 2 秒有数字/百分比 +10，有反差词（竟然、反而、其实） +8，有利益词（省、赚、免费） +8；
 * - 出现「大家好」「今天想跟大家」等铺垫式开场 -30；
 * - 句子超过 30 字 -10（念不完就留不住）。
 * @param hook - 开头钩子文本。
 */
export function checkQuality(hook: string): GateResult {
  const text = hook.trim()
  const hits: string[] = []
  let score = 40
  if (/\d/u.test(text)) { score += 10; hits.push('含数字') }
  if (/(竟然|反而|其实|居然|没想到)/u.test(text)) { score += 8; hits.push('含反差') }
  if (/(省|赚|免费|少花|多拿)/u.test(text)) { score += 8; hits.push('含利益') }
  if (/(大家好|今天想跟大家|哈喽|hello)/iu.test(text)) { score -= 30; hits.push('铺垫式开场') }
  if ([...text].length > 30) { score -= 10; hits.push('首句过长') }
  const estimate = Math.max(0, Math.min(100, score))
  return {
    passed: text.length >= 6 && estimate >= 50,
    detail: `钩子预估留存指数 ${estimate}/100${text.length < 6 ? '（钩子太短）' : ''}`,
    hits,
  }
}

/**
 * ⑥ 矩阵闸门：跨账号脚本结构相似度（二元组 Jaccard）。
 * @param scripts - 同矩阵的其他脚本。
 * @param candidate - 本次脚本。
 * @param threshold - 超过即视为雷同。
 */
export function checkMatrix(scripts: readonly string[], candidate: string, threshold = 0.7): GateResult {
  const own = bigrams(candidate)
  let worst = 0
  for (const other of scripts) {
    const theirs = bigrams(other)
    if (own.size === 0 || theirs.size === 0) continue
    let shared = 0
    for (const gram of own) if (theirs.has(gram)) shared += 1
    const similarity = shared / (own.size + theirs.size - shared)
    worst = Math.max(worst, similarity)
  }
  return {
    passed: worst <= threshold,
    detail: `最高结构相似度 ${worst.toFixed(2)}（阈值 ${threshold}）`,
    hits: worst > threshold ? [`相似度 ${worst.toFixed(2)}`] : [],
  }
}

/** 去掉标点与空白后的字符二元组集合。 */
function bigrams(text: string): Set<string> {
  const chars = [...text.replace(/[\s\p{P}\p{S}]/gu, '')]
  const grams = new Set<string>()
  for (let index = 0; index + 1 < chars.length; index += 1) grams.add(`${chars[index]}${chars[index + 1]}`)
  return grams
}

/**
 * 六闸串联：按 标注 → 人设 → 红线 → 导流 → 质量 → 矩阵 的顺序执行，任一不通过即停。
 * @param input - 全部闸门输入。
 * @returns 总结果；未执行到的闸门记为通过并注明「未执行」。
 */
export function runComplianceGates(input: ComplianceInput): ComplianceReport {
  const steps: Array<[keyof ComplianceReport['gates'], GateResult]> = [
    ['label', checkLabel(input.aiLabel)],
    ['persona', checkPersona(input.modificationLog)],
    ['redline', checkRedline(input.script)],
    ['leak', checkNoLeak(input.script, input.overlayText)],
    ['quality', checkQuality(input.hookText)],
    ['matrix', checkMatrix(input.matrixScripts, input.script)],
  ]
  const gates: Partial<Record<keyof ComplianceReport['gates'], GateResult>> = {}
  let allPassed = true
  for (const [name, result] of steps) {
    if (!allPassed) {
      gates[name] = { passed: true, detail: '未执行（前面的闸门已拦截）', hits: [] }
      continue
    }
    gates[name] = result
    if (!result.passed) allPassed = false
  }
  return { allPassed, gates: gates as ComplianceReport['gates'] }
}
