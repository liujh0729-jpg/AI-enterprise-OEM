/**
 * 新媒体矩阵运营（CreatorHub 复刻）的域装配：模块注册表、接口与主装配。
 *
 * 各子模块（hub-store / hub-browser / hub-collect / hub-accounts / hub-matrix /
 * hub-publish / hub-dm / hub-growth / hub-risk / hub-notify / hub-transcript /
 * hub-mcp 等）实现 HubModule 接口并在此注册；service.ts 里的
 * MarketingService 通过 hubService() 访问统一能力面（HubService）。
 * 对话式 AI 助手不在本模块内实现：统一走宿主 DSH 的 AI Agent（aiSurface 右栏）。
 *
 * 接口原则：
 * - 外部请求一律走宿主统一出口：ctx.web（搜索/取页）、awbotdshBrowser 工具面（内置 Chromium）、
 *   ctx.llm（模型网关，模型由用户在面板选择）。
 * - 下载落「数字资产管理」本地仓库；模型失败、平台受限时返回可行动提示，不伪造数据。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { LlmRunner } from '../llm.ts'
import type { MarketingSettings, TextSelection } from '../types.ts'
import type { HubStore } from './hub-store.ts'
import type { HubBrowser } from './hub-browser.ts'

/** 新媒体矩阵支持的平台（原 CreatorHub 平台 + GEO 渠道账号来源平台），key 是内部标识。 */
export const HUB_PLATFORMS = [
  'douyin', 'xhs', 'rednote', 'kuaishou', 'channels', 'tiktok',
  'bilibili', 'instagram', 'twitter', 'facebook', 'youtube',
  'toutiao', 'wechat_mp', 'zhihu', 'baijiahao', 'sohu', 'netease',
  'baidu_baike', 'wechat_channels', 'xiaohongshu',
] as const
export type HubPlatform = typeof HUB_PLATFORMS[number]

/** 子模块依赖面：由 MarketingService 注入，模块不直接碰 ctx 的其它能力。 */
export interface HubDeps {
  ctx: Context
  llm: LlmDriver
  /** 本卡片的本地状态库（hub/state.json）。 */
  store: HubStore
  /** 内置 Chromium 桥：打开页面、读 DOM、交互、截图。 */
  browser: HubBrowser
  /** 读营销设置（含模型绑定等）。 */
  settings: () => MarketingSettings
  /** 本地状态目录（营销数据根下的 hub 子目录）。 */
  dataDir: () => string
  /** 数字资产管理本地仓库根目录；未配置时返回空串并给出提示。 */
  assetRoot: () => Promise<string>
  /** 把文件写进数字资产本地仓库（经 awbotdsh-api-link 的资产服务）。 */
  saveAsset: (fileName: string, bytes: Uint8Array) => Promise<string>
  log: (message: string) => void
}

/** 模型网关的最小面：文本与结构化 JSON 补全，选择来自用户（provider::model）。 */
export interface LlmDriver {
  complete: (input: { system: string; user: string; maxTokens?: number; signal?: AbortSignal }, selection?: TextSelection | null) => Promise<string>
  json: (input: { system: string; user: string; maxTokens?: number; signal?: AbortSignal }, selection?: TextSelection | null) => Promise<unknown>
}

export function llmDriverOf(runner: LlmRunner): LlmDriver {
  return {
    complete: (input, selection) => runner.complete(input, selection),
    json: (input, selection) => runner.json(input, selection),
  }
}

/** 一个子模块：声明名字与它处理的 action 前缀。 */
export interface HubModule {
  name: string
  /** 例如 'accounts' 处理 `hub/accounts/*`。 */
  actions: string[]
  /** GET 读取：返回可直接 JSON 序列化的数据。 */
  read?: (deps: HubDeps, action: string, query: URLSearchParams) => Promise<unknown> | unknown
  /** POST 写入：body 已解析为对象。 */
  write?: (deps: HubDeps, action: string, body: Record<string, unknown>) => Promise<unknown> | unknown
  /** 插件装配时的初始化（例如注册 MCP server、恢复中断任务）。 */
  setup?: (deps: HubDeps) => Promise<void> | void
}

/** 统一能力面：路由按 `hub/<domain>/<op>` 分派，模块按 actions 前缀认领。 */
export interface HubService {
  read: (action: string, query: URLSearchParams) => Promise<unknown>
  write: (action: string, body: Record<string, unknown>) => Promise<unknown>
  /** 面板初始化用的元信息：平台、模块、能力开关。 */
  meta: () => Promise<unknown>
}

export interface HubApi {
  service: HubService
  modules: HubModule[]
  /** 装配时执行各模块的 setup（例如默认注册 MCP server）。 */
  setup: () => Promise<void>
}

/** 模块注册表：按注册顺序认领 action；未认领的动作返回 404 语义的错误。 */
export class HubRegistry {
  private readonly modules: HubModule[] = []

  constructor (private readonly deps: HubDeps) {}

  use (module: HubModule): void {
    this.modules.push(module)
  }

  async setup (): Promise<void> {
    for (const module of this.modules) {
      if (module.setup) await module.setup(this.deps)
    }
  }

  service (): HubService {
    const claim = (action: string): HubModule | undefined =>
      this.modules.find(module => module.actions.some(prefix => action === prefix || action.startsWith(prefix + '/')))
    return {
      read: async (action, query) => {
        const module = claim(action)
        if (!module || !module.read) throw new Error('接口不存在')
        return module.read(this.deps, action, query)
      },
      write: async (action, body) => {
        const module = claim(action)
        if (!module || !module.write) throw new Error('接口不存在')
        return module.write(this.deps, action, body)
      },
      meta: async () => ({
        platforms: HUB_PLATFORMS,
        modules: this.modules.map(module => ({ name: module.name, actions: module.actions })),
      }),
    }
  }
}

/** 各子模块的装配清单：新模块在这里加一行即可接入路由。 */
export interface HubModuleFactory {
  name: string
  create: (deps: HubDeps) => HubModule
}

export function assembleHub (deps: HubDeps, factories: HubModuleFactory[]): HubApi {
  const registry = new HubRegistry(deps)
  for (const factory of factories) registry.use(factory.create(deps))
  return { service: registry.service(), modules: [], setup: () => registry.setup() }
}
