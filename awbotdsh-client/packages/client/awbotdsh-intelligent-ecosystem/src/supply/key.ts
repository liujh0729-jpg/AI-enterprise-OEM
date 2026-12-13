import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import type { Context } from '@deepseek-ai/cordis'
import { SupplyKeyRequiredError, SupplyError } from './errors.ts'

/** 与 `awbotdsh-aipdd` 共用的 AIPDD Key 凭据名：客户只需填写一次。 */
export const AIPDD_KEY_REF = 'AIPDD_API_KEY'
export const AIWORKIN_DEFAULT_BASE_URL = 'https://api.aiworkin.com'

/** 平台地址可私有部署；只接受 http/https，非法值直接报错，避免把 Key 发到意外主机。 */
export function platformBaseUrl(): string {
  const raw = (process.env.AIWORKIN_BASE_URL || AIWORKIN_DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new SupplyError('AIWORKIN_BASE_URL 不是合法地址', 'CONFIG_INVALID', 500)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SupplyError('AIWORKIN_BASE_URL 只支持 http/https', 'CONFIG_INVALID', 500)
  }
  return raw
}

export function platformMcpUrl(): string {
  return `${platformBaseUrl()}/mcp`
}

export function maskKey(key: string): string {
  const clean = key.trim()
  return clean.length <= 7 ? 'sk-****' : `${clean.slice(0, 3)}****${clean.slice(-4)}`
}

/** 每次操作重新解析，Key 变更立即生效；未配置时抛出可识别的门槛错误。 */
export async function resolveSupplyKey(ctx: Context): Promise<string> {
  const value = await resolveCredentialRef(ctx, credentialRef(AIPDD_KEY_REF)).catch(() => undefined)
  const key = (value || '').trim()
  if (!key) throw new SupplyKeyRequiredError()
  return key
}

export async function describeSupplyKey (ctx: Context): Promise<{ configured: boolean; masked: string; source: string }> {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) return { configured: false, masked: '', source: '' }
  try {
    const info = await credentials.describe(credentialRef(AIPDD_KEY_REF))
    if (!info.configured) return { configured: false, masked: '', source: '' }
    const value = await resolveCredentialRef(ctx, credentialRef(AIPDD_KEY_REF))
    return {
      configured: true,
      masked: value ? maskKey(value) : (info.masked || ''),
      source: info.source || '',
    }
  } catch {
    return { configured: false, masked: '', source: '' }
  }
}
