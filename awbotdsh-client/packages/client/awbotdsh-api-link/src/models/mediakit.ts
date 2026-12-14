/**
 * 火山引擎 AI MediaKit 作为 DSH 第三方模型提供商的注册与凭据解析。
 *
 * MediaKit 是媒体处理提供商，不是聊天模型：它在「设置 → 模型 → 第三方模型提供商」
 * 里作为一条可添加的目录条目出现，用户选中后只填 API Key；档案只记录凭据引用
 * （`apiKeyEnv`），Key 本身只进本机凭据库。文档格式与 `awbotdsh-api-link` 设置
 * 命名空间的 `mediaProviders` 字段同形，成片画质增强与多模态工具都从这里解析凭据。
 *
 * 兼容既有部署：没有添加提供商时，仍按 `VOLCENGINE_MEDIAKIT_API_KEY` →
 * `VOLCENGINE_API_KEY` 的旧顺序解析环境变量/凭据。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { LlmConfigurableProvider } from '@deepseek-ai/dsh-llm'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { recordOf, strOf } from '../core/json.js'

/** 模型页目录里的提供商 id，也是 `mediaProviders` 字典的键。 */
export const MEDIAKIT_PROVIDER_ID = 'volcengine-mediakit'
/** 模型页目录里显示的名称。 */
export const MEDIAKIT_DISPLAY_NAME = '火山引擎 AI MediaKit'
/** 保存 MediaKit 档案的设置命名空间；同一命名空间里的 `mediaProviders` 持有档案。 */
export const MEDIAKIT_SETTINGS_NS = 'awbotdsh-api-link'
/** 档案在设置命名空间里的路径。 */
export const MEDIAKIT_SETTINGS_PATH: readonly string[] = ['mediaProviders', MEDIAKIT_PROVIDER_ID]
/** 模型页写入的凭据引用：由路由 id 推导，与旧面板写入的专用 Key 同名。 */
export const MEDIAKIT_API_KEY_REF = 'VOLCENGINE_MEDIAKIT_API_KEY'
/** 旧部署使用的通用火山 Key；提供商的引用不可用时才回退到它。 */
export const MEDIAKIT_LEGACY_API_KEY_REF = 'VOLCENGINE_API_KEY'
/** 目录条目：媒体提供商只持有凭据，不声明任何聊天模型。 */
export const MEDIAKIT_DIRECTORY_ENTRY: LlmConfigurableProvider = {
  provider: MEDIAKIT_PROVIDER_ID,
  displayName: MEDIAKIT_DISPLAY_NAME,
  settingsNs: MEDIAKIT_SETTINGS_NS,
  settingsPath: [...MEDIAKIT_SETTINGS_PATH],
}

/** 缺少凭据时的可操作错误：指向模型页，并说明旧环境变量仍然有效。 */
export const MEDIAKIT_MISSING_MESSAGE = '尚未配置火山引擎 AI MediaKit 凭据：请在「设置 → 模型 → 第三方模型提供商」'
  + `添加「${MEDIAKIT_DISPLAY_NAME}」并填写 API Key（也兼容环境变量`
  + ` ${MEDIAKIT_API_KEY_REF} / ${MEDIAKIT_LEGACY_API_KEY_REF}）后重试`

/**
 * 把 MediaKit 目录条目注册给模型页。
 *
 * 注册是 effect：插件卸载时条目随之撤销。另一处已声明同名路由时只记警告，
 * 不阻断本插件——模型页仍会显示那条路由。
 * @param ctx - Host 上下文，需已注入 `llm` 服务。
 */
export function registerMediaKitProvider(ctx: Context): void {
  ctx.effect(() => {
    try {
      return ctx.llm.registerConfigurableProviders([MEDIAKIT_DIRECTORY_ENTRY])
    } catch (error: unknown) {
      ctx.logger.warn(`火山引擎 AI MediaKit 提供商注册失败：${strOf(error instanceof Error ? error.message : error)}`)
      return () => undefined
    }
  }, 'awbotdsh-api-link: MediaKit provider directory')
}

/**
 * 读已添加 MediaKit 提供商在设置里声明的凭据引用。
 * @param host - Host 上下文；设置服务不在拓扑里时返回 undefined。
 * @returns 档案的 `apiKeyEnv`，未添加或未声明时 undefined。
 */
export function mediaKitProviderRef(host: Context): Promise<string | undefined> {
  const settings = host.get('settings')
  if (settings === undefined) return Promise.resolve(undefined)
  try {
    const row = settings.describe().find(entry => entry.ns === MEDIAKIT_SETTINGS_NS)
    const profile = recordOf(recordOf(row?.value).mediaProviders)[MEDIAKIT_PROVIDER_ID]
    const ref = strOf(recordOf(profile).apiKeyEnv).trim()
    return Promise.resolve(ref.length > 0 ? ref : undefined)
  } catch {
    /* 设置未就绪：按未添加处理，下一步的回退链仍然覆盖旧部署。 */
    return Promise.resolve(undefined)
  }
}

/** 一次凭据解析的结果：命中的引用、明文（只在调用方内使用）与来源。 */
export interface MediaKitCredential {
  readonly ref: string
  readonly value: string
  /** `provider` 表示来自模型页添加的提供商档案，`credential` 表示旧凭据/环境变量。 */
  readonly source: 'provider' | 'credential'
}

/**
 * 解析成片画质增强使用的 MediaKit Key。
 *
 * 顺序：提供商档案的 `apiKeyEnv` → `VOLCENGINE_MEDIAKIT_API_KEY` → `VOLCENGINE_API_KEY`。
 * @param ctx - Host 上下文，提供设置与凭据服务。
 * @returns 命中的凭据引用、值与来源。
 * @throws 三个来源都没有值时抛出指向模型页的可操作错误。
 */
export async function resolveMediaKitKey(ctx: Context): Promise<MediaKitCredential> {
  const named = await mediaKitProviderRef(ctx)
  const candidates: Array<readonly [string, MediaKitCredential['source']]> = []
  if (named !== undefined) candidates.push([named, 'provider'])
  for (const ref of [MEDIAKIT_API_KEY_REF, MEDIAKIT_LEGACY_API_KEY_REF] as const) {
    if (ref !== named) candidates.push([ref, 'credential'])
  }
  for (const [ref, source] of candidates) {
    const resolved = await ctx.credentials.resolve(credentialRef(ref)).catch(() => undefined)
    const value = strOf(resolved?.value).trim()
    if (value.length > 0) return { ref, value, source }
  }
  throw new Error(MEDIAKIT_MISSING_MESSAGE)
}
