/**
 * AWBotDSH 平台接入（API 与平台连接）：一个插件入口，六个内部模块。
 *
 * 只有本文件是 Cordis 插件定义；compose / multimodal / media-api 是装配函数，
 * integrations 是外部实现的组合点。这样配置命名空间只有一个
 * （`awbotdsh-api-link`），而各模块的失败仍然彼此隔离。
 *
 * 组合而非复制：MCP 网关与 Remote bundle 保留各自实现，本包只在装配时挂子 fiber，
 * 上游修复照常生效，任一外部实现启动失败都不会把整张卡打死。
 */
import type { Context } from '@deepseek-ai/cordis'
import * as api from './media-api/index.ts'
import * as media from './multimodal/index.ts'
import { readFile } from 'node:fs/promises'
import { mountMcp, resolveMountConfig } from './integrations/mcp.ts'
import { migrateLegacyConfig } from './core/config-migration.ts'
import * as compose from './compose.ts'
import * as aiSurface from './ai-surface/index.ts'
import * as browser from './browser/index.ts'
import { mountRemote } from './integrations/remote.ts'

import type { Config } from './config.ts'
import type { AWBotDSHEnvironmentService } from './environment/types.ts'
import type { PlatformModelService } from './models/types.ts'
import type { PlatformAssetService } from './assets/platform.ts'
import type { PluginPackageServiceContract } from './network/plugin-packages.ts'
import type { AWBotDSHLinkService } from './account/link-service.ts'
import type { AipddMediaService } from './multimodal/index.ts'
import type { TaskBoard } from './tasks/board.ts'
import type { P2PEnvService } from './network/p2p.ts'
import type { MediaApiService } from './media-api/service.ts'
import type { MediaRoute } from './media-api/catalog.ts'

/** 入口配置（schema 与同形类型都在 `./config.ts`）：Cordis 按具名导出读取设置面。 */
export { Config } from './config.ts'

/**
 * 接口能力服务的对外面：与 `media-api` 装配时 `ctx.provide('awbotdshMediaApi', …)` 提供的三项一致。
 *
 * 参数与返回值直接取自能力域的真实导出（`MediaApiService` 的方法、`MediaRoute` 的路由表），
 * 入口只拼 DI 面，不重写业务类型。
 */
export interface MediaApiHostService extends Pick<MediaApiService, 'status' | 'call'> {
  /** 接口矩阵：平台 × 操作 × 相对路径，消费方据此判断本机支持哪些接口。 */
  matrix(): Array<Pick<MediaRoute, 'platform' | 'operation' | 'path'>>
}

/**
 * 本包的依赖注入面统一在入口声明。
 *
 * 增强原先写在 media / platform 各自的模块里：那样发布出来的 index.d.ts 只留一条
 * 带 .ts 后缀的类型再导出，消费方（apps/web 的 e2e、drama）解析不到那个模块，
 * Context 上的服务名就整块消失了。DI 面属于包的公开契约，归属入口而不是子模块。
 */
declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 本机环境探测（运行时、随包后端、渲染服务、凭据存在性）。 */
    awbotdshEnv: AWBotDSHEnvironmentService
    /** 平台「模型设置」渠道同步到本机后的状态与催同步入口。 */
    awbotdshPlatformModel: PlatformModelService
    /** AIPDD 多模态与算力请求内核。 */
    aipddMedia: AipddMediaService
    /** 插件包 P2P 备用通道：插件管理器按 sha256 取包与回做种。 */
    awbotdshPluginPackages: PluginPackageServiceContract
    /** 设备绑定（平台地址与令牌）的只读服务：写方是本插件，其它插件不必自己解析 link.json。 */
    awbotdshLink: AWBotDSHLinkService
    /** 平台接口能力（API 广场积分 / AIPDD 直连）：状态、一次调用与接口矩阵。 */
    awbotdshMediaApi: MediaApiHostService
    /** 本机与平台任务的统一表：任意插件可登记、更新与关闭任务。 */
    taskBoard: TaskBoard
    /** 平台数字资产上传与存储状态（本机 / OSS / P2P 走数字资产服务）。 */
    awbotdshPlatformAssets: PlatformAssetService
    /** 环境级 P2P 配置（对外端点、监听、DHT 种子、磁盘配额）。 */
    p2pEnv: P2PEnvService
  }
}

/** 对外类型面：消费方按服务名取 awbotdshLink，类型从这里取。 */
export type { AWBotDSHLinkBinding, AWBotDSHLinkService } from './account/link-service.ts'

/** 对外类型面：drama 等消费方按 Cordis 服务名取 aipddMedia，类型从这里取，不再指向被合并的旧包。 */
export type { AipddMediaService } from './multimodal/index.ts'
export type { MediaApiService } from './media-api/service.ts'
export type { MediaCallResult, MediaChannel, MediaOperation, MediaPlatform } from './media-api/types.ts'

export const name = 'awbotdsh-api-link'

/** 各模块与两个外部实现的依赖面并集；Cordis 按服务名等待，重复项无副作用。 */
export const inject: string[] = Array.from(new Set([
  ...compose.inject,
  ...media.inject,
  ...api.inject,
  ...aiSurface.aiSurfaceInject,
  ...browser.browserInject,
]))

/**
 * 装配本插件。
 * @param ctx - Host context。
 * @param config - 已解析的 Config（schema 与同形类型在 `./config.ts`），volatile 字段是实时引用。
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  // 先搬旧配置，再用搬到的值装配：volatile 引用要等重载才更新，同 tick 直接读会拿到默认值。
  const migrated = await runConfigMigration(ctx)
  await compose.apply(ctx, config.digitalAssets)
  // 「AI 处理」面（原独立插件）：页面往返路由与观察/动作工具。
  aiSurface.applyAiSurface(ctx)
  // 浏览器与 RPA（原独立插件）：/api/awbotdsh-browser 路由、工具、内核与扩展运行时。
  await browser.applyBrowser(ctx)
  media.apply(ctx)
  await api.apply(ctx, config, name)
  mountMcp(ctx, resolveMountConfig(migrated, { path: config.path.get(), consent: config.consent.get() }))
  await mountRemote(ctx)
}

/**
 * 把 `awbotdsh-mcp` 与 `media-api` 的旧配置搬进本插件命名空间。
 *
 * 用 `prepareDocument()` 定位档案原文而不是 `readDocument()`：后者返回脱敏且有界的
 * 内容，会剥掉当前 schema 不认识的历史条目，恰好就是我们要读的那些。
 * 失败只记日志：搬迁不成功不能挡住插件启动。
 */
async function runConfigMigration(ctx: Context): Promise<Record<string, unknown>> {
  const settings = ctx.get('settings')
  if (settings === undefined) return {}
  try {
    const path = await settings.prepareDocument()
    const report = await migrateLegacyConfig({
      readDocument: () => readFile(path, 'utf8'),
      replace: patch => settings.mutate('awbotdsh-api-link', Object.entries(patch).map(([key, value]) => ({ op: 'set', path: [key], value }))),
    })
    if (report.moved.length) ctx.logger.info(`平台接入：已搬迁旧配置 ${report.moved.join(', ')}（来源 ${report.found.join(', ')}）`)
    return report.values
  } catch (error) {
    ctx.logger.warn(`平台接入：旧配置搬迁跳过（${error instanceof Error ? error.message : String(error)}）`)
    return {}
  }
}
