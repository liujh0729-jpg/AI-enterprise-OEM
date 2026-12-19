/** Office 检查与事务协议共享类型。 */

export type OfficeIssueLevel = 'error' | 'warning' | 'info'

export interface OfficeCheckIssue {
  id: string
  code: string
  level: OfficeIssueLevel
  path: string
  message: string
  sheet?: string
  cell?: string
  range?: string
  blockId?: string
  slideId?: string
  elementId?: string
  suggest?: Record<string, unknown>
}

export interface OfficeCheckResult {
  issues: OfficeCheckIssue[]
  counts: Record<OfficeIssueLevel, number>
  truncated?: string
}
