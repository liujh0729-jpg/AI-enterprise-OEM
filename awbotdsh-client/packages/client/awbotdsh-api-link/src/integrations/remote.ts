/**
 * Remote 的组合点：fork 构建 bundle 只在这里接入。
 *
 * 该包发布的是构建产物（dist/index.js），没有类型声明，所以边界必须是显式的：
 * 这里只承认「它是一个 Cordis 插件定义」，其余一概不假设。
 * 组合而非复制：Remote 行为仍由 services/ds-harness-remote 单一真源决定，
 * 上游修复照常生效，它启动失败也不会把整张卡一起打死。
 */
import type { Context } from '@deepseek-ai/cordis'

/**
 * Remote bundle 的插件定义形状；无类型发布，故只声明装配所需的最小面。
 *
 * `inject` 必须可选：fork 的 bundle 不导出顶层 inject，而是在 apply 内部
 * 按需 ctx.inject。把它当必选展开 undefined 会让整个插件在加载期就判异常。
 */
type RemotePlugin = {
  readonly name: string
  readonly inject?: readonly string[]
  readonly Config?: unknown
  readonly apply: (ctx: Context, config?: unknown) => void | Promise<void>
}

/**
 * 判断 bundle 导出的 `inject` 是否真是服务名数组。
 * 自定义守卫而不是 `Array.isArray`：后者的收窄会把元素类型压成 `any[]`，把边界重新打开。
 * @param value - 待判定的导出成员。
 * @returns 是否为可读的服务名数组。
 */
function isServiceNames(value: readonly string[] | undefined): value is readonly string[] {
  return Array.isArray(value)
}

/**
 * 把 Remote 挂成子 fiber。
 * @param ctx - 本插件的 context。
 */
export async function mountRemote(ctx: Context): Promise<void> {
  // 该包只发布产物，说明符走 string 变量以免编译期解析；边界类型就是上面的 RemotePlugin。
  const specifier: string = '@aipdd/aipdd-ds-harness-remote'
  const module = await import(specifier) as RemotePlugin
  // Config 来自无类型的构建产物，无法在这里约束成 schema；边界已收敛到本文件。
  ctx.plugin({
    name: module.name,
    ...(isServiceNames(module.inject) ? { inject: [...module.inject] } : {}),
    ...(module.Config === undefined ? {} : { Config: module.Config }),
    apply: module.apply,
  } as never, undefined as never)
}
