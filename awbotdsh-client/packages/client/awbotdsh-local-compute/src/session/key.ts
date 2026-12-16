/**
 * AIPDD API Key 的读取：本插件不复制、不存储 Key，
 * 只通过共享凭据服务读取 `AIPDD_API_KEY`（由 awbotdsh-api-link 统一写入）。
 */
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'

/** 与 api-link 共用的凭据名；改名会孤立用户已保存的 Key，所以固定在这里。 */
export const AIPDD_KEY_REF = 'AIPDD_API_KEY'

/** 平台接口根：共享算力会话、心跳与任务上报都走这里，可用环境变量覆盖私有部署。 */
export function aipddPlatformBaseUrl(): string {
  const raw = (process.env.AIPDD_PLATFORM_BASE_URL || 'https://api.aipdd.work').trim().replace(/\/+$/, '')
  const url = new URL(raw)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('AIPDD 平台地址只支持 http/https')
  return raw
}

/**
 * 读取用户当前配置的 AIPDD Key。
 * @param ctx - 带 credentials 服务的宿主上下文。
 * @returns 去空白后的 Key；未配置或读取失败时为空串。
 */
export async function readAipddKey(ctx: Context): Promise<string> {
  try {
    const value = await resolveCredentialRef(ctx, credentialRef(AIPDD_KEY_REF))
    return (value || '').trim()
  } catch {
    // 凭据服务不可用或从未配置：按未配置处理，由界面提示用户去设置。
    return ''
  }
}

/**
 * 掩码：只回显首尾，完整 Key 不进界面、日志或状态文件。
 * @param key - 完整 Key。
 * @returns 形如 `sk-****abcd` 的展示文本。
 */
export function maskKey(key: string): string {
  const clean = key.trim()
  return clean.length <= 7 ? 'sk-****' : `${clean.slice(0, 3)}****${clean.slice(-4)}`
}
