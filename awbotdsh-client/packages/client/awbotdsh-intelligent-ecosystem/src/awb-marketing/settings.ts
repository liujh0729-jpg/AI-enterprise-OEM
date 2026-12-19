import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { GEO_PLATFORMS } from './constants.ts'
import { asText } from './geo.ts'
import type { MarketingSettings, TextSelection, WechatMpConfig } from './types.ts'
import { readJsonFile, writeJsonFile } from '../shared/json-store.ts'

/** DSH 数据目录；与宿主其它插件保持同一约定。 */
export function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

const ECOSYSTEM_ROOT = 'awbotdsh-ecosystem'
const LEGACY_ROOT = 'awbotdsh-marketing'
let migrated = false

/** 旧营销插件目录一次性并入生态根；新目录已存在时不覆盖，复制失败则继续使用旧目录。 */
function migrateLegacyRoot (): void {
  if (migrated) return
  migrated = true
  const target = join(dshHome(), ECOSYSTEM_ROOT, 'marketing')
  const legacy = join(dshHome(), LEGACY_ROOT)
  if (!existsSync(legacy) || existsSync(target)) return
  try {
    mkdirSync(dirname(target), { recursive: true })
    cpSync(legacy, target, { recursive: true })
  } catch {
    // 迁移失败时保留旧目录，插件继续可用；下一次启动还会重试。
    migrated = false
  }
}

/** 本插件的数据根目录：统一在 $DSH_HOME/awbotdsh-ecosystem/marketing。 */
export function pluginRoot(): string {
  migrateLegacyRoot()
  const target = join(dshHome(), ECOSYSTEM_ROOT, 'marketing')
  const legacy = join(dshHome(), LEGACY_ROOT)
  return existsSync(target) || !existsSync(legacy) ? target : legacy
}

export function settingsFile(): string {
  return join(pluginRoot(), 'settings.json')
}

export function storeFile(): string {
  return join(pluginRoot(), 'store.json')
}

export function defaultSettings(): MarketingSettings {
  return {
    appearance: 'follow',
    parserSelection: null,
    modelBindings: {},
    wechat: { appId: '', author: '', thumbMediaId: '' },
    objectionPush: { wecomWebhookRef: 'OBJECTION_WECOM_WEBHOOK' },
  }
}

function cleanText(value: unknown, max: number): string {
  return asText(value).replace(/\s+/g, ' ').trim().slice(0, max)
}

function selectionOf(value: unknown): TextSelection | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const provider = cleanText(row.provider, 200)
  const model = cleanText(row.model, 200)
  return provider && model ? { provider, model } : null
}

function wechatOf(value: unknown, base: WechatMpConfig): WechatMpConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return base
  const row = value as Record<string, unknown>
  return {
    appId: row.appId === undefined ? base.appId : cleanText(row.appId, 64),
    author: row.author === undefined ? base.author : cleanText(row.author, 120),
    thumbMediaId: row.thumbMediaId === undefined ? base.thumbMediaId : cleanText(row.thumbMediaId, 200),
  }
}

/** 设置只做结构性校验；模型是否存在由宿主网关在调用时判定。 */
export function normalizeSettings(raw: unknown, base: MarketingSettings = defaultSettings()): MarketingSettings {
  const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const bindings: Record<string, TextSelection> = {}
  const rawBindings = input.modelBindings && typeof input.modelBindings === 'object'
    ? input.modelBindings as Record<string, unknown>
    : {}
  for (const platform of GEO_PLATFORMS) {
    const picked = selectionOf(rawBindings[platform])
    if (picked) bindings[platform] = picked
  }
  const push = input.objectionPush && typeof input.objectionPush === 'object' && !Array.isArray(input.objectionPush)
    ? input.objectionPush as Record<string, unknown>
    : {}
  const wecomWebhookRef = cleanText(push.wecomWebhookRef, 120) || base.objectionPush?.wecomWebhookRef || 'OBJECTION_WECOM_WEBHOOK'
  return {
    appearance: input.appearance === 'light' || input.appearance === 'dark' || input.appearance === 'follow' ? input.appearance : (base.appearance ?? 'follow'),
    parserSelection: input.parserSelection === undefined ? base.parserSelection : selectionOf(input.parserSelection),
    modelBindings: bindings,
    wechat: wechatOf(input.wechat, base.wechat),
    objectionPush: { wecomWebhookRef },
    // hub 设置由 hub-settings 归一化；这里只保留可序列化的对象，避免旧数据被整段丢弃。
    ...(input.hub && typeof input.hub === 'object' && !Array.isArray(input.hub)
      ? { hub: input.hub as Record<string, unknown> }
      : base.hub === undefined ? {} : { hub: base.hub }),
  }
}

export async function loadSettings(): Promise<MarketingSettings> {
  const raw = await readJsonFile(settingsFile())
  return raw === null ? defaultSettings() : normalizeSettings(raw)
}

/** 原子写入设置；文件权限仅当前用户可读。 */
export async function saveSettings(next: MarketingSettings): Promise<MarketingSettings> {
  const clean = normalizeSettings(next)
  await writeJsonFile(settingsFile(), clean)
  return clean
}
