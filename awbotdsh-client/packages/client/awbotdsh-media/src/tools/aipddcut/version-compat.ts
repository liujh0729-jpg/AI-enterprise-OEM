/** 剪映/CapCut 版本兼容事实：给出各条路线的风险提示，不再据此关闭任何路线。 */
export interface VersionFacts {
  /** 解析出的主版本号；无法解析时为 0。 */
  readonly major: number
  readonly minor: number
  /** 从零生成草稿：任何版本都支持。 */
  readonly canGenerate: boolean
  /** 模板模式（读取已有草稿改稿）：6.0 起草稿加密，仍会尝试，失败时报告原因。 */
  readonly canEditExisting: boolean
  /** 自动批量导出：7.0 起窗口控件隐藏，仍会尝试，失败时报告原因。 */
  readonly canAutoExport: boolean
  /** 人读的兼容性提示；没有已知风险时为空串。 */
  readonly hint: string
}

/** 解析 "7.1.2"、"6.8"、"v11.0.1" 这类版本号；其它输入得到 0.0。 */
export function parseVersion(version: string): { major: number; minor: number } {
  const match = /(\d+)(?:\.(\d+))?/.exec(version.trim())
  return match === null
    ? { major: 0, minor: 0 }
    : { major: Number(match[1]), minor: Number(match[2] ?? 0) }
}

/**
 * 把剪映版本映射成兼容性提示。
 *
 * `canEditExisting` / `canAutoExport` 恒为 true：版本只说明风险，不关闭路线。
 * 6.0+ 与 7.0+ 的操作仍会尝试执行，失败时由调用方给出明确错误并附上 `hint`。
 * @param version - 用户在剪映「设置/关于」里看到的版本号。
 */
export function versionFacts(version: string): VersionFacts {
  const { major, minor } = parseVersion(version)
  if (major === 0) {
    return { major, minor, canGenerate: true, canEditExisting: true, canAutoExport: true, hint: '' }
  }
  const hints: string[] = []
  if (major >= 6) hints.push('剪映 6.0 起草稿被加密：模板模式改稿可能失败，需要先解密；从零生成不受影响')
  if (major >= 7) hints.push('剪映 7.0 起导出控件被隐藏：自动批量导出可能失败，可在剪映里手动导出')
  return { major, minor, canGenerate: true, canEditExisting: true, canAutoExport: true, hint: hints.join('；') }
}
