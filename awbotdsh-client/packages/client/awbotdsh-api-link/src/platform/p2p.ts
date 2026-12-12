import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import {

  loadP2PEnvSettings,
  p2pEnvSettingsFile,
  saveP2PEnvSettings,
  type P2PEnvSettings,
} from '@deepseek-ai/dsh-p2p-core'
import { strOf } from '../narrow.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    p2pEnv: P2PEnvService
  }
}

/** 配对密钥的凭据名；环境变量 AWBOTDSH_P2P_PAIRING_KEY 仅作兜底。 */
export const P2P_PAIRING_KEY_REF = 'AWBOTDSH_P2P_PAIRING_KEY'

/**
 * 环境级 P2P 配置的共享服务。持有当前快照并提供合并写入，
 * 供设置页、其它插件与技能通过 `ctx.p2pEnv` 统一访问。
 */
export class P2PEnvService extends Service {
  private value: P2PEnvSettings

  constructor(ctx: Context, initial: P2PEnvSettings) {
    super(ctx, 'p2pEnv')
    this.value = initial
  }

  /** 当前配置快照。 */
  get(): P2PEnvSettings {
    return { ...this.value, bootstrap: [...this.value.bootstrap] }
  }

  /** 合并并持久化，返回写入后的配置。 */
  async update(patch: Partial<P2PEnvSettings>): Promise<P2PEnvSettings> {
    this.value = await saveP2PEnvSettings({ ...this.value, ...patch })
    return this.get()
  }

  /** 外部（如大数据插件）直接改了共享文件后重新载入。 */
  async reload(): Promise<P2PEnvSettings> {
    this.value = await loadP2PEnvSettings()
    return this.get()
  }
}

export interface P2PState {
  settings: P2PEnvSettings
  settingsFile: string
  pairing: { configured: boolean; masked: string; source: 'credential' | 'env' | 'state-dir' | 'none' }
  reachable: { ok: boolean; detail: string; checkedAt: string }
}

function mask(value: string): string {
  if (!value) return ''
  return value.length <= 6 ? '••••' : `${value.slice(0, 2)}••••${value.slice(-2)}`
}

/** 环境变量 / 状态目录里的兜底密钥，仅在凭据服务未配置时使用。 */
function fallbackPairingKey(): { key: string; source: 'env' | 'state-dir' | 'none' } {
  const direct = strOf(process.env.AWBOTDSH_P2P_PAIRING_KEY || process.env.P2P_SVC_PAIRING_KEY).trim()
  if (direct) return { key: direct, source: 'env' }
  for (const dir of [process.env.AWBOTDSH_P2P_STATE_DIR, process.env.P2P_SVC_STATE_DIR]) {
    if (!dir) continue
    try {
      const key = readFileSync(join(dir, 'pairing.key'), 'utf8').trim()
      if (key) return { key, source: 'state-dir' }
    } catch {
      // 状态目录里没有 pairing.key：继续尝试下一个
    }
  }
  return { key: '', source: 'none' }
}

async function describePairing(ctx: Context): Promise<P2PState['pairing']> {
  try {
    const info = await ctx.credentials.describe(credentialRef(P2P_PAIRING_KEY_REF))
    if (info.configured) return { configured: true, masked: mask(info.masked || '••••'), source: 'credential' }
  } catch {
    // 凭据服务不可用时退回环境变量
  }
  const fallback = fallbackPairingKey()
  return { configured: fallback.source !== 'none', masked: mask(fallback.key), source: fallback.source }
}

/** 实际可用的配对密钥：凭据服务优先，环境变量/状态目录兜底。 */
async function pairingKeyOf(ctx: Context): Promise<string> {
  try {
    const value = await resolveCredentialRef(ctx, credentialRef(P2P_PAIRING_KEY_REF))
    if (value) return value
  } catch {
    // 凭据服务不可用：继续用兜底来源
  }
  return fallbackPairingKey().key
}

async function probe(settings: P2PEnvSettings, pairingKey: string): Promise<P2PState['reachable']> {
  const checkedAt = new Date().toISOString()
  const base = settings.controlUrl.replace(/\/+$/, '')
  const headers: Record<string, string> = { accept: 'application/json' }
  // 控制服务要求配对密钥；不带它必然 401。
  if (pairingKey) {
    headers['x-pairing-key'] = pairingKey
    headers['x-p2p-protocol'] = settings.protocol
  }
  try {
    const response = await fetch(`${base}/status`, { headers, signal: AbortSignal.timeout(2500) })
    if (response.ok) return { ok: true, detail: `P2P 服务在线（HTTP ${response.status}）`, checkedAt }
    if (response.status === 401) {
      return {
        ok: false,
        detail: pairingKey
          ? 'P2P 服务拒绝了配对密钥（HTTP 401）：请在下方更新配对密钥'
          : 'P2P 服务需要配对密钥（HTTP 401）：请在下方填写配对密钥',
        checkedAt,
      }
    }
    return { ok: false, detail: `P2P 服务返回 HTTP ${response.status}`, checkedAt }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, detail: `无法连接 ${base}：${message}。请先启动 awbotdsh-p2p 后台服务。`, checkedAt }
  }
}

export async function readP2PState(ctx: Context): Promise<P2PState> {
  const settings = ctx.get('p2pEnv')?.get() ?? await loadP2PEnvSettings()
  const [pairing, pairingKey] = await Promise.all([describePairing(ctx), pairingKeyOf(ctx)])
  return { settings, settingsFile: p2pEnvSettingsFile(), pairing, reachable: await probe(settings, pairingKey) }
}

/** 保存配置；配对密钥只写凭据服务，不回显明文。 */
export async function updateP2PState(ctx: Context, body: Record<string, unknown>): Promise<P2PState> {
  const patch: Partial<P2PEnvSettings> = {}
  for (const key of ['controlUrl', 'protocol', 'bootstrap', 'peerPort', 'peerBind', 'advertiseEndpoint', 'diskBytes', 'contributeBack'] as const) {
    if (body[key] !== undefined) (patch as Record<string, unknown>)[key] = body[key]
  }
  await ctx.p2pEnv.update(patch)
  const pairing = body.pairingKey === undefined ? undefined : strOf(body.pairingKey).trim()
  if (pairing !== undefined) {
    if (pairing) await ctx.credentials.set(credentialRef(P2P_PAIRING_KEY_REF), pairing)
    else await ctx.credentials.unset(credentialRef(P2P_PAIRING_KEY_REF)).catch(() => undefined)
  }
  return readP2PState(ctx)
}
