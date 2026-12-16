/**
 * 宿主上下文的窄视图：本插件（Host 半）只经这里声明的名字读取宿主服务。
 *
 * 插件工具、CUA 权限等能力都是可选的，所以每个服务都可缺省；
 * `tools` / `effect` / `inject` 是 `inject = ['webServer', 'tools', 'llm']` 与
 * Cordis 上下文本身保证存在的成员，因此为必填。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { LlmAdapter, LlmConfigurableProvider } from '@deepseek-ai/dsh-llm'
import type { LlmDiscoveredModel, LlmModelDiscoveryRequest } from '@deepseek-ai/dsh-llm'

interface UserQuestionRequest {
  questions: Array<{ id: string; header: string; question: string; options: Array<{ label: string }> }>
  agent: unknown
  signal?: AbortSignal
}

interface UserQuestionAnswer {
  answers?: Array<{ selected?: string[] }>
}

interface UserQuestionsService {
  ask?(request: UserQuestionRequest): Promise<UserQuestionAnswer>
}

interface CuaAccessService {
  systemStatus?(): Promise<Record<string, unknown>>
}

interface PluginBundleInfo {
  name: string
  enabled: boolean
  installed: boolean
}

interface PluginInfo {
  name?: string
  moduleName?: string
  enabled?: boolean
}

interface PluginManagerService {
  listBundles(): Promise<PluginBundleInfo[]>
  listPlugins(): Promise<PluginInfo[]>
  setBundleEnabled(name: string, enabled: boolean): Promise<{ application?: string }>
}

/** 一次工具调用的终态：失败没有 value，成功才有，判等靠 isError 判别式。 */
type ToolCallOutcome =
  | { readonly isError: false; readonly value: unknown }
  | { readonly isError: true }

/** 子作用域上的 webServer：路由注册返回精确的 disposer。 */
export interface WebServerService {
  register(route: {
    kind: 'prefix'
    path: string
    auth?: 'required'
    handler: (req: IncomingMessage, res: ServerResponse, peer?: { principal?: { kind?: string } }) => void | Promise<void>
  }): () => void
}

/** 装配读取的 llm 运行时窄视图：三个注册方法的返回都按「 disposer 或 undefined」处理。 */
export interface HostLlmService {
  registerAdapter(providers: string[], adapter: LlmAdapter): (() => void) | undefined
  registerConfigurableProviders(entries: readonly LlmConfigurableProvider[]): (() => void) | undefined
  registerModelDiscovery(
    settingsNs: string,
    discover: (request: LlmModelDiscoveryRequest, signal?: AbortSignal) => Promise<readonly LlmDiscoveredModel[]>,
  ): (() => void) | undefined
}

/** 本插件读取的可选服务及其窄视图；键名同时是 ctx 上的服务名。 */
export interface HostServices {
  userQuestions: UserQuestionsService
  pluginManager: PluginManagerService
  cuaAccess: CuaAccessService
  attachments: { saveImage(input: { data: Uint8Array; mediaType: string }): Promise<Record<string, unknown>> }
  awbotdshMediaApi: unknown
}

/** 注入面：fiber 归属信息、llm 目录注册、webServer 路由；宿主把已装配服务挂在 ctx 同名属性上，故并上可选服务视图。 */
export interface HostContext extends Partial<HostServices> {
  fiber?: { entry?: { options?: { id?: string | symbol } } }
  tools: {
    get?(name: string, scope?: object): unknown
    register(definition: ToolDefinition): (() => void) | undefined
    execute?(input: Record<string, unknown>): Promise<{ results: Array<{ result: ToolCallOutcome }> }>
  }
  llm?: HostLlmService
  get?(name: string, strict?: boolean): unknown
  inject(services: string[], callback: (child: HostContext) => void): unknown
  effect(callback: () => unknown): unknown
  webServer?: WebServerService
  userQuestions?: UserQuestionsService
}

/** webServer 注入后的子上下文：路由服务此时必然可达。 */
export type HostChildContext = HostContext & { webServer: WebServerService }

/** 读一个可选服务：优先用 get()（不要求 inject），否则退回 ctx 上的同名属性。 */
export function serviceOf<K extends keyof HostServices>(ctx: HostContext, name: K): HostServices[K] | undefined {
  const viaGet = ctx.get?.(name, false)
  if (viaGet !== undefined) return viaGet as HostServices[K]
  const direct: unknown = ctx[name]
  return direct === undefined ? undefined : direct as HostServices[K]
}
