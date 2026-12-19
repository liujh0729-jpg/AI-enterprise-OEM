/**
 * 配方（recipe.json）：新片的数值计划，供动画分镜与回验使用。
 *
 * 规则写的是“关系”而不是本片的时间点：比例、次数、顺序、同步、对比。
 * 因此一条规则的正文里出现时钟时间（如 `0:32`、`1:05:30`）就是错误，而
 * 时长描述（“约一秒”“保持 1.5 秒以上”）是合法的。每条规则的 id 都必须在
 * `referenceSpans` 里有对应的参考片时间区间，否则它无法先在参考片上核对。
 *
 * 校验只做结构与语义检查，不渲染、不测量视频；所有错误都是可读中文。
 *
 * @module reverse/recipe
 */
import type { Recipe, RecipeRule } from './contract.js'

/** 规则的五种类型：四种由测量核对，look 由看图核对。 */
export const RULE_KINDS: readonly RecipeRule['kind'][] = ['ratio', 'count', 'sync', 'silence', 'look']

/** 新片时长的上限（秒），与上游配方一致。 */
export const MAX_DURATION = 3600

/** 一条规则最多允许的规则条数。 */
export const MAX_RULES = 500

/** 一段文本字段（规则、检查、制作、自由）的最大字符数。 */
export const MAX_TEXT = 2000

/** 一次报错最多列出的问题数，其余只给条数。 */
const MAX_ERRORS = 8

/** carry 行：一条排位命题如何带到新片（与 board.json 的 recipe.carry 同形）。 */
export interface CarryRow {
  /** 排位命题的 id。 */
  readonly choice: string
  /** 规则正文：只写关系，不写时钟时间。 */
  readonly rule: string
  /** 怎么制作。 */
  readonly make: string
  /** 怎么检查。 */
  readonly check: string
  /** 什么可以自由改变而不丢失这条命题。 */
  readonly free: string
}

/** 解析后的配方：契约里的 Recipe，外加 carry 行（契约没有这个字段）。 */
export interface RecipePlan extends Recipe {
  readonly carry: readonly CarryRow[]
}

/** buildRecipe 的输入：各字段先用宽松类型接收，由校验统一报错。 */
export interface RecipeInput {
  readonly premise: string
  readonly duration: number
  readonly shots: ReadonlyArray<{ readonly start: number; readonly end: number }>
  readonly rules: readonly RecipeRule[]
  readonly referenceSpans?: Readonly<Record<string, ReadonlyArray<{ readonly start: number; readonly end: number }>>>
  readonly carry?: readonly CarryRow[]
}

/** 规则 id 的允许形状：字母开头，只含字母、数字、下划线、点与连字符。 */
const ID_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]*$/

/**
 * 时钟时间的形状：`0:32`、`1:05:30`、`0:32.5` 这类“分:秒”读数。
 *
 * 前后都要求不是数字或小数点，避免把 `1.5` 或版本号误判；秒数限定 00–59。
 * 时长写法（“约一秒”“1.5 s”）不含冒号，不会被误判。
 */
const CLOCK_TIME = /(?<![\d.:])\d{1,2}:[0-5]\d(?:[.:]\d{1,3})?(?!\d)/

function isRecord (value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finite (value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 判断一段文本是否含时钟时间读数。
 * @param text - 任意文本。
 * @returns 含 `0:32`、`1:05:30` 之类读数时为 true；含“约一秒”这类时长描述时为 false。
 */
export function hasClockTime (text: string): boolean {
  return CLOCK_TIME.test(text)
}

/**
 * 校验一条规则的结构。
 * @param rule - 待校验的值（通常来自 recipe.json 的 rules 数组）。
 * @returns 问题列表（中文）；空数组表示合法。
 */
export function validateRule (rule: unknown): string[] {
  if (!isRecord(rule)) return ['规则必须是对象']
  const problems: string[] = []
  const { id, kind, rule: text, check } = rule
  if (typeof id !== 'string' || id.trim() === '') {
    problems.push('id 必须是非空字符串')
  } else if (!ID_PATTERN.test(id)) {
    problems.push(`id 必须以字母开头，只含字母、数字、_ . -：${id}`)
  }
  if (typeof kind !== 'string' || !(RULE_KINDS as readonly string[]).includes(kind)) {
    problems.push(`kind 必须是 ${RULE_KINDS.join('/')}`)
  }
  if (typeof text !== 'string' || text.trim() === '') {
    problems.push('rule 文本不能为空：写关系（比例、次数、顺序、同步、对比）')
  } else if (hasClockTime(text)) {
    problems.push('rule 文本不得含具体时钟时间（如 0:32 或 1:05:30）：写关系，不写本片的时间点；时长（如“约一秒”）可以')
  }
  if (typeof check !== 'string' || check.trim() === '') {
    problems.push('check 不能为空：写可测的指标或要看的帧')
  }
  return problems
}

function readText (value: unknown, label: string, problems: string[]): string {
  if (typeof value !== 'string' || value.trim() === '') {
    problems.push(`${label} 必须是非空文本`)
    return ''
  }
  if (value.length > MAX_TEXT) {
    problems.push(`${label} 超过 ${MAX_TEXT} 字符`)
    return value.slice(0, MAX_TEXT)
  }
  return value
}

function readDuration (value: unknown, problems: string[]): number {
  if (!finite(value) || value <= 0 || value > MAX_DURATION) {
    problems.push(`duration 必须是 0–${MAX_DURATION} 秒之间的正数（新片的时长）`)
    return 0
  }
  return value
}

function readSpans (value: unknown, label: string, problems: string[]): Array<{ start: number; end: number }> {
  if (!Array.isArray(value)) {
    problems.push(`${label} 必须是 [{start, end}] 数组`)
    return []
  }
  const spans: Array<{ start: number; end: number }> = []
  let previousEnd = 0
  for (const [i, row] of value.entries()) {
    const at = `${label}[${i}]`
    if (!isRecord(row) || !finite(row['start']) || !finite(row['end'])) {
      problems.push(`${at} 需要数字 start/end`)
      continue
    }
    const start = row['start']
    const end = row['end']
    if (start < 0) problems.push(`${at}.start 不能为负`)
    if (end <= start) problems.push(`${at} 需要 end > start（半开区间）`)
    if (start < previousEnd - 1e-9) problems.push(`${at} 与前一段重叠或未按时间排序`)
    previousEnd = Math.max(previousEnd, end)
    spans.push({ start, end })
  }
  return spans
}

function readShots (value: unknown, problems: string[]): Array<{ start: number; end: number }> {
  if (!Array.isArray(value)) {
    problems.push('shots 必须是 [{start, end}] 数组（新片的镜头表）')
    return []
  }
  return readSpans(value, 'shots', problems)
}

function readRules (value: unknown, problems: string[]): RecipeRule[] {
  if (!Array.isArray(value)) {
    problems.push('rules 必须是数组：每条规则一项 {id, kind, rule, check}')
    return []
  }
  if (value.length > MAX_RULES) problems.push(`rules 最多 ${MAX_RULES} 条`)
  const rules: RecipeRule[] = []
  const seen = new Set<string>()
  for (const [i, row] of value.entries()) {
    const label = `rules[${i}]`
    const id = isRecord(row) && typeof row['id'] === 'string' ? row['id'] : ''
    const name = id === '' ? label : `${label}（${id}）`
    if (id !== '') {
      if (seen.has(id)) problems.push(`${name}：规则 id 重复，每条规则只能有一个 id`)
      seen.add(id)
    }
    const found = validateRule(row)
    if (found.length > 0) {
      problems.push(...found.map(problem => `${name}：${problem}`))
      continue
    }
    const record = row as Record<string, unknown>
    rules.push({
      id,
      kind: record['kind'] as RecipeRule['kind'],
      rule: (record['rule'] as string).trim(),
      check: (record['check'] as string).trim(),
    })
  }
  return rules
}

function readReferenceSpans (value: unknown, problems: string[]): Record<string, Array<{ start: number; end: number }>> {
  if (value === undefined) return {}
  if (!isRecord(value)) {
    problems.push('referenceSpans 必须是 {规则 id: [{start, end}]} 对象')
    return {}
  }
  const out: Record<string, Array<{ start: number; end: number }>> = {}
  for (const [name, spans] of Object.entries(value)) {
    const label = `referenceSpans.${name}`
    const list = readSpans(spans, label, problems)
    if (Array.isArray(spans) && spans.length === 0) {
      problems.push(`${label} 不能为空：规则要能先在参考片上核对，至少给一段区间`)
    }
    out[name] = list
  }
  return out
}

function readCarry (value: unknown, problems: string[]): CarryRow[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    problems.push('carry 必须是数组：每行 {choice, rule, make, check, free}')
    return []
  }
  const rows: CarryRow[] = []
  const choices = new Set<string>()
  for (const [i, row] of value.entries()) {
    const label = `carry[${i}]`
    if (!isRecord(row)) {
      problems.push(`${label} 必须是对象`)
      continue
    }
    const choice = readText(row['choice'], `${label}.choice`, problems)
    const rule = readText(row['rule'], `${label}.rule`, problems)
    if (rule !== '' && hasClockTime(rule)) {
      problems.push(`${label}.rule：规则写的是关系，不写本片的具体时钟时间（如 0:32）；换主题、换时长也要成立`)
    }
    const make = readText(row['make'], `${label}.make`, problems)
    const check = readText(row['check'], `${label}.check`, problems)
    const free = readText(row['free'], `${label}.free`, problems)
    if (choice !== '') {
      if (choices.has(choice)) problems.push(`${label}.choice：同一条排位命题只能有一行：${choice}`)
      choices.add(choice)
    }
    rows.push({ choice, rule, make, check, free })
  }
  return rows
}

function report (problems: readonly string[]): never {
  const shown = problems.slice(0, MAX_ERRORS)
  const more = problems.length > shown.length ? `\n- …另有 ${problems.length - shown.length} 处问题` : ''
  throw new Error(`配方 recipe.json 不合法（${problems.length} 处）：\n- ${shown.join('\n- ')}${more}`)
}

/**
 * 解析并校验一个 recipe.json 对象。
 *
 * 校验项：premise 非空；duration 为正；shots 按时间排序且不重叠；每条规则
 * 结构合法、id 唯一、正文不含时钟时间；每条规则的 id 都在 referenceSpans 里有
 * 区间；carry 行五字段齐全、choice 唯一、规则正文同样不含时钟时间。
 * 契约之外的字段被忽略，只读取 Recipe 认识的字段与 carry。
 *
 * @param value - 任意值（通常来自 `JSON.parse`）。
 * @returns 校验后的配方（含 carry 行）。
 * @throws 可读中文错误，逐条点名出问题的规则。
 */
export function parseRecipe (value: unknown): RecipePlan {
  if (!isRecord(value)) report(['必须是 JSON 对象'])
  const problems: string[] = []
  const premise = readText(value['premise'], 'premise', problems)
  const duration = readDuration(value['duration'], problems)
  const shots = readShots(value['shots'], problems)
  const rules = readRules(value['rules'], problems)
  const referenceSpans = readReferenceSpans(value['referenceSpans'], problems)
  const carry = readCarry(value['carry'], problems)
  for (const rule of rules) {
    const spans = referenceSpans[rule.id]
    if (spans === undefined || spans.length === 0) {
      problems.push(`rules（${rule.id}）：referenceSpans 里没有这个 id 的参考片区间，规则无法先在参考片上核对`)
    }
  }
  if (problems.length > 0) report(problems)
  return { premise, duration, shots, rules, referenceSpans, carry }
}

/**
 * 由分段字段组装一份配方：与 {@link parseRecipe} 同样严格，供程序内构造。
 * @param input - 前提、时长、镜头表、规则、参考区间与 carry 行。
 * @returns 校验后的配方。
 * @throws 可读中文错误，点名出问题的规则。
 */
export function buildRecipe (input: RecipeInput): RecipePlan {
  if (!isRecord(input)) report(['输入必须是对象'])
  return parseRecipe({
    premise: input.premise,
    duration: input.duration,
    shots: input.shots,
    rules: input.rules,
    referenceSpans: input.referenceSpans ?? {},
    carry: input.carry ?? [],
  })
}
