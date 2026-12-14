import type { Context } from '@deepseek-ai/cordis'
import {
  createLlmRunner as createSharedLlmRunner,
  isPlatformProviderId,
  parseJsonReply,
  type CompleteInput,
  type LlmRunnerOptions,
  type ModelOption,
} from '../llm.ts'
import type { MarketingSettings, TextSelection } from './types.ts'

export type { CompleteInput, ModelOption }
export { isPlatformProviderId, parseJsonReply }

export interface ProviderOption {
  id: string
  name: string
  models: ModelOption[]
  /** platform＝AWBotDSH 连接平台后同步的「模型设置」渠道；local＝本机自己加的非平台供应商。 */
  source: 'platform' | 'local'
}

export interface ModelCatalog {
  providers: ProviderOption[]
  defaultSelection: TextSelection | null
}

export interface LlmRunner {
  catalog(): Promise<ModelCatalog>
  /** 显式选择优先；否则用设置里的解析模型；再回退宿主默认模型。 */
  selection(preferred?: TextSelection | null): TextSelection
  complete(input: CompleteInput, preferred?: TextSelection | null): Promise<string>
  json(input: CompleteInput, preferred?: TextSelection | null): Promise<unknown>
}

/**
 * 营销侧的模型网关入口：调用共享封装并固定开启续写与 platform/local 标注，
 * 保留本目录既有消费方的类型面（source 必填、专属未配置文案）。
 */
export function createLlmRunner(ctx: Context, readSettings: () => MarketingSettings): LlmRunner {
  const options: LlmRunnerOptions = {
    continuation: true,
    labelProviderSource: true,
    selectionHint: '尚未配置文本模型：请先在平台「模型服务 → 模型设置」配置渠道，连接 AWBotDSH 后到「营销工具 → GEO → 模型绑定」同步平台模型并绑定',
  }
  const shared = createSharedLlmRunner(ctx, () => readSettings(), options)
  return {
    selection: preferred => shared.selection(preferred),
    complete: (input, preferred) => shared.complete(input, preferred),
    json: (input, preferred) => shared.json(input, preferred),
    catalog: async () => {
      const catalog = await shared.catalog()
      return {
        defaultSelection: catalog.defaultSelection,
        providers: catalog.providers.map(provider => ({
          id: provider.id,
          name: provider.name,
          models: provider.models,
          source: provider.source ?? (isPlatformProviderId(provider.id) ? 'platform' : 'local'),
        })),
      }
    },
  }
}
