import { cpSync, existsSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { COLLECTION_LIMITS } from './constants.ts'
import type { InsightSettings, TextSelection } from './types.ts'
import { readJsonFile, writeJsonFile } from './shared/json-store.ts'

/** DSH 数据目录；与宿主其它插件保持同一约定。 */
export function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

export const DATA_DIR = 'awbotdsh-intelligent-work'
export const LEGACY_DATA_DIR = 'awbotdsh-insight'

/** 本插件的数据根目录（插件改名后的新目录）。 */
export function pluginRoot(): string {
  return join(dshHome(), DATA_DIR)
}

/**
 * 插件改名后的一次性数据迁移：新目录不存在、旧目录存在时把旧目录搬过来，
 * 迁移失败（如跨盘 rename 受限）时退化为复制并保留旧目录，避免丢数据。
 */
export function migrateLegacyDataDir(): void {
  const home = dshHome()
  const next = join(home, DATA_DIR)
  const prev = join(home, LEGACY_DATA_DIR)
  if (existsSync(next) || !existsSync(prev)) return
  try {
    renameSync(prev, next)
  } catch {
    cpSync(prev, next, { recursive: true })
  }
}

export function settingsFile(): string {
  return join(pluginRoot(), 'settings.json')
}

export function storeFile(): string {
  return join(pluginRoot(), 'store.json')
}

export function reportsDir(): string {
  return join(pluginRoot(), 'reports')
}

export function defaultSettings(): InsightSettings {
  return {
    appearance: 'follow',
    parserSelection: null,
    collectionEnabled: true,
    autoCollectEnabled: true,
    maxItemsPerRun: 10,
    mediaApiEnabled: false,
  }
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function selectionOf(value: unknown): TextSelection | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const provider = text(row.provider, 200)
  const model = text(row.model, 200)
  return provider && model ? { provider, model } : null
}

/** 设置只做结构性校验；模型是否存在由宿主网关在调用时判定。 */
export function normalizeSettings(raw: unknown, base: InsightSettings = defaultSettings()): InsightSettings {
  const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const max = Number(input.maxItemsPerRun)
  return {
    appearance: input.appearance === 'light' || input.appearance === 'dark' || input.appearance === 'follow' ? input.appearance : (base.appearance ?? 'follow'),
    parserSelection: input.parserSelection === undefined ? base.parserSelection : selectionOf(input.parserSelection),
    collectionEnabled: input.collectionEnabled === undefined ? base.collectionEnabled : input.collectionEnabled === true,
    autoCollectEnabled: input.autoCollectEnabled === undefined ? base.autoCollectEnabled : input.autoCollectEnabled === true,
    maxItemsPerRun: Number.isFinite(max)
      ? Math.min(COLLECTION_LIMITS.maxItemsPerRunLimit, Math.max(1, Math.floor(max)))
      : base.maxItemsPerRun,
    mediaApiEnabled: input.mediaApiEnabled === undefined ? base.mediaApiEnabled : input.mediaApiEnabled === true,
  }
}

export async function loadSettings(): Promise<InsightSettings> {
  const raw = await readJsonFile(settingsFile())
  return raw === null ? defaultSettings() : normalizeSettings(raw)
}

/** 原子写入设置；文件权限仅当前用户可读。 */
export async function saveSettings(next: InsightSettings): Promise<InsightSettings> {
  const clean = normalizeSettings(next)
  await writeJsonFile(settingsFile(), clean)
  return clean
}
