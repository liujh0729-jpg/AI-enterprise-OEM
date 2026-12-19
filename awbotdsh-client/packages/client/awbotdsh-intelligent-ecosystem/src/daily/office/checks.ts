import type { OfficeCheckIssue, OfficeCheckResult, OfficeIssueLevel } from './types.ts'

const LEVEL_ORDER: Record<OfficeIssueLevel, number> = { error: 0, warning: 1, info: 2 }
const MAX_ISSUES = 200

export interface IssueDraft extends Omit<OfficeCheckIssue, 'id'> {}

/** 把一组检查结果排序、编号并统计数量；超过上限时保留前 200 条。 */
export function buildCheckResult(drafts: readonly IssueDraft[]): OfficeCheckResult {
  const sorted = [...drafts].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level])
  const counts: Record<OfficeIssueLevel, number> = { error: 0, warning: 0, info: 0 }
  for (const draft of drafts) counts[draft.level] += 1
  const seq: Record<OfficeIssueLevel, number> = { error: 0, warning: 0, info: 0 }
  const issues = sorted.slice(0, MAX_ISSUES).map((draft) => {
    seq[draft.level] += 1
    return { ...draft, id: `${draft.level[0]?.toUpperCase() ?? 'I'}${seq[draft.level]}` }
  })
  return {
    issues,
    counts,
    ...(sorted.length > MAX_ISSUES ? { truncated: `另有 ${sorted.length - MAX_ISSUES} 项未列出` } : {}),
  }
}

/** 去掉 XML 1.0 不允许的控制字符、U+FFFE/FFFF 与孤立代理项，避免导出包损坏。 */
export function stripXmlInvalid(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
}

/** 通用占位文本检测：模板 key、TODO/TBD、待补充或 Lorem ipsum。 */
export const PLACEHOLDER_TEXT = /\{\{[^}]*\}\}|\bXX+%?\b|\blorem ipsum\b|\bTBD\b|\bTODO\b|【待补充】|\[insert\b/i

/** 是否为占位文本。 */
export function isPlaceholder(value: string): boolean {
  return PLACEHOLDER_TEXT.test(value)
}
