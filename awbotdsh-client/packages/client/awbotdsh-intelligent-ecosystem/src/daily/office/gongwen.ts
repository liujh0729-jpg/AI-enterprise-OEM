/**
 * 公文格式（GB/T 9704-2012）与敏感信息识别：纯本机规则，不依赖任何外部服务。
 *
 * 公文排版把 Word 段落归类为标题 / 主送 / 正文 / 落款 / 附件 / 附注，并给出字号、字体与版式；
 * 敏感信息按身份证、手机号、银行卡、邮箱等规则找出位置与脱敏样例，供打码前预览。
 */

export interface GongwenParagraph {
  index: number
  /** 原始文字。 */
  text: string
  role: 'title' | 'mainSend' | 'body' | 'signature' | 'attachment' | 'annotation' | 'date' | 'blank'
  /** 中文办公字号，如 二号、三号。 */
  size: string
  /** 对应磅值。 */
  points: number
  font: string
  bold: boolean
  align: 'center' | 'left' | 'right' | 'justify'
  /** 首行缩进（字符）。 */
  firstLineIndent: number
}

export interface GongwenLayout {
  standard: string
  page: { size: 'A4'; marginTop: number; marginBottom: number; marginLeft: number; marginRight: number }
  paragraphs: GongwenParagraph[]
  /** 从标题判断出的文种，如 通知、报告。 */
  docType: string
  counts: Record<string, number>
}

/** 中文办公字号 → 磅值。 */
export const CN_FONT_SIZES: Record<string, number> = {
  初号: 42, 小初: 36, 一号: 26, 小一: 24, 二号: 22, 小二: 18,
  三号: 16, 小三: 15, 四号: 14, 小四: 12, 五号: 10.5, 小五: 9,
}

/** 公文常用文种。 */
export const GONGWEN_TYPES = ['决议', '决定', '命令', '公报', '公告', '通告', '意见', '通知', '通报', '报告', '请示', '批复', '议案', '函', '纪要'] as const

const DATE_LINE = /(\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日)|(\d{4}[-/]\d{1,2}[-/]\d{1,2})/
const SECTION_MARKER = /^(?:[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）|\d+[.、]|（\d+）)/

function docTypeOf(title: string): string {
  for (const type of GONGWEN_TYPES) if (title.includes(type)) return type
  return ''
}

/**
 * 识别并排版公文段落。
 * @param paragraphs - 文档段落文字，按顺序。
 * @param options.includeBlank - 是否在结果里保留空段（默认 false）。
 * @returns 每段的角色与版式，以及文种与角色计数。
 */
export function layoutGongwen(paragraphs: string[], options: { includeBlank?: boolean } = {}): GongwenLayout {
  const lines = paragraphs.map(text => text.trim())
  const firstNonEmpty = lines.find(Boolean) ?? ''
  const docType = docTypeOf(firstNonEmpty)
  const lastIndex = lines.reduce((last, line, index) => (line ? index : last), -1)
  const counts: Record<string, number> = {}
  const out: GongwenParagraph[] = []
  let titleDone = false
  let bodyStarted = false
  lines.forEach((text, index) => {
    const base = { index, text }
    if (!text) {
      if (options.includeBlank === true) out.push({ ...base, role: 'blank', size: '三号', points: CN_FONT_SIZES['三号'] ?? 16, font: '仿宋_GB2312', bold: false, align: 'justify', firstLineIndent: 0 })
      return
    }
    const nearEnd = index >= lastIndex - 3
    const isDate = DATE_LINE.test(text)
    let paragraph: GongwenParagraph
    if (!titleDone) {
      paragraph = { ...base, role: 'title', size: '二号', points: CN_FONT_SIZES['二号'] ?? 22, font: '方正小标宋简体', bold: true, align: 'center', firstLineIndent: 0 }
      titleDone = true
    } else if (!bodyStarted && /[：:]$/.test(text)) {
      paragraph = { ...base, role: 'mainSend', size: '三号', points: CN_FONT_SIZES['三号'] ?? 16, font: '仿宋_GB2312', bold: false, align: 'left', firstLineIndent: 0 }
    } else if (nearEnd && isDate) {
      paragraph = { ...base, role: 'date', size: '三号', points: CN_FONT_SIZES['三号'] ?? 16, font: '仿宋_GB2312', bold: false, align: 'right', firstLineIndent: 0 }
    } else if (nearEnd && !isDate && !/[。；：:]$/.test(text) && /(?:署|机关|局|委|办|公司|政府|院|部|厅|中心|室|人民政府|委员会)$/.test(text)) {
      paragraph = { ...base, role: 'signature', size: '三号', points: CN_FONT_SIZES['三号'] ?? 16, font: '仿宋_GB2312', bold: false, align: 'right', firstLineIndent: 0 }
    } else if (/^附件[：:]/.test(text)) {
      paragraph = { ...base, role: 'attachment', size: '三号', points: CN_FONT_SIZES['三号'] ?? 16, font: '仿宋_GB2312', bold: false, align: 'left', firstLineIndent: 2 }
    } else if (/^[（(][^）)]*[）)]$/.test(text)) {
      paragraph = { ...base, role: 'annotation', size: '三号', points: CN_FONT_SIZES['三号'] ?? 16, font: '仿宋_GB2312', bold: false, align: 'left', firstLineIndent: 0 }
    } else {
      bodyStarted = true
      const marker = SECTION_MARKER.exec(text)
      const markerText = marker?.[0] ?? ''
      const level = !markerText
        ? 0
        : /^[一二三四五六七八九十]+、/.test(markerText)
          ? 1
          : /^（[一二三四五六七八九十]+）/.test(markerText)
            ? 2
            : /^（\d+）/.test(markerText) ? 4 : 3
      paragraph = {
        ...base, role: 'body',
        size: '三号', points: CN_FONT_SIZES['三号'] ?? 16,
        font: level === 1 ? '黑体' : level === 2 ? '楷体_GB2312' : '仿宋_GB2312',
        bold: level === 1 || level === 3,
        align: 'justify', firstLineIndent: 2,
      }
    }
    counts[paragraph.role] = (counts[paragraph.role] ?? 0) + 1
    out.push(paragraph)
  })
  return {
    standard: 'GB/T 9704-2012',
    page: { size: 'A4', marginTop: 37, marginBottom: 35, marginLeft: 28, marginRight: 26 },
    paragraphs: out,
    docType,
    counts,
  }
}

/** GB/T 9704 版心：上 37mm、下 35mm、左 28mm、右 26mm，换算为磅（1mm ≈ 2.8346pt）。 */
export const GONGWEN_PAGE_MARGINS = {
  marginTop: Math.round(37 * 2.8346),
  marginBottom: Math.round(35 * 2.8346),
  marginLeft: Math.round(28 * 2.8346),
  marginRight: Math.round(26 * 2.8346),
} as const

export interface SensitiveRule {
  name: string
  label: string
  pattern: RegExp
  severity: 'high' | 'medium'
}

/** 默认敏感信息规则：与常见 PII 对应，用户可在设置里调整正则。 */
export const DEFAULT_SENSITIVE_RULES: SensitiveRule[] = [
  { name: 'id_card', label: '身份证号', pattern: /(?<!\d)(?:\d{17}[\dXx]|\d{15})(?!\d)/g, severity: 'high' },
  { name: 'phone', label: '手机号', pattern: /(?<!\d)1[3-9]\d{9}(?!\d)/g, severity: 'high' },
  { name: 'bank_card', label: '银行卡号', pattern: /(?<!\d)(?:\d{4}[ -]?){3}\d{4,7}(?!\d)/g, severity: 'high' },
  { name: 'email', label: '邮箱', pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, severity: 'medium' },
]

export interface SensitiveMatch {
  rule: string
  label: string
  severity: 'high' | 'medium'
  /** 原文位置（左闭右开）。 */
  start: number
  end: number
  /** 脱敏样例，如 13******000。 */
  sample: string
}

export interface SensitivePreview {
  total: number
  byRule: Record<string, number>
  matches: SensitiveMatch[]
  /** 打码后的完整文本。 */
  masked: string
}

function sampleOf(value: string): string {
  if (value.length > 4) return `${value.slice(0, 2)}${'*'.repeat(Math.max(1, value.length - 4))}${value.slice(-2)}`
  return '*'.repeat(value.length)
}

/**
 * 找出敏感信息并生成打码预览。
 * @param text - 原文。
 * @param rules - 规则集；默认 {@link DEFAULT_SENSITIVE_RULES}。
 * @param options.maxMatches - 最多返回多少条（默认 500）。
 * @returns 命中列表（重叠时保留更长的一项）、分类计数与打码后的文本。
 */
export function previewSensitive (
  text: string,
  rules: SensitiveRule[] = DEFAULT_SENSITIVE_RULES,
  options: { maxMatches?: number } = {},
): SensitivePreview {
  const raw: SensitiveMatch[] = []
  for (const rule of rules) {
    const regex = new RegExp(rule.pattern.source, rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`)
    for (const match of text.matchAll(regex)) {
      const value = match[0]
      if (!value) continue
      raw.push({
        rule: rule.name, label: rule.label, severity: rule.severity,
        start: match.index, end: match.index + value.length, sample: sampleOf(value),
      })
    }
  }
  raw.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start))
  const matches: SensitiveMatch[] = []
  let lastEnd = -1
  for (const match of raw) {
    if (match.start < lastEnd) continue
    matches.push(match)
    lastEnd = match.end
  }
  const cap = Math.max(1, Math.min(5000, Math.floor(options.maxMatches ?? 500)))
  const byRule: Record<string, number> = {}
  for (const match of matches) byRule[match.rule] = (byRule[match.rule] ?? 0) + 1
  let masked = ''
  let cursor = 0
  for (const match of matches) {
    masked += text.slice(cursor, match.start) + '█'.repeat(match.end - match.start)
    cursor = match.end
  }
  masked += text.slice(cursor)
  return { total: matches.length, byRule, matches: matches.slice(0, cap), masked }
}
