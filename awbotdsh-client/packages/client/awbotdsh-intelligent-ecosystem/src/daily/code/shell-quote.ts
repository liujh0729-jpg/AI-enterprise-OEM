/**
 * 编程卡片的外部命令参数转义。宿主在 Windows 用 pwsh、其它平台用 bash，
 * 两种 shell 的单引号规则不同；统一在这里生成字面量参数，调用方不要再手写引号。
 */

/** 把任意文本变成一个字面量 shell 参数；拒绝换行与 NUL，避免拆命令。 */
export function shellQuote (value: string): string {
  const text = String(value)
  if (text.includes('\0') || /[\r\n]/.test(text)) throw new Error('命令参数包含换行或 NUL，已拒绝')
  if (process.platform === 'win32') {
    // PowerShell 单引号字符串是字面量，内部单引号写两次。
    return `'${text.replace(/'/g, "''")}'`
  }
  // POSIX sh：单引号内不能出现单引号，用 '\'' 收尾再重开。
  return `'${text.replace(/'/g, `'\\''`)}'`
}

/** 仓库地址白名单：只允许 http(s)/git@/ssh，并拒绝 shell 元字符。 */
export function assertSafeRepoUrl (value: string): string {
  const raw = value.trim()
  if (!/^(https?:\/\/|git@|ssh:\/\/)/i.test(raw)) {
    throw new Error('请填写 http(s)、git@ 或 ssh 形式的仓库地址')
  }
  if (/[\s"'`$;|<>(){}\\]/.test(raw)) {
    throw new Error('仓库地址包含不允许的字符，请只使用标准 URL')
  }
  return raw
}
