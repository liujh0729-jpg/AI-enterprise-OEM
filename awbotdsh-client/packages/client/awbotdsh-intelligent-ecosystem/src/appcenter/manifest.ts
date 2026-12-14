/**
 * 应用中心索引（appcenter-index.json）的 schema 与字段校验。
 *
 * 索引来自小世界管理员配置的 GitHub 仓库（设计文档 §17.2），属于**不可信输入**：
 * 校验只返回结构化错误列表，绝不抛异常，调用方按 `ok` 决定是否展示或安装。
 * 域名白名单只认 `github.com` / `objects.githubusercontent.com` / `raw.githubusercontent.com`，
 * 防 SSRF 与投毒（§17.4 第 1、4 条）。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/appcenter/manifest
 */
import { safeRelativePath } from './install.ts'

/** 当前支持的索引 schema 版本。 */
export const APPCENTER_INDEX_SCHEMA = 1

/** 单条索引的大小上限（字节）：应用中心目录不做任意的包体积分发。 */
export const DEFAULT_MAX_PACKAGE_BYTES = 256 * 1024 * 1024

/** `download` / `icon` 允许的域名；重定向目标同样按此校验。 */
export const DOWNLOAD_HOST_ALLOWLIST: readonly string[] = [
  'github.com',
  'objects.githubusercontent.com',
  'raw.githubusercontent.com',
]

/** 运行时分级（§6.2）。 */
export const RUNTIME_LEVELS = ['G0', 'G1', 'G2', 'G3'] as const
export type RuntimeLevel = (typeof RUNTIME_LEVELS)[number]

/** 社区条目的运行时上限：G2/G3 需要代码签名与人工审核（§14.5 第 5 条）。 */
export const COMMUNITY_MAX_RUNTIME: RuntimeLevel = 'G1'

const RUNTIME_RANK: Record<RuntimeLevel, number> = { G0: 0, G1: 1, G2: 2, G3: 3 }

export const APP_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/

/** 校验结果里的一条结构化错误；`path` 指向索引内的位置，便于 UI 定位。 */
export interface AppIssue {
  path: string
  code: string
  message: string
}

/** 应用权限声明：默认全关，内容由应用清单解释，这里只保证是一个对象。 */
export type AppPermissions = Record<string, unknown>

/** 索引中的一条应用条目（字段见 §17.2 示例）。 */
export interface AppCenterEntry {
  appId: string
  name: string
  version: string
  runtime: RuntimeLevel
  entry: string
  size: number
  /** 归一化为 64 位小写十六进制，不带 `sha256:` 前缀。 */
  sha256: string
  download: string
  icon?: string | undefined
  description?: string | undefined
  permissions: AppPermissions
  p2pContribution: 'required'
  changelog?: string | undefined
  /** G2/G3 原生插件必须声明 npm 包名。 */
  packageName?: string | undefined
  /** G2/G3 必须显式为 true，且只接受官方源。 */
  trusted?: boolean | undefined
}

export interface AppCenterIndex {
  schema: number
  name?: string | undefined
  updatedAt?: string | undefined
  apps: AppCenterEntry[]
  signature?: string | undefined
}

/** `validateIndex` 的返回值：成功时给出归一化索引，失败时给出全部错误。 */
export interface IndexValidation {
  ok: boolean
  index: AppCenterIndex | null
  errors: AppIssue[]
}

/** 校验参数：上限与运行时闸门都由调用方注入，便于管理端覆盖默认值。 */
export interface ValidateIndexOptions {
  maxPackageBytes?: number
  /** 允许的最高运行时；默认社区上限 G1。 */
  maxRuntime?: RuntimeLevel
  /** 允许的下载域名；默认 {@link DOWNLOAD_HOST_ALLOWLIST}。 */
  allowedHosts?: readonly string[]
}

/** 结构化错误，供调用方按 code 分支；消息是给用户看的中文原因。 */
export class AppCenterError extends Error {
  constructor(readonly code: string, message: string, readonly issues: AppIssue[] = []) {
    super(message)
    this.name = 'AppCenterError'
  }
}

function issue(path: string, code: string, message: string): AppIssue {
  return { path, code, message }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 运行时级别排序比较：`a` 高于 `b` 返回正数。 */
export function runtimeRank(level: RuntimeLevel): number {
  return RUNTIME_RANK[level]
}

/** 由字符串取运行时级别；非法返回 null。 */
export function runtimeLevelOf(value: unknown): RuntimeLevel | null {
  return typeof value === 'string' && (RUNTIME_LEVELS as readonly string[]).includes(value) ? value as RuntimeLevel : null
}

/**
 * 解析一个下载 / 图标 URL：只接受 https、无凭据、默认端口，且主机在白名单内。
 * 重定向的每一跳都复用本函数，非白名单目标一律拒绝（§17.2、§17.4）。
 */
export function allowedUrlOf(raw: unknown, allowedHosts: readonly string[] = DOWNLOAD_HOST_ALLOWLIST): URL | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  if (url.username !== '' || url.password !== '') return null
  if (url.port !== '' && url.port !== '443') return null
  const host = url.hostname.toLowerCase()
  if (!allowedHosts.some(allowed => allowed === host || host.endsWith(`.${allowed}`))) return null
  return url
}

/** 布尔便捷形式，测试与 UI 复用。 */
export function isAllowedDownloadUrl(raw: unknown, allowedHosts: readonly string[] = DOWNLOAD_HOST_ALLOWLIST): boolean {
  return allowedUrlOf(raw, allowedHosts) !== null
}

/** `sha256:<hex>` 或裸 `hex` → 小写 64 位十六进制；非法返回 null。 */
export function normalizeSha256(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.trim().toLowerCase()
  const hex = value.startsWith('sha256:') ? value.slice('sha256:'.length) : value
  return SHA256_HEX_PATTERN.test(hex) ? hex : null
}

function checkVersion(raw: unknown, path: string, errors: AppIssue[]): string {
  if (typeof raw !== 'string' || !VERSION_PATTERN.test(raw)) {
    errors.push(issue(path, 'version.invalid', 'version 必须是 1.2.3 形式的语义化版本'))
    return ''
  }
  return raw
}

function checkApp(raw: unknown, path: string, options: Required<Pick<ValidateIndexOptions, 'maxPackageBytes' | 'maxRuntime'>> & { allowedHosts: readonly string[] }, errors: AppIssue[]): AppCenterEntry | null {
  if (!isPlainObject(raw)) {
    errors.push(issue(path, 'app.not-object', '应用条目必须是对象'))
    return null
  }
  const before = errors.length

  const appId = typeof raw.appId === 'string' && APP_ID_PATTERN.test(raw.appId) ? raw.appId : ''
  if (!appId) errors.push(issue(`${path}.appId`, 'appId.invalid', 'appId 只能是小写字母、数字、点、下划线或短划线，且不超过 64 字符'))

  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (!name || name.length > 120) errors.push(issue(`${path}.name`, 'name.invalid', 'name 必须是非空字符串且不超过 120 字符'))

  const version = checkVersion(raw.version, `${path}.version`, errors)

  const runtime = runtimeLevelOf(raw.runtime)
  if (!runtime) {
    errors.push(issue(`${path}.runtime`, 'runtime.invalid', 'runtime 必须是 G0-G3 之一'))
  } else if (RUNTIME_RANK[runtime] > RUNTIME_RANK[options.maxRuntime]) {
    errors.push(issue(`${path}.runtime`, 'runtime.exceeds-allowed', `运行时 ${runtime} 超过允许上限 ${options.maxRuntime}；G2/G3 需代码签名与人工审核`))
  }

  const entry = typeof raw.entry === 'string' ? safeRelativePath(raw.entry) : null
  if (!entry) {
    errors.push(issue(`${path}.entry`, 'entry.invalid', 'entry 必须是包内的相对路径（不得含 ..、绝对路径或盘符）'))
  }

  const size = raw.size
  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) {
    errors.push(issue(`${path}.size`, 'size.invalid', 'size 必须是正整数字节数'))
  } else if (size > options.maxPackageBytes) {
    errors.push(issue(`${path}.size`, 'size.too-large', `size 超过上限 ${options.maxPackageBytes} 字节`))
  }

  const sha256 = normalizeSha256(raw.sha256)
  if (!sha256) errors.push(issue(`${path}.sha256`, 'sha256.invalid', 'sha256 必须是 64 位十六进制（可带 sha256: 前缀）'))

  const download = allowedUrlOf(raw.download, options.allowedHosts)
  if (!download) {
    errors.push(issue(`${path}.download`, 'download.invalid', 'download 必须是白名单域名（github.com / objects.githubusercontent.com / raw.githubusercontent.com）上的 https 地址'))
  }

  if (!isPlainObject(raw.permissions)) {
    errors.push(issue(`${path}.permissions`, 'permissions.invalid', 'permissions 必须是对象；缺省即全关'))
  }

  if (raw.p2pContribution !== 'required') {
    errors.push(issue(`${path}.p2pContribution`, 'p2pContribution.invalid', 'p2pContribution 必须为 "required"：使用 P2P 的应用不可退出做种与中继义务'))
  }

  if (runtime && runtimeRank(runtime) >= runtimeRank('G2')) {
    if (raw.trusted !== true) errors.push(issue(`${path}.trusted`, 'trusted.required', 'G2/G3 原生插件必须 trusted=true'))
    const packageName = typeof raw.packageName === 'string' ? raw.packageName.trim() : ''
    if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(packageName)) {
      errors.push(issue(`${path}.packageName`, 'packageName.invalid', 'G2/G3 必须声明合法的 npm 包名'))
    }
  }

  if (raw.icon !== undefined && !allowedUrlOf(raw.icon, options.allowedHosts)) {
    errors.push(issue(`${path}.icon`, 'icon.invalid', 'icon 必须是白名单域名上的 https 地址'))
  }
  if (raw.description !== undefined && (typeof raw.description !== 'string' || raw.description.length > 500)) {
    errors.push(issue(`${path}.description`, 'description.invalid', 'description 必须是不超过 500 字符的字符串'))
  }
  if (raw.changelog !== undefined && (typeof raw.changelog !== 'string' || raw.changelog.length > 4000)) {
    errors.push(issue(`${path}.changelog`, 'changelog.invalid', 'changelog 必须是不超过 4000 字符的字符串'))
  }

  if (errors.length !== before || !appId || !runtime) return null
  return {
    appId,
    name,
    version,
    runtime,
    entry: entry as string,
    size: size as number,
    sha256: sha256 as string,
    download: (download as URL).toString(),
    icon: raw.icon as string | undefined,
    description: raw.description as string | undefined,
    permissions: raw.permissions as AppPermissions,
    p2pContribution: 'required',
    changelog: raw.changelog as string | undefined,
    ...(typeof raw.packageName === 'string' ? { packageName: raw.packageName.trim() } : {}),
    ...(raw.trusted === true ? { trusted: true } : {}),
  }
}

/**
 * 校验一份索引原文。成功时 `index` 是**归一化**后的索引（sha256 去前缀、download 规范化），
 * 失败时 `index` 为 null 且 `errors` 列出全部问题，不抛异常。
 */
export function validateIndex(raw: unknown, options: ValidateIndexOptions = {}): IndexValidation {
  const errors: AppIssue[] = []
  if (!isPlainObject(raw)) {
    return { ok: false, index: null, errors: [issue('$', 'index.not-object', '索引必须是 JSON 对象')] }
  }
  if (raw.schema !== APPCENTER_INDEX_SCHEMA) {
    errors.push(issue('$.schema', 'schema.unsupported', `不支持的索引 schema：${String(raw.schema)}（本版本只认 ${APPCENTER_INDEX_SCHEMA}）`))
  }
  if (raw.name !== undefined && (typeof raw.name !== 'string' || raw.name.length > 120)) {
    errors.push(issue('$.name', 'name.invalid', 'name 必须是不超过 120 字符的字符串'))
  }
  if (raw.updatedAt !== undefined && (typeof raw.updatedAt !== 'string' || Number.isNaN(Date.parse(raw.updatedAt)))) {
    errors.push(issue('$.updatedAt', 'updatedAt.invalid', 'updatedAt 必须是 ISO 时间字符串'))
  }
  if (raw.signature !== undefined && typeof raw.signature !== 'string') {
    errors.push(issue('$.signature', 'signature.invalid', 'signature 必须是字符串'))
  }
  if (!Array.isArray(raw.apps)) {
    errors.push(issue('$.apps', 'apps.missing', 'apps 必须是数组；没有任何应用时也用空数组'))
    return { ok: false, index: null, errors }
  }
  if (raw.apps.length > 5000) {
    errors.push(issue('$.apps', 'apps.too-many', 'apps 条目数超过上限 5000'))
    return { ok: false, index: null, errors }
  }

  const limits = {
    maxPackageBytes: options.maxPackageBytes ?? DEFAULT_MAX_PACKAGE_BYTES,
    maxRuntime: options.maxRuntime ?? COMMUNITY_MAX_RUNTIME,
    allowedHosts: options.allowedHosts ?? DOWNLOAD_HOST_ALLOWLIST,
  }

  const apps: AppCenterEntry[] = []
  const seen = new Set<string>()
  raw.apps.forEach((rawApp, index) => {
    const path = `$.apps[${index}]`
    const app = checkApp(rawApp, path, limits, errors)
    if (!app) return
    if (seen.has(app.appId)) {
      errors.push(issue(`${path}.appId`, 'appId.duplicate', `appId 在同一索引内重复：${app.appId}`))
      return
    }
    seen.add(app.appId)
    apps.push(app)
  })

  if (errors.length > 0) return { ok: false, index: null, errors }
  return {
    ok: true,
    index: {
      schema: APPCENTER_INDEX_SCHEMA,
      name: raw.name as string | undefined,
      updatedAt: raw.updatedAt as string | undefined,
      apps,
      signature: raw.signature as string | undefined,
    },
    errors,
  }
}
