/**
 * AWBotDSH 平台接入（API 与平台连接）：一个插件入口，六个内部模块。
 *
 * 只有本文件是 Cordis 插件定义；platform / media / api 是装配函数，
 * mcp / remote 是外部实现的组合点。这样配置命名空间只有一个
 * （`awbotdsh-api-link`），而各模块的失败仍然彼此隔离。
 *
 * 组合而非复制：MCP 网关与 Remote bundle 保留各自实现，本包只在装配时挂子 fiber，
 * 上游修复照常生效，任一外部实现启动失败都不会把整张卡打死。
 */
import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import * as api from './api/index.ts'
import * as media from './media/index.ts'
import { readFile } from 'node:fs/promises'
import { mountMcp, resolveMountConfig } from './mcp/mount.ts'
import { migrateLegacyConfig } from './host/config-migration.ts'
import * as platform from './platform/index.ts'
import { mountRemote } from './remote/mount.ts'

import type { AWBotDSHEnvironmentService, PlatformModelService } from './platform/index.ts'
import type { DigitalAssetsConfig } from './platform/assets-service.ts'
import type { AipddMediaService } from './media/index.ts'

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
  }
}

/** 对外类型面：drama 等消费方按 Cordis 服务名取 aipddMedia，类型从这里取，不再指向被合并的旧包。 */
export type { AipddMediaService } from './media/index.ts'
export type { MediaApiService } from './api/service.ts'
export type { MediaCallResult, MediaChannel, MediaOperation, MediaPlatform } from './api/types.ts'

export const name = 'awbotdsh-api-link'

/** 各模块与两个外部实现的依赖面并集；Cordis 按服务名等待，重复项无副作用。 */
export const inject: string[] = Array.from(new Set([
  ...platform.inject,
  ...media.inject,
  ...api.inject,
]))

/** 与 Host Config 同形的接口类型：volatile 字段在 Host 侧是实时引用。 */
export interface Config {
  /** 通道偏好：auto（已绑定平台则平台优先，否则 AIPDD 优先）或显式 points / awcoin。 */
  billing: Volatile<'auto' | 'points' | 'awcoin'>
  /** 接口能力总开关。 */
  enabled: Volatile<boolean>
  /** 是否在每次调用末尾附成本说明。 */
  showCost: Volatile<boolean>
  /** 本地 MCP 端点路径（原 awbotdsh-mcp 配置项）。 */
  path: Volatile<string>
  /** 外部 MCP 客户端调用工具时的授权方式（原 awbotdsh-mcp 配置项）。 */
  consent: Volatile<string>
  /** 数字资产：本地同步文件夹与云端资产来源（平台或一家 OSS）。 */
  digitalAssets: Volatile<DigitalAssetsConfig>
}

/**
 * 五项 volatile 即时生效。
 *
 * MCP 的 path / consent 原本是静态配置：合并后必须变成可写项，否则
 * ① 升级时无法把用户旧值搬进新命名空间（settings 只允许写 volatile），
 * ② 用户要改端点只能去编辑 profile 档案。
 */
export const Config = z.object({
  billing: z.union([z.const('auto'), z.const('points'), z.const('awcoin')]).default('auto').volatile(),
  enabled: z.boolean().default(true).volatile(),
  showCost: z.boolean().default(true).volatile(),
  path: z.string().default('/mcp').volatile(),
  consent: z.string().default('elicit').volatile(),
  digitalAssets: z.object({
    /** 本地数字资产根文件夹（绝对路径；空表示未选择）。 */
    localRoot: z.string().default(''),
    /** 已废弃：旧版多文件夹列表。保留解析是为了旧档案能加载，首次保存根目录时清空。 */
    localRoots: z.array(z.string()).default([]),
    /** 开通 P2P 数字资产网络：开通后才能搜索并下载别人共享的资产。 */
    p2pEnabled: z.boolean().default(false),
    /** 云端资产来源：平台数字资产或一家 OSS，同一时间只有一个生效。 */
    cloudSource: z.union([z.const('platform'), z.const('aliyun'), z.const('tencent'), z.const('volcengine')]).default('platform'),
    /** 各 OSS 来源的连接配置；AccessKeySecret 不在这里，只进凭据库。 */
    oss: z.dict(z.object({
      region: z.string().default(''),
      endpoint: z.string().default(''),
      bucket: z.string().default(''),
      prefix: z.string().default(''),
      accessKeyId: z.string().default(''),
    })).default({}),
  }).default({}).volatile(),
})

/**
 * 装配本插件。
 * @param ctx - Host context。
 * @param config - 已解析的 Config，volatile 字段是实时引用。
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  // 先搬旧配置，再用搬到的值装配：volatile 引用要等重载才更新，同 tick 直接读会拿到默认值。
  const migrated = await runConfigMigration(ctx)
  await platform.apply(ctx as never, config.digitalAssets)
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
