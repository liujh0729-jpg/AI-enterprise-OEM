/**
 * 应用注册与应用生命周期（设计 §6.2 运行时分级、§14.4 权限清单、§14.5 运行与审计）。
 *
 * 宿主是唯一权威：应用只能在这里登记，登记时判定运行时级别并固定 `manifestSha256`。
 * 同一 `appId + version` 重复登记幂等；不同版本可并存，但同一时刻只有一个 active 指针。
 * 社区包上限 G1；G2/G3 必须显式 `trusted`（代码签名 + 人工审核），跨级别切换同样要求
 * trusted，杜绝运行中自我扩权（§14.4 最后一条：权限变更必须伴随新版本与新清单哈希）。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/apps/registry
 */
import { safeRelativePath } from '../appcenter/install.ts'
import { COMMUNITY_MAX_RUNTIME, normalizeSha256, runtimeLevelOf, runtimeRank, type RuntimeLevel } from '../appcenter/manifest.ts'
import { canonicalJson } from '../p2p/crypto.ts'

/** 运行时级别，与 `appcenter/manifest.ts` 共用同一把梯子（G0 WASM / G1 iframe / G2 原生 / G3 内置）。 */
export type AppRuntime = RuntimeLevel

/**
 * 应用登记声明（§14.4）。这是宿主接受的输入形状，来源可能是已安装包的 `manifest.json`，
 * 因此在 `register` 内部按不可信输入校验，不合规一律抛 {@link AppRegistryError}。
 */
export interface AppManifest {
  appId: string
  version: string
  runtime: AppRuntime
  /** 入口：必须是包内相对路径，`..`／绝对路径／符号链接语义一律拒绝（§14.3 路径穿越）。 */
  entry: string
  /** `sha256:<hex>` 或裸 `hex`；登记后统一归一化为 64 位小写十六进制。 */
  manifestSha256: string
  /** 声明式能力名（只用于展示与审计，真正的判定在桥接层）。 */
  capabilities?: readonly string[] | undefined
  /** 声明式权限清单，原样保存，由桥接层解释（§14.4）。 */
  permissions?: Readonly<Record<string, unknown>> | undefined
  /** G2/G3 必须为 true；社区包不能置 true（由安装管线保证），这里只做级别判定。 */
  trusted?: boolean | undefined
}

/** 登记后的不可变记录：字段已归一化，调用方不必再校验。 */
export interface AppRegistration {
  appId: string
  version: string
  runtime: AppRuntime
  entry: string
  /** 归一化后的 64 位小写十六进制。 */
  manifestSha256: string
  capabilities: readonly string[]
  permissions: Readonly<Record<string, unknown>>
  trusted: boolean
}

/** `register` 的结果：`created=false` 表示幂等命中同版本同内容的既有登记。 */
export interface RegisterOutcome {
  registration: AppRegistration
  created: boolean
  /** 该版本此刻是否是 active 指针（首次登记会自动激活）。 */
  active: boolean
}

/** 注册表拒绝原因；调用方按码分支，不解析文案。 */
export type AppRegistryErrorCode =
  | 'MANIFEST'
  | 'APP_ID'
  | 'VERSION'
  | 'ENTRY'
  | 'SHA256'
  | 'CAPABILITIES'
  | 'RUNTIME_TRUST'
  | 'RUNTIME_LEVEL_CHANGE'
  | 'VERSION_CONFLICT'
  | 'UNKNOWN_VERSION'

/** 注册表错误：只用于宿主侧编程错误与不可信清单，消息面向诊断而不是 UI 文案。 */
export class AppRegistryError extends Error {
  readonly code: AppRegistryErrorCode

  constructor(code: AppRegistryErrorCode, message: string) {
    super(message)
    this.name = 'AppRegistryError'
    this.code = code
  }
}

const APP_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const MAX_CAPABILITIES = 64
const MAX_CAPABILITY_CHARS = 64

function fail(code: AppRegistryErrorCode, message: string): never {
  throw new AppRegistryError(code, message)
}

function normalizeCapabilities(raw: readonly string[] | undefined): readonly string[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > MAX_CAPABILITIES) {
    fail('CAPABILITIES', `capabilities 必须是数组且不超过 ${MAX_CAPABILITIES} 项`)
  }
  const seen = new Set<string>()
  for (const item of raw) {
    const name = typeof item === 'string' ? item.trim() : ''
    if (!name || name.length > MAX_CAPABILITY_CHARS) {
      fail('CAPABILITIES', `capabilities 每项必须是非空字符串且不超过 ${MAX_CAPABILITY_CHARS} 字符`)
    }
    seen.add(name)
  }
  return [...seen].sort()
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizePermissions(raw: unknown): Readonly<Record<string, unknown>> {
  if (raw === undefined) return Object.freeze({})
  if (!isPlainRecord(raw)) fail('MANIFEST', 'permissions 必须是对象')
  // 深拷贝并冻结：清单在登记时固定，运行中自我扩权必须先换新版本（§14.4）。
  return Object.freeze(JSON.parse(canonicalJson(raw)) as Record<string, unknown>)
}

/** 把不可信清单归一化为登记记录；任何字段不合规都抛错，绝不“尽力接受”。 */
export function normalizeManifest(manifest: unknown): AppRegistration {
  if (!isPlainRecord(manifest)) fail('MANIFEST', 'manifest 必须是对象')
  const input = manifest as Partial<AppManifest>
  const appId = typeof input.appId === 'string' ? input.appId.trim() : ''
  if (!APP_ID_PATTERN.test(appId)) {
    fail('APP_ID', 'appId 只能是小写字母、数字、点、下划线或短划线，且不超过 64 字符')
  }
  const version = typeof input.version === 'string' ? input.version.trim() : ''
  if (!VERSION_PATTERN.test(version)) fail('VERSION', 'version 必须是 1.2.3 形式的语义化版本')
  const entry = safeRelativePath(input.entry)
  if (!entry) fail('ENTRY', 'entry 必须是包内相对路径，不能是绝对路径或包含 ..')
  const manifestSha256 = normalizeSha256(input.manifestSha256)
  if (!manifestSha256) fail('SHA256', 'manifestSha256 必须是 sha256:<64 位十六进制>')
  const runtime = runtimeLevelOf(input.runtime)
  if (!runtime) fail('MANIFEST', 'runtime 必须是 G0-G3 之一')
  const registration: AppRegistration = {
    appId,
    version,
    runtime,
    entry,
    manifestSha256,
    capabilities: normalizeCapabilities(input.capabilities),
    permissions: normalizePermissions(input.permissions),
    trusted: input.trusted === true,
  }
  assertRuntimeAllowed(registration)
  return Object.freeze(registration)
}

/**
 * 级别策略：非 trusted 的清单（社区包）上限 G1；G2/G3 必须 trusted。
 * 这是 §14.5 第 5 条的单一执行点，`register` 与 `activate` 都经过它。
 */
export function assertRuntimeAllowed(registration: AppRegistration): void {
  if (registration.trusted) return
  if (runtimeRank(registration.runtime) > runtimeRank(COMMUNITY_MAX_RUNTIME)) {
    fail(
      'RUNTIME_TRUST',
      `运行时 ${registration.runtime} 超过社区上限 ${COMMUNITY_MAX_RUNTIME}；G2/G3 需要 trusted（代码签名与人工审核）`,
    )
  }
}

/** 幂等比较用指纹：字段已归一化，权限按 canonicalJson 深排序。 */
function fingerprint(registration: AppRegistration): string {
  return canonicalJson({
    appId: registration.appId,
    version: registration.version,
    runtime: registration.runtime,
    entry: registration.entry,
    manifestSha256: registration.manifestSha256,
    capabilities: registration.capabilities,
    permissions: registration.permissions,
    trusted: registration.trusted,
  })
}

function compare(a: AppRegistration, b: AppRegistration): number {
  if (a.appId !== b.appId) return a.appId < b.appId ? -1 : 1
  if (a.version === b.version) return 0
  return a.version < b.version ? -1 : 1
}

/**
 * 应用注册表：宿主进程内唯一，持有全部版本与 active 指针。
 * 不是持久化层——落盘由应用中心/状态库负责，这里只保证进程内的判定一致。
 */
export class AppRegistry {
  /** appId → version → 登记记录。 */
  private readonly versions = new Map<string, Map<string, AppRegistration>>()
  /** appId → active version；同一 appId 同一时刻只有一个。 */
  private readonly active = new Map<string, string>()

  /**
   * 登记一个版本。同 `appId + version` 且内容一致时幂等返回既有记录（`created=false`）；
   * 内容不一致视为自我扩权，抛 `VERSION_CONFLICT`（§14.4）。首次登记自动成为 active。
   */
  register(manifest: AppManifest): RegisterOutcome {
    const registration = normalizeManifest(manifest)
    const versions = this.versions.get(registration.appId) ?? new Map<string, AppRegistration>()
    const existing = versions.get(registration.version)
    if (existing) {
      if (fingerprint(existing) !== fingerprint(registration)) {
        fail(
          'VERSION_CONFLICT',
          `appId ${registration.appId} 的 ${registration.version} 已登记且内容不同；权限或入口变更必须发布新版本`,
        )
      }
      return { registration: existing, created: false, active: this.active.get(registration.appId) === registration.version }
    }
    versions.set(registration.version, registration)
    this.versions.set(registration.appId, versions)
    if (!this.active.has(registration.appId)) this.activateVersion(registration)
    return { registration, created: true, active: this.active.get(registration.appId) === registration.version }
  }

  /** 全量登记记录，按 appId / version 排序，便于稳定输出与测试断言。 */
  list(): readonly AppRegistration[] {
    const all: AppRegistration[] = []
    for (const versions of this.versions.values()) all.push(...versions.values())
    return all.sort(compare)
  }

  /** 按 appId 取 active 记录；给了 `version` 则取该版本（不存在返回 null）。 */
  get(appId: string, version?: string): AppRegistration | null {
    const versions = this.versions.get(appId)
    if (!versions) return null
    const wanted = version ?? this.active.get(appId)
    if (wanted === undefined) return null
    return versions.get(wanted) ?? null
  }

  /** 当前 active 版本号；没有则 null。 */
  activeVersionOf(appId: string): string | null {
    return this.active.get(appId) ?? null
  }

  /**
   * 切换 active 指针。跨运行时级别切换要求目标版本 trusted：降级（G2/G3 → G1/G0）
   * 与升级（G1 → G2/G3）都不允许由社区清单发起，只能由可信发行方发布的新版本完成。
   */
  activate(appId: string, version: string): AppRegistration {
    const registration = this.versions.get(appId)?.get(version)
    if (!registration) fail('UNKNOWN_VERSION', `appId ${appId} 没有登记版本 ${version}`)
    assertRuntimeAllowed(registration)
    const current = this.get(appId)
    if (current && current.version !== version && current.runtime !== registration.runtime && !registration.trusted) {
      fail(
        'RUNTIME_LEVEL_CHANGE',
        `从 ${current.runtime} 切换到 ${registration.runtime} 需要 trusted 清单；社区包不能跨级别升降`,
      )
    }
    this.activateVersion(registration)
    return registration
  }

  /**
   * 注销：给 `version` 只删该版本，否则删掉该 appId 的全部版本。
   * active 指针随版本一起删除，不自动改派——宿主必须显式 `activate`，
   * 避免“删掉当前版本后悄悄换到另一个版本”这种不可见的状态跃迁。
   */
  unregister(appId: string, version?: string): boolean {
    const versions = this.versions.get(appId)
    if (!versions) return false
    if (version !== undefined) {
      if (!versions.delete(version)) return false
      if (this.active.get(appId) === version) this.active.delete(appId)
      if (versions.size === 0) this.versions.delete(appId)
      return true
    }
    this.versions.delete(appId)
    this.active.delete(appId)
    return true
  }

  private activateVersion(registration: AppRegistration): void {
    this.active.set(registration.appId, registration.version)
  }
}

/** 便捷构造：等价于 `new AppRegistry()`，供宿主接线与测试使用。 */
export function createAppRegistry(): AppRegistry {
  return new AppRegistry()
}
