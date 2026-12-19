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
  /** Announces that Config is embedded under the parent entry's `remote` section. */
  readonly setSettingsBindingMount?: (resolve: (entryId: string) => { readonly prefix: readonly string[] }) => () => void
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

/** 本机平台来源：桌面端把平台地址经 AIPDD_REMOTE_SERVER_URL 传给宿主进程。 */
function withPlatformServerUrl(config: Record<string, unknown>): Record<string, unknown> {
  // 原先由 Remote 独立条目的 cordis.patch.yml 做这个映射；条目删除后由挂载点承担。
  // 已显式配置（含空串，空串按 Remote 语义表示「未配置」）时不覆盖。
  const configured = typeof config.serverUrl === 'string' ? config.serverUrl.trim() : ''
  const url = process.env.AIPDD_REMOTE_SERVER_URL?.trim()
  if (configured !== '' || url === undefined || url === '') return config
  return { ...config, serverUrl: url }
}

/**
 * 把 Remote 挂成子 fiber。
 * @param ctx - 本插件的 context。
 * @param config - Remote 的条目配置（字段由 Remote 自己的 schema 校验），默认空对象。
 */
export async function mountRemote(ctx: Context, config: Record<string, unknown> = {}): Promise<void> {
  // 该包只发布产物，说明符走 string 变量以免编译期解析；边界类型就是上面的 RemotePlugin。
  const specifier: string = '@aipdd/aipdd-ds-harness-remote'
  const module = await import(specifier) as RemotePlugin
  // Remote 的 Config 挂在本条目 `remote` 子节下：保存设置时只写这些 volatile 路径，
  // 不整节替换本条目（否则会碰到本条目自己的非 volatile 字段而被拒绝）。
  const setMount = module.setSettingsBindingMount
  if (setMount !== undefined) {
    ctx.effect(() => setMount(() => ({ prefix: ['remote'] })), 'awbotdsh-api-link: remote settings mount')
  }
  // Config 来自无类型的构建产物，无法在这里约束成 schema；边界已收敛到本文件。
  ctx.plugin({
    name: module.name,
    ...(isServiceNames(module.inject) ? { inject: [...module.inject] } : {}),
    ...(module.Config === undefined ? {} : { Config: module.Config }),
    apply: module.apply,
  } as never, withPlatformServerUrl(config) as never)
}
