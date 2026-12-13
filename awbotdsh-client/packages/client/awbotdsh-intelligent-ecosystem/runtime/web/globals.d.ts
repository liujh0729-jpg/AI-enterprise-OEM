// 浏览器全局脚本之间共享的运行时命名空间（由 locales.ts / 服务端或其它脚本注入）。
interface SwI18n {
  apply(lang: string, options?: { persist?: boolean }): void
  tr(key: string): string
  current(): string
  languages: string[]
}

interface Window {
  SW_I18N?: SwI18n
  SW_LOCALES: Record<string, Record<string, string>>
  SW_CALL?: any
  __CONTROL_TOKEN__?: string
}
