/**
 * 设备绑定的只读视图：优先从 awbotdsh-api-link 提供的 `awbotdshLink` 服务取当前配对档案，
 * 服务缺失（旧版本插件、或该插件未启用）时才回落到 `$DSH_HOME/awbotdsh-link/link.json`。
 *
 * 知识中心、线上知识库与云端多维表格共用同一凭据，不再各自保存账号密码或平台令牌；
 * 档案的写方是 awbotdsh-api-link，令牌不出那个插件，本模块也不写日志。
 *
 * 平台地址在这里收口：只接受 https，只有本机回环才允许 http；
 * 地址不合格时不带出任何令牌，调用方拿到的 userToken 为空，自然不会附带 Bearer。
 * 服务给的地址同样过这道口，服务不是绕过校验的捷径。
 *
 * 与 `knowledge/device-binding.ts` 同源：知识库是独立 tsconfig 子工程（rootDir 限定在
 * `src/knowledge`），不能反向依赖 `shared`；非知识域一律从本文件取用。
 */
import { readFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { record, strOf } from './narrow.ts'

export interface DeviceBinding {
  baseUrl: string
  /** 平台用户会话令牌；调后端接口时作为 Bearer。 */
  userToken: string
  username: string
  siteName: string
  /** 主机配对令牌；只代表本机已配对，不代表用户已登录。 */
  hostToken: string
  /** 平台地址被拒绝时的原因；界面据此提示，而不是表现成“未绑定”。 */
  issue?: string
}

/** 宿主服务返回的绑定视图（link.json 顶层档案的投影，按语义命名字段）。 */
export interface LinkServiceBinding {
  baseUrl: string
  username: string
  userToken: string
  /** 主机配对令牌：link.json 里叫 `token`，服务面按语义命名。 */
  hostToken: string
  siteName: string
}

/** 本模块用到的服务面：只读当前绑定。 */
export interface LinkBindingService {
  current(): LinkServiceBinding | null
}

/** 宿主作用域的最小读取面：Cordis 的 `ctx.get`；测试可传一个只认服务名的假作用域。 */
export interface LinkServiceScope {
  get(name: string): unknown
}

const EMPTY: DeviceBinding = { baseUrl: '', userToken: '', username: '', siteName: '', hostToken: '' }

function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

export function linkFile(): string {
  return join(dshHome(), 'awbotdsh-link', 'link.json')
}

/** 回环地址：本机平台部署（http 也允许）以及线上知识库测试里的 127.0.0.1。 */
export function isLoopbackHost (host: string): boolean {
  const lower = host.replace(/^\[|\]$/g, '').toLowerCase()
  if (lower === 'localhost' || lower.endsWith('.localhost')) return true
  if (isIP(lower) === 4) return lower.startsWith('127.')
  if (isIP(lower) === 6) return lower === '::1' || lower === '0:0:0:0:0:0:0:1'
  return false
}

/** 主机名白名单：普通域名、IPv4，或带方括号的 IPv6 字面量。 */
function hostAllowed (host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, '')
  if (!bare) return false
  if (isIP(bare) !== 0) return true
  return /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(bare)
}

export interface NormalizedBase {
  /** 规范化后的平台地址（小写主机、去掉尾部斜杠）；不合格时为空串。 */
  baseUrl: string
  /** 允许附带 Bearer 的地址：https 或本机回环。 */
  tokenAllowed: boolean
  /** 不合格原因。 */
  issue: string
}

/** 规范化平台地址：校验协议与主机，并决定是否可以附带令牌。 */
export function normalizeBaseUrl (raw: string): NormalizedBase {
  const value = raw.trim()
  if (!value) return { baseUrl: '', tokenAllowed: false, issue: '' }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return { baseUrl: '', tokenAllowed: false, issue: '平台地址不是有效的链接，请在「设置 → 账号与余额」重新绑定' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { baseUrl: '', tokenAllowed: false, issue: `平台地址必须用 https（当前是 ${url.protocol.replace(':', '')}），请重新绑定` }
  }
  if (url.username || url.password) {
    return { baseUrl: '', tokenAllowed: false, issue: '平台地址不能内嵌账号密码，请重新绑定' }
  }
  if (!hostAllowed(url.hostname)) {
    return { baseUrl: '', tokenAllowed: false, issue: '平台地址的主机名不合法，请重新绑定' }
  }
  if (url.search || url.hash) {
    return { baseUrl: '', tokenAllowed: false, issue: '平台地址不能带查询参数或锚点，请重新绑定' }
  }
  const baseUrl = `${url.protocol}//${url.host}${url.pathname}`.replace(/\/+$/, '')
  const loopback = isLoopbackHost(url.hostname)
  if (url.protocol === 'http:' && !loopback) {
    return {
      baseUrl,
      tokenAllowed: false,
      issue: '平台地址是明文 http 且不是本机回环，已停止附带登录令牌与主机令牌；请改用 https 地址后重新绑定',
    }
  }
  return { baseUrl, tokenAllowed: true, issue: '' }
}

/**
 * 把一份档案投影成 DeviceBinding：地址过校验，不合格的地址不带出任何令牌。
 * 服务与文件两条来源共用这一处判定，https / 回环规则不会分叉。
 */
function projectBinding (source: LinkServiceBinding): DeviceBinding {
  const normalized = normalizeBaseUrl(source.baseUrl)
  if (!normalized.baseUrl) {
    return normalized.issue ? { ...EMPTY, issue: normalized.issue } : EMPTY
  }
  const attach = normalized.tokenAllowed
  return {
    baseUrl: normalized.baseUrl,
    userToken: attach ? source.userToken : '',
    username: source.username,
    siteName: source.siteName,
    hostToken: attach ? source.hostToken : '',
    ...(normalized.issue ? { issue: normalized.issue } : {}),
  }
}

/**
 * 读 link.json 的当前绑定。顶层字段是 active 服务器档案的投影；
 * 旧档案缺少顶层字段时回退到 servers[active]。
 */
async function readLinkProfile (): Promise<DeviceBinding> {
  let raw: Record<string, unknown> = {}
  try {
    raw = record(JSON.parse(await readFile(linkFile(), 'utf8')))
  } catch {
    return EMPTY
  }
  const servers = record(raw.servers)
  const active = strOf(raw.active) || strOf(raw.baseUrl)
  const row = active ? record(servers[active]) : {}
  const pick = (key: string): string => strOf(raw[key]) || strOf(row[key])
  return projectBinding({
    baseUrl: pick('baseUrl'),
    username: pick('username'),
    siteName: pick('siteName'),
    userToken: pick('userToken'),
    // 旧档案把主机令牌写在顶层 `token` 上。
    hostToken: pick('hostToken') || pick('token'),
  })
}

/**
 * 服务返回值的收口：外部契约按 unknown 读，缺平台地址视为未绑定。
 * @param value - `current()` 的返回值。
 * @returns 收口后的绑定视图；不是对象或没有平台地址时为 null。
 */
function bindingOf (value: unknown): LinkServiceBinding | null {
  const row = record(value)
  const baseUrl = strOf(row.baseUrl)
  if (!baseUrl) return null
  return {
    baseUrl,
    username: strOf(row.username),
    userToken: strOf(row.userToken),
    hostToken: strOf(row.hostToken),
    siteName: strOf(row.siteName),
  }
}

/**
 * 从宿主作用域取设备绑定服务。
 * 方法可能读自己的 `this`（服务对象来自别的插件），取出时绑回原对象。
 * @param scope - 宿主作用域。
 * @returns 服务面；没有提供该服务、或该版本没有 `current` 时为 undefined。
 */
function linkServiceOf (scope: LinkServiceScope | undefined): LinkBindingService | undefined {
  if (!scope) return undefined
  const candidate = record(scope.get('awbotdshLink'))
  const current = candidate.current
  if (typeof current !== 'function') return undefined
  const read = (current as () => unknown).bind(candidate)
  return { current: () => bindingOf(read()) }
}

/* 装配期登记的宿主作用域：本模块的读方（日常工作）没有逐层传 ctx，
 * 由调用方调 useLinkServiceScope 登记一次，卸载时随光纤撤掉。
 * 这里只存作用域、不存服务：每次读取都重新 ctx.get，服务换实例（重载 / 热更新）自然生效。
 * 登记状态按模块实例隔离：没登记过的实例走 link.json 回落，行为与旧版一致。 */
let installedScope: LinkServiceScope | undefined

/**
 * 登记宿主作用域，让 `readDeviceBinding()` 走 `awbotdshLink` 服务。
 * @param scope - 插件上下文或其子上下文。
 * @returns 撤销登记的清理函数；插件卸载时必须调用。
 */
export function useLinkServiceScope (scope: LinkServiceScope | undefined): () => void {
  installedScope = scope
  return () => { if (installedScope === scope) installedScope = undefined }
}

/**
 * 读当前设备绑定：先问宿主服务，服务缺失时才读 link.json。
 * 服务存在即视为权威——它返回 null 表示本机确实未绑定，不再回落到文件，
 * 否则刚解绑的账号会从旧文件里“复活”。
 * @param scope - 宿主作用域；默认用装配时登记的那个。
 * @returns 当前绑定；未绑定或档案不可读时是空绑定。
 */
export async function readDeviceBinding (scope: LinkServiceScope | undefined = installedScope): Promise<DeviceBinding> {
  const service = linkServiceOf(scope)
  if (!service) return await readLinkProfile()
  const current = service.current()
  return current ? projectBinding(current) : EMPTY
}

/** 已完成设备绑定且用户已登录平台。 */
export function isBound(binding: DeviceBinding): boolean {
  return Boolean(binding.baseUrl && binding.userToken)
}
