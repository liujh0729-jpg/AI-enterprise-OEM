/**
 * 模板占位符与校验（纯函数）。
 *
 * 参考 OpenReel `template/template-targets.ts` 与 `template-validation` 的思想：
 * - 占位符声明可替换的目标（字幕、文本参数、封面、时长、画幅），并带默认值；
 * - 应用模板时只改被占位符声明的字段，其余保留用户已有内容（保留语义）；
 * - 校验在应用前检查：未知目标、缺值、越界都给出可读错误，不静默丢弃。
 */

/** 占位符可指向的目标。 */
export type PlaceholderTarget =
  | 'brief'
  | 'mediaHint'
  | 'name'
  | 'aspect'
  | 'targetDurationSec'
  | 'captionText'

export const PLACEHOLDER_TARGETS: readonly PlaceholderTarget[] = ['brief', 'mediaHint', 'name', 'aspect', 'targetDurationSec', 'captionText']

export interface TemplatePlaceholder {
  readonly key: string
  readonly target: PlaceholderTarget
  readonly label: string
  readonly defaultValue: string
  readonly required?: boolean
}

/** 可应用模板的最小上下文：模板本身 + 用户当前草稿。 */
export interface TemplateFields {
  readonly name: string
  readonly aspect: string
  readonly targetDurationSec: number
  readonly brief: string
  readonly mediaHint: string
  readonly captionText?: string
}

export interface ApplyResult {
  readonly fields: TemplateFields
  /** 被占位符替换的字段名；其余字段保持原值。 */
  readonly replaced: PlaceholderTarget[]
  /** 未提供值、沿用了默认值的占位符。 */
  readonly defaultsUsed: string[]
}

const isTarget = (value: unknown): value is PlaceholderTarget =>
  typeof value === 'string' && (PLACEHOLDER_TARGETS as readonly string[]).includes(value)

/** 占位符规范化：丢弃未知目标、空 key；同 key 后者覆盖。 */
export function normalizePlaceholders(value: unknown): TemplatePlaceholder[] {
  if (!Array.isArray(value)) return []
  const byKey = new Map<string, TemplatePlaceholder>()
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const input = item as Record<string, unknown>
    const key = typeof input.key === 'string' ? input.key.trim() : ''
    if (!key || !isTarget(input.target)) continue
    byKey.set(key, {
      key,
      target: input.target,
      label: typeof input.label === 'string' && input.label.trim() ? input.label.trim().slice(0, 60) : key,
      defaultValue: typeof input.defaultValue === 'string' ? input.defaultValue.slice(0, 2000) : '',
      ...(input.required === true ? { required: true } : {}),
    })
  }
  return [...byKey.values()].slice(0, 50)
}

/** 模板校验：返回全部问题的可读列表，空数组表示可用。 */
export function validateTemplate(input: {
  name: string
  placeholders: readonly TemplatePlaceholder[]
  aspect: string
  targetDurationSec: number
}): string[] {
  const problems: string[] = []
  if (!input.name.trim()) problems.push('模板名称不能为空')
  if (!/^\d{1,3}:\d{1,3}$/u.test(input.aspect) && !/^custom:\d+(\.\d+)?:\d+(\.\d+)?$/u.test(input.aspect)) {
    problems.push(`画幅不合法：${input.aspect || '空'}（应为 W:H 或 custom:W:H）`)
  }
  if (!Number.isFinite(input.targetDurationSec) || input.targetDurationSec < 5 || input.targetDurationSec > 1800) {
    problems.push('时长必须在 5–1800 秒之间')
  }
  const seen = new Set<string>()
  for (const placeholder of input.placeholders) {
    if (seen.has(placeholder.target)) problems.push(`占位符目标重复：${placeholder.target}（每个目标只能有一个占位符）`)
    seen.add(placeholder.target)
    if (placeholder.required && !placeholder.defaultValue.trim()) problems.push(`占位符「${placeholder.label}」必填但没有默认值`)
  }
  return problems
}

const numberOr = (value: string, fallback: number): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

/**
 * 应用模板：只替换被占位符声明的字段。
 *
 * @param base - 用户当前草稿（未被声明的字段原样保留）。
 * @param template - 模板的默认字段值。
 * @param placeholders - 模板声明的占位符。
 * @param values - 用户为占位符填的值；缺省用模板默认值。
 * @returns 合并后的字段与被替换的字段名。
 * @throws 必填占位符既没有值也没有默认值时。
 */
export function applyTemplate(
  base: TemplateFields,
  template: TemplateFields,
  placeholders: readonly TemplatePlaceholder[],
  values: Readonly<Record<string, string>> = {},
): ApplyResult {
  const next: TemplateFields = { ...base }
  const replaced: PlaceholderTarget[] = []
  const defaultsUsed: string[] = []
  for (const placeholder of placeholders) {
    const provided = (values[placeholder.key] ?? '').trim()
    const value = provided || placeholder.defaultValue.trim()
    if (!value) {
      if (placeholder.required) throw new Error(`占位符「${placeholder.label}」是必填项`)
      continue
    }
    if (!provided) defaultsUsed.push(placeholder.key)
    replaced.push(placeholder.target)
    if (placeholder.target === 'targetDurationSec') {
      const fallback = template.targetDurationSec || base.targetDurationSec
      ;(next as { targetDurationSec: number }).targetDurationSec = numberOr(value, fallback)
    } else if (placeholder.target === 'captionText') {
      ;(next as { captionText?: string }).captionText = value
    } else {
      ;(next as Record<PlaceholderTarget, unknown>)[placeholder.target] = value
    }
  }
  return { fields: next, replaced, defaultsUsed }
}

/** 占位符在文本里的内联写法：`{{key}}`；用于把 brief 变成模板化文本。 */
export function fillInline(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{\s*([\w-]+)\s*\}\}/gu, (match, key: string) => {
    const value = values[key]
    return value === undefined || value === '' ? match : value
  })
}

/** 找出内联占位符的 key，供校验未填项。 */
export function inlineKeys(template: string): string[] {
  return [...template.matchAll(/\{\{\s*([\w-]+)\s*\}\}/gu)].map(match => match[1] ?? '').filter(Boolean)
}
