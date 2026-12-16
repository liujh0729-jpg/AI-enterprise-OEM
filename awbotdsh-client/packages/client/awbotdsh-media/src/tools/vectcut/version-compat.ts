/** 剪映/CapCut 版本兼容事实：决定草稿生成、改稿与自动导出各条路线是否可用。 */
export interface VersionFacts {
  /** 解析出的主版本号；无法解析时为 0。 */
  readonly major: number
  readonly minor: number
  /** 从零生成草稿：任何版本都支持。 */
  readonly canGenerate: boolean
  /** 模板模式（读取已有草稿改稿）：6.0 起草稿加密，需先解密。 */
  readonly canEditExisting: boolean
  /** 自动批量导出：7.0 起窗口控件隐藏，UI 自动化失效。 */
  readonly canAutoExport: boolean
  /** 人读的提示；无限制时为空串。 */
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
 * 把剪映版本映射成能力事实。
 * 口诀：生成全通，改稿要解密（6.0+），导出看 6.8（7.0+ 不能自动导出）。
 * @param version - 用户在剪映「设置/关于」里看到的版本号。
 */
export function versionFacts(version: string): VersionFacts {
  const { major, minor } = parseVersion(version)
  if (major === 0) {
    return { major, minor, canGenerate: true, canEditExisting: true, canAutoExport: true, hint: '' }
  }
  const canEditExisting = major < 6
  const canAutoExport = major < 7
  const hints: string[] = []
  if (!canEditExisting) hints.push('剪映 6.0 起草稿被加密：模板模式改稿需先解密，从零生成不受影响')
  if (!canAutoExport) hints.push('剪映 7.0 起导出控件被隐藏：需要在剪映里手动导出，无法自动批量导出')
  return { major, minor, canGenerate: true, canEditExisting, canAutoExport, hint: hints.join('；') }
}
