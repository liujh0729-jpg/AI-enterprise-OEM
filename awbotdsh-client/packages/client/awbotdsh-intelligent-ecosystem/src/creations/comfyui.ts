/**
 * 创作域·ComfyUI：连接配置与连通性探测。
 * 配置文件：`$DSH_HOME/awbotdsh-ecosystem/creations/comfyui/settings.json`。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/creations/comfyui
 */
import { join } from 'node:path'
import { readJsonFile, writeJsonFile } from '../shared/json-store.ts'
import { creationRoot } from './settings.ts'
import type { CreationActionContext } from './actions.ts'

export interface ComfyuiSettings {
  /** ComfyUI 服务地址，只接受 http(s)。 */
  serverUrl: string
  /** 进入工作台时是否自动探测连接。 */
  autoConnect: boolean
  /** 请求超时（毫秒，1000–120000）。 */
  timeoutMs: number
}

export const DEFAULT_COMFYUI_SERVER_URL = 'http://127.0.0.1:8188'

export function comfyuiSettingsFile(): string {
  return join(creationRoot(), 'comfyui', 'settings.json')
}

export function defaultComfyuiSettings(): ComfyuiSettings {
  return { serverUrl: DEFAULT_COMFYUI_SERVER_URL, autoConnect: true, timeoutMs: 30000 }
}

function textOf(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value)
}

/** 规范 ComfyUI 配置：URL 只接受 http(s)，超时钳在 1000–120000，非法值回落 base。 */
export function normalizeComfyuiSettings(raw: unknown, base: ComfyuiSettings = defaultComfyuiSettings()): ComfyuiSettings {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const rawUrl = textOf(input.serverUrl, 500).replace(/\/+$/, '')
  const serverUrl = isHttpUrl(rawUrl) ? rawUrl : base.serverUrl
  const timeout = Math.round(Number(input.timeoutMs))
  const timeoutMs = Number.isFinite(timeout) ? Math.min(120000, Math.max(1000, timeout)) : base.timeoutMs
  return {
    serverUrl,
    autoConnect: typeof input.autoConnect === 'boolean' ? input.autoConnect : base.autoConnect,
    timeoutMs,
  }
}

/** 读取 ComfyUI 配置；文件缺失时写入默认值。 */
export async function loadComfyuiSettings(): Promise<ComfyuiSettings> {
  const raw = await readJsonFile(comfyuiSettingsFile())
  if (raw === null) {
    const defaults = defaultComfyuiSettings()
    await writeJsonFile(comfyuiSettingsFile(), defaults)
    return defaults
  }
  return normalizeComfyuiSettings(raw)
}

/** 保存 ComfyUI 配置（只合并已知字段，非法值回落当前值）。 */
export async function saveComfyuiSettings(patch: unknown): Promise<ComfyuiSettings> {
  const current = await loadComfyuiSettings()
  const input = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch as Record<string, unknown> : {}
  const merged = {
    serverUrl: 'serverUrl' in input ? input.serverUrl : current.serverUrl,
    autoConnect: 'autoConnect' in input ? input.autoConnect : current.autoConnect,
    timeoutMs: 'timeoutMs' in input ? input.timeoutMs : current.timeoutMs,
  }
  const next = normalizeComfyuiSettings(merged, current)
  await writeJsonFile(comfyuiSettingsFile(), next)
  return next
}

/** 探测 ComfyUI 连通性：请求 `<serverUrl>/system_stats`，失败时不抛错而是返回可读的原因。 */
export async function probeComfyui(settings: ComfyuiSettings): Promise<{ ok: boolean; serverUrl: string; detail: string }> {
  const serverUrl = settings.serverUrl
  try {
    const response = await fetch(`${serverUrl}/system_stats`, { signal: AbortSignal.timeout(settings.timeoutMs) })
    if (!response.ok) {
      return { ok: false, serverUrl, detail: `无法连接 ComfyUI：HTTP ${response.status}` }
    }
    return { ok: true, serverUrl, detail: 'ComfyUI 已连接' }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, serverUrl, detail: `无法连接 ComfyUI：${message}` }
  }
}

/**
 * 分发 ComfyUI 动作：GET `comfyui/settings`、GET `comfyui/probe`、POST `comfyui/save`。
 * @returns 命中时返回结果；未命中返回 `undefined`。
 */
export async function creationComfyuiAction(ctx: CreationActionContext): Promise<unknown> {
  const { method, action, body } = ctx
  if (method === 'GET') {
    if (action === 'comfyui/settings') return { settings: await loadComfyuiSettings(), file: comfyuiSettingsFile() }
    if (action === 'comfyui/probe') return probeComfyui(await loadComfyuiSettings())
    return undefined
  }
  if (action === 'comfyui/save') return saveComfyuiSettings(body)
  return undefined
}
