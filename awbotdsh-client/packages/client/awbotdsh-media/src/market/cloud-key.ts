/**
 * Comfy Cloud API Key 的凭据通道：保存进本机凭据库，状态只回掩码。
 *
 * Key 用于云端工作流来源（Comfy Cloud 创意社区）；本机 ComfyUI 来源不需要它。
 * 明文只在保存与请求时短暂存在，不写日志、不进设置文件。
 */
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { Context } from '@deepseek-ai/cordis'
import type { CloudKeyStatus } from '../contract/market.js'

const REF = credentialRef('COMFY_CLOUD_API_KEY')

/** Key 形状：非空、无空白、8–512 位。 */
export function checkCloudKey(value: unknown): string {
  const key = typeof value === 'string' ? value.trim() : ''
  if (key.length < 8 || key.length > 512 || /\s/u.test(key)) throw new Error('Comfy Cloud API Key 格式不正确：不能为空、不含空白字符，长度 8–512')
  return key
}

/** 读取 Key 状态（只读，不返回明文）。 */
export async function cloudKeyStatus(ctx: Context): Promise<CloudKeyStatus> {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) return { configured: false, masked: '' }
  const info = await credentials.describe(REF).catch(() => null)
  return { configured: info?.configured === true, masked: info?.masked || '' }
}

/** 保存 Key 到本机凭据库。 */
export async function saveCloudKey(ctx: Context, value: unknown): Promise<CloudKeyStatus> {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) throw new Error('凭据服务不可用，无法保存 Comfy Cloud API Key')
  await credentials.set(REF, checkCloudKey(value))
  return cloudKeyStatus(ctx)
}

/** 清除已保存的 Key。 */
export async function clearCloudKey(ctx: Context): Promise<CloudKeyStatus> {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) throw new Error('凭据服务不可用，无法清除 Comfy Cloud API Key')
  await credentials.unset(REF).catch(() => undefined)
  return cloudKeyStatus(ctx)
}

/** 取出明文 Key 供请求使用；未设置时返回空串。 */
export async function resolveCloudKey(ctx: Context): Promise<string> {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) return ''
  const value = await credentials.resolve(REF).catch(() => undefined)
  return typeof value === 'string' ? value : ''
}
