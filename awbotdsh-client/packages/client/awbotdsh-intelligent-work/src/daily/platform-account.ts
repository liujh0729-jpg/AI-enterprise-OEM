/**
 * 平台账号连接：统一使用设备绑定（<DSH_HOME>/awbotdsh-link/link.json 的 baseUrl 与 userToken），
 * 供云端多维表格等平台接口使用；不另存令牌，也不写日志。
 *
 * 绑定与登录在「设置 → 账号与余额」完成（awbotdsh-link 插件负责）。
 */
import { isBound, readDeviceBinding } from '../knowledge/device-binding.ts'
import { num, record, strOf, text } from '../knowledge/narrow.ts'

/** 平台接口错误的统一形态：code 便于界面分支，guidance 是可行动提示。 */
export class PlatformAccountError extends Error {
  constructor(readonly code: string, message: string, readonly guidance = '') {
    super(message)
    this.name = 'PlatformAccountError'
  }
}

const REQUIRED_GUIDANCE = '请先到「设置 → 账号与余额」完成设备绑定（云端多维表格与招标数据保存在平台时需要登录）。'

/**
 * 平台 JSON 调用：Bearer 设备绑定令牌，401 明确提示重新绑定；返回信封里的 data。
 * @param pathname - 以 / 开头的平台路径，如 /api/backend/enterprise/data-tables。
 * @param init - 额外请求参数（method/body）。
 */
export async function platformCall(pathname: string, init: RequestInit = {}): Promise<unknown> {
  const binding = await readDeviceBinding()
  if (!isBound(binding)) throw new PlatformAccountError('PLATFORM_LOGIN_REQUIRED', '设备尚未绑定', REQUIRED_GUIDANCE)
  let res: Response
  try {
    res = await fetch(`${binding.baseUrl}${pathname}`, {
      ...init,
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${binding.userToken}`,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...record(init.headers),
      },
      signal: AbortSignal.timeout(30_000),
    })
  } catch (error) {
    throw new PlatformAccountError('PLATFORM_UNREACHABLE', `平台不可达：${error instanceof Error ? error.message : String(error)}`, '检查网络与平台地址后重试。')
  }
  const parsed: unknown = await res.json().catch(() => null)
  const data = record(parsed)
  if (res.status === 401) throw new PlatformAccountError('PLATFORM_LOGIN_EXPIRED', '设备绑定已失效', '请到「设置 → 账号与余额」重新完成设备绑定。')
  if (!res.ok) throw new PlatformAccountError(`PLATFORM_${res.status}`, text(data.message) || text(data.error) || `平台返回 HTTP ${res.status}`, '平台接口失败：请检查账号权限后重试。')
  if (typeof data.code === 'number' && data.code !== 0) throw new PlatformAccountError(`PLATFORM_${data.code}`, text(data.message) || '平台请求失败', '平台业务错误：请检查参数后重试。')
  return parsed && typeof parsed === 'object' && 'data' in parsed ? data.data : parsed
}

/** 会话续期：读取设备绑定并取回昵称、站点名与积分；未绑定时如实返回未连接。 */
export async function refreshPlatformSession(): Promise<Record<string, unknown>> {
  const binding = await readDeviceBinding()
  if (!isBound(binding)) {
    return { connected: false, baseUrl: binding.baseUrl, username: binding.username }
  }
  const profile = record(await platformCall('/api/public/awbotdsh/session', { method: 'POST' }))
  const user = record(profile.user)
  return {
    connected: true,
    baseUrl: binding.baseUrl,
    username: strOf(user.username) || binding.username,
    siteName: strOf(record(profile.site).name),
    points: num(record(profile.points).balance),
  }
}
