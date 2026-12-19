/**
 * 系统设置：外观、下载目录、AI 模型（由用户从 AWBotDSH 模型网关选择）、
 * 内置浏览器与 MCP 状态。
 *
 * 设置项写在营销设置的 hub 段里（随 settings.json 持久化）；
 * 模型列表来自宿主 ctx.llm（listProviders / listModels），面板用 provider::model 提交。
 */
import type { HubModule } from './hub.ts'

export interface HubSettingsSection {
  theme: 'day' | 'night' | 'system'
  density: 'comfortable' | 'compact'
  reduceMotion: boolean
  reduceTransparency: boolean
  downloadDir: string
  videoQuality: string
  saveCover: boolean
  defaultModel: string
  mcpEnabled: boolean
  /** 嗅探的域名拦截规则（多行）：`*`、`*.qq.com`、`!static.qq.com`。 */
  domainRules: string
}

export const DEFAULT_HUB_SETTINGS: HubSettingsSection = {
  theme: 'system',
  density: 'comfortable',
  reduceMotion: false,
  reduceTransparency: false,
  downloadDir: '',
  videoQuality: 'original',
  saveCover: true,
  defaultModel: '',
  mcpEnabled: true,
  domainRules: '',
}

export interface SettingsBridge {
  read: () => Promise<HubSettingsSection>
  write: (patch: Partial<HubSettingsSection>) => Promise<HubSettingsSection>
  models: () => Promise<unknown>
  assetRoot: () => Promise<string>
  browserAvailable: () => boolean
  mcpTools: () => unknown
}

export function createSettingsModule (bridge: SettingsBridge): HubModule {
  return {
    name: 'settings',
    actions: ['settings'],
    read: async (_deps, action) => {
      if (action === 'settings') {
        const [current, models, assetRoot] = await Promise.all([
          bridge.read(),
          bridge.models().catch(() => ({ providers: [] })),
          bridge.assetRoot().catch(() => ''),
        ])
        return {
          settings: current,
          models,
          assetRoot,
          browser: { available: bridge.browserAvailable() },
          mcp: { tools: bridge.mcpTools() },
        }
      }
      throw new Error('接口不存在')
    },
    write: async (_deps, action, body) => {
      if (action === 'settings/save') {
        const patch: Partial<HubSettingsSection> = {}
        const fields = ['theme', 'density', 'downloadDir', 'videoQuality', 'defaultModel', 'domainRules'] as const
        for (const key of fields) if (typeof body[key] === 'string') (patch as Record<string, unknown>)[key] = body[key]
        for (const key of ['reduceMotion', 'reduceTransparency', 'saveCover', 'mcpEnabled'] as const) {
          if (typeof body[key] === 'boolean') (patch as Record<string, unknown>)[key] = body[key]
        }
        return bridge.write(patch)
      }
      throw new Error('接口不存在')
    },
  }
}

export function normalizeHubSettings (raw: unknown): HubSettingsSection {
  const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const text = (key: string): string => typeof input[key] === 'string' ? input[key] as string : String(DEFAULT_HUB_SETTINGS[key as keyof HubSettingsSection] ?? '')
  const flag = (key: keyof HubSettingsSection): boolean => typeof input[key] === 'boolean' ? input[key] as boolean : DEFAULT_HUB_SETTINGS[key] as boolean
  return {
    theme: (['day', 'night', 'system'] as const).includes(input.theme as 'day') ? input.theme as HubSettingsSection['theme'] : DEFAULT_HUB_SETTINGS.theme,
    density: input.density === 'compact' ? 'compact' : 'comfortable',
    reduceMotion: flag('reduceMotion'),
    reduceTransparency: flag('reduceTransparency'),
    downloadDir: text('downloadDir'),
    videoQuality: text('videoQuality') || 'original',
    saveCover: flag('saveCover'),
    defaultModel: text('defaultModel'),
    mcpEnabled: flag('mcpEnabled'),
    domainRules: text('domainRules'),
  }
}
