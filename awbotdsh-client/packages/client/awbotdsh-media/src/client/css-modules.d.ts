declare module '*.module.css' {
  const classes: Record<string, string>
  export default classes
}

declare module '*.css'

/** 客户端资源（构建时由 Vite 发到 lib/assets/，运行时是 URL 字符串）。 */
declare module '*.svg' {
  const url: string
  export default url
}
