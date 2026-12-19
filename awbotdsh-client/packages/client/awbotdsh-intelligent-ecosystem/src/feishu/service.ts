/**
 * 飞书接入域服务：配置与凭据分离（AppSecret 只进宿主凭据服务，非敏感配置写 settings.json）、
 * CLI 状态与授权（设备码 + 二维码 + 轮询）、设置、审计、受控 shortcut 调用与业务便捷方法。
 *
 * 约定：
 * - `appSecret` 只经 {@link FeishuCredentialStore} 存取（名称 `feishu:appSecret`），不落 JSON、不进日志与返回值。
 * - 写操作默认受 `settings.writeConfirm` 闸门约束：未确认且非 dryRun 时返回 `CONFIRMATION_REQUIRED`，
 *   由工具/产品引导用户确认后再传 `confirm=true` 重试。
 * - 每次 CLI 调用都写一条不含参数内容的审计记录到 `feishu/audit.jsonl`，并按 `auditRetentionDays` 清理。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/feishu/service
 */
import { randomBytes } from 'node:crypto'
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { readJsonFile, writeJsonFile } from '../shared/json-store.ts'
import {
  LARK_CLI_EXIT,
  LARK_CLI_VERSION,
  LarkCliRunner,
  isRecord,
  type FeishuBrand,
  type FeishuCliSource,
  type FeishuFetch,
  type FeishuIdentity,
  type LarkCliApplyResult,
  type LarkCliCredentials,
  type LarkCliInstallResult,
  type LarkCliResolution,
  type LarkCliResult,
  type LarkCliRunOptions,
  type LarkCliSpawn,
  type LarkCliStagedUpgrade,
  type LarkCliUpdateInfo,
} from './cli.ts'

/** 宿主凭据服务里的 AppSecret 名称。 */
export const FEISHU_APP_SECRET_CREDENTIAL = 'feishu:appSecret'

/** 可配置/可启用的业务域（与工具名后缀一致）。 */
export const FEISHU_DOMAINS = ['im', 'docs', 'drive', 'base', 'calendar', 'meeting', 'mail', 'task', 'whiteboard'] as const
export type FeishuDomain = (typeof FEISHU_DOMAINS)[number]

/** lark-cli 的 shortcut 服务名（vc/minutes 归入 meeting 业务域）。 */
export const FEISHU_SHORTCUT_SERVICES = ['im', 'docs', 'drive', 'base', 'calendar', 'vc', 'minutes', 'mail', 'task', 'whiteboard'] as const
export type FeishuShortcutService = (typeof FEISHU_SHORTCUT_SERVICES)[number]

/** 每个业务域允许调用的 shortcut 白名单（不含裸 `api` 命令）。 */
export const FEISHU_ALLOWED_SHORTCUTS: Readonly<Record<FeishuShortcutService, readonly string[]>> = {
  im: ['+messages-send', '+messages-reply', '+messages-search', '+chat-list', '+chat-search', '+chat-messages-list', '+messages-resources-download', '+messages-mget', '+threads-messages-list', '+chat-create'],
  docs: ['+fetch', '+create', '+update', '+search'],
  drive: ['+search', '+upload', '+download', '+export', '+import', '+create-folder', '+member-list', '+permission-get-setting', '+inspect', '+task_result', '+update-title', '+copy', '+move', '+delete', '+member-add', '+member-remove'],
  base: ['+table-list', '+table-get', '+field-list', '+field-get', '+record-list', '+record-get', '+record-search', '+record-batch-create', '+record-batch-update', '+record-upsert', '+record-delete', '+base-get', '+url-resolve', '+title-resolve'],
  calendar: ['+agenda', '+create', '+update', '+freebusy', '+rsvp', '+search-event', '+get', '+room-find', '+suggestion', '+list-attendees', '+delete'],
  vc: ['+meeting-list-active', '+search', '+detail', '+notes', '+recording', '+meeting-events', '+meeting-end'],
  minutes: ['+detail', '+search', '+summary', '+todo', '+download', '+update'],
  mail: ['+triage', '+message', '+messages', '+send', '+reply', '+reply-all', '+draft-create', '+draft-edit', '+forward', '+message-modify', '+message-trash', '+draft-send', '+thread'],
  task: ['+get-my-tasks', '+search', '+create', '+update', '+complete', '+reopen', '+get-related-tasks', '+comment'],
  whiteboard: ['+export', '+query', '+update'],
}

/** 会修改飞书数据的 shortcut（受 writeConfirm 闸门约束）。 */
export const FEISHU_WRITE_SHORTCUTS: ReadonlySet<string> = new Set([
  'im +messages-send', 'im +messages-reply', 'im +chat-create',
  'docs +create', 'docs +update',
  'drive +upload', 'drive +import', 'drive +create-folder', 'drive +delete', 'drive +update-title', 'drive +copy', 'drive +move', 'drive +member-add', 'drive +member-remove',
  'base +record-batch-create', 'base +record-batch-update', 'base +record-upsert', 'base +record-delete',
  'calendar +create', 'calendar +update', 'calendar +rsvp', 'calendar +delete',
  'vc +meeting-end', 'minutes +update',
  'mail +send', 'mail +reply', 'mail +reply-all', 'mail +draft-create', 'mail +draft-edit', 'mail +forward', 'mail +message-modify', 'mail +message-trash', 'mail +draft-send',
  'task +create', 'task +update', 'task +complete', 'task +reopen', 'task +comment',
  'whiteboard +update',
])

/** 官方 CLI 要求 `--yes` 的高风险写操作（用户 confirm 后由服务代加 `--yes`）。 */
export const FEISHU_HIGH_RISK_SHORTCUTS: ReadonlySet<string> = new Set([
  'drive +delete', 'drive +member-add', 'drive +member-remove',
  'calendar +delete', 'vc +meeting-end',
  'mail +message-trash', 'mail +draft-send',
])

const FLAG_NAME_PATTERN = /^[a-z][a-z0-9-]*$/
const RESERVED_FLAG_NAMES = new Set(['as', 'dry-run', 'format', 'yes', 'jq', 'concise'])
const APP_ID_PATTERN = /^cli_[A-Za-z0-9_-]{3,80}$/
const CHAT_ID_PATTERN = /^oc_[A-Za-z0-9_-]+$/
const USER_ID_PATTERN = /^ou_[A-Za-z0-9_-]+$/
const BASE64_PATTERN = /^[A-Za-z0-9+/=\r\n]+$/

export interface FeishuCredentialStore {
  get(name: string): string | undefined | Promise<string | undefined>
  set(name: string, value: string): void | Promise<void>
  remove(name: string): void | Promise<void>
  exists?(name: string): boolean | Promise<boolean>
}

export interface FeishuSettings {
  defaultIdentity: FeishuIdentity
  enabledDomains: FeishuDomain[]
  writeConfirm: boolean
  auditRetentionDays: number
  autoUpgrade: boolean
}

export function defaultFeishuSettings(): FeishuSettings {
  return {
    defaultIdentity: 'user',
    enabledDomains: [],
    writeConfirm: true,
    auditRetentionDays: 30,
    autoUpgrade: true,
  }
}

export interface FeishuPendingAuth {
  deviceCode: string
  verificationUrl: string
  qrDataUrl?: string
  expiresAt?: number
}

export interface FeishuCliStatus {
  available: boolean
  version: string
  expectedVersion: string
  path: string
  source: FeishuCliSource
  bundled: boolean
  updateAvailable?: boolean
  latestVersion?: string
  lastError?: string
}

export interface FeishuAuthStatus {
  loggedIn: boolean
  identity: string
  userName?: string
  openId?: string
  scopes?: string[]
  missingScopes?: string[]
  error?: string
}

export interface FeishuStatus {
  configured: boolean
  appId: string
  brand: FeishuBrand
  appSecretSaved: boolean
  cli: FeishuCliStatus
  auth: FeishuAuthStatus
  settings: FeishuSettings
  pendingAuth: FeishuPendingAuth | null
  auditCount: number
}

export interface FeishuConfigInput {
  appId?: string
  appSecret?: string
  brand?: string
}

export interface FeishuConfigSummary {
  ok: true
  configured: boolean
  appId: string
  brand: FeishuBrand
  appSecretSaved: boolean
}

export interface FeishuAuditEntry {
  ts: number
  iso: string
  action: string
  domain: string
  identity: string
  ok: boolean
  code: string
  durationMs: number
}

export interface FeishuOperationResult {
  ok: boolean
  dryRun: boolean
  confirmationRequired: boolean
  code: string
  data: unknown
  error: string
  hint: string
  missingScopes: string[]
}

export type FeishuFlagValue = string | number | boolean | readonly string[] | undefined

export interface FeishuShortcutCall {
  service: FeishuShortcutService
  command: string
  flags?: Record<string, FeishuFlagValue>
  stdin?: string
  identity?: FeishuIdentity
  dryRun?: boolean
  confirm?: boolean
  action?: string
  timeoutMs?: number
  cwd?: string
}

export interface FeishuLoginStartInput {
  domains?: readonly string[]
  recommend?: boolean
  scope?: string
}

export interface FeishuLoginPollResult {
  ok: boolean
  status: 'authorized' | 'pending' | 'failed'
  pendingAuth: FeishuPendingAuth | null
  missingScopes: string[]
  code?: string
  error?: string
  hint?: string
  auth?: FeishuAuthStatus
}

export interface FeishuLogoutResult {
  ok: boolean
  loggedOut: boolean
  code?: string
  error?: string
  hint?: string
  reason?: string
}

export interface FeishuClearConfigResult {
  ok: true
  cleared: true
  logout: FeishuLogoutResult | null
}

export interface FeishuInstallCliResult {
  ok: boolean
  copied: boolean
  available: boolean
  path: string
  version: string
  source: FeishuCliSource
  activeVersion?: string
  error?: string
  hint?: string
}

export interface FeishuUpgradeResult {
  ok: boolean
  checkOnly: boolean
  available: boolean
  updated: boolean
  currentVersion: string
  latestVersion: string
  version?: string
  previousVersion?: string
  error?: string
  hint?: string
}

export interface FeishuSendMessageInput {
  chatId?: string
  userId?: string
  text: string
  as?: FeishuIdentity
  confirm?: boolean
  dryRun?: boolean
}

export interface FeishuPublishDocInput {
  title: string
  markdown: string
  folderToken?: string
  as?: FeishuIdentity
  confirm?: boolean
  dryRun?: boolean
}

export interface FeishuUploadFileInput {
  path?: string
  name?: string
  base64?: string
  mime?: string
  folderToken?: string
  as?: FeishuIdentity
  confirm?: boolean
  dryRun?: boolean
}

export interface FeishuServiceOptions {
  credentials: FeishuCredentialStore
  dataDir?: string
  packageRoot?: string
  dshHome?: string
  runner?: LarkCliRunner
  fetch?: FeishuFetch
  now?: () => number
  platform?: NodeJS.Platform
  arch?: string
  env?: NodeJS.ProcessEnv
  spawn?: LarkCliSpawn
  explicitCliPath?: string
  bundledDir?: string
  resourcesPath?: string
  timeoutMs?: number
  maxOutputBytes?: number
  checksumProvider?: (version: string, assetName: string) => Promise<string>
  /** Agent 调用飞书工具/状态时触发：用于后台安排 CLI 升级检查（非阻塞、失败不影响调用）。 */
  autoUpgradeHook?: (service: FeishuService) => void
}

/** 结构化的可行动错误：code、hint、missingScopes 供工具/路由/面板统一展示。 */
export class FeishuError extends Error {
  readonly code: string
  readonly hint: string
  readonly missingScopes: readonly string[]
  readonly status: number

  constructor(code: string, message: string, options: { hint?: string; missingScopes?: readonly string[]; status?: number } = {}) {
    super(message)
    this.name = 'FeishuError'
    this.code = code
    this.hint = options.hint ?? ''
    this.missingScopes = options.missingScopes ?? []
    this.status = options.status ?? 400
  }

  toJSON(): { ok: false; code: string; error: string; hint: string; missingScopes: string[] } {
    return { ok: false, code: this.code, error: this.message, hint: this.hint, missingScopes: [...this.missingScopes] }
  }
}

/** 把业务域映射成官方 shortcut 服务归属。 */
export function feishuDomainOfService(service: FeishuShortcutService): FeishuDomain {
  return service === 'vc' || service === 'minutes' ? 'meeting' : service
}

/** 是否为写 shortcut。 */
export function isWriteShortcut(service: FeishuShortcutService, command: string): boolean {
  return FEISHU_WRITE_SHORTCUTS.has(`${service} ${command}`)
}

/** 是否为需要 `--yes` 的高风险 shortcut。 */
export function isHighRiskShortcut(service: FeishuShortcutService, command: string): boolean {
  return FEISHU_HIGH_RISK_SHORTCUTS.has(`${service} ${command}`)
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
}

function numberOf(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

function listOfStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').map(item => item.trim()).filter(Boolean) : []
}

function describeValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value === null) return 'null'
  return '（非标量值）'
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

/** 规范化设置对象：未知字段忽略，非法类型回落基线值（读取磁盘时用；写入时单独严格校验）。 */
export function normalizeFeishuSettings(raw: unknown, base: FeishuSettings = defaultFeishuSettings()): FeishuSettings {
  const row = isRecord(raw) ? raw : {}
  const identity = row.defaultIdentity === 'user' || row.defaultIdentity === 'bot' ? row.defaultIdentity : base.defaultIdentity
  const domainsRaw = Array.isArray(row.enabledDomains) ? row.enabledDomains : base.enabledDomains
  const domains: FeishuDomain[] = []
  for (const item of domainsRaw) {
    if (typeof item === 'string' && (FEISHU_DOMAINS as readonly string[]).includes(item) && !domains.includes(item as FeishuDomain)) {
      domains.push(item as FeishuDomain)
    }
  }
  const retention = numberOf(row.auditRetentionDays, base.auditRetentionDays)
  return {
    defaultIdentity: identity,
    enabledDomains: domains,
    writeConfirm: typeof row.writeConfirm === 'boolean' ? row.writeConfirm : base.writeConfirm,
    auditRetentionDays: Number.isFinite(retention) ? Math.min(365, Math.max(1, Math.trunc(retention))) : base.auditRetentionDays,
    autoUpgrade: typeof row.autoUpgrade === 'boolean' ? row.autoUpgrade : base.autoUpgrade,
  }
}

function applySettingsPatch(current: FeishuSettings, patch: Record<string, unknown>): FeishuSettings {
  const next: FeishuSettings = { ...current, enabledDomains: [...current.enabledDomains] }
  if (patch.defaultIdentity !== undefined) {
    if (patch.defaultIdentity !== 'user' && patch.defaultIdentity !== 'bot') {
      throw new FeishuError('FEISHU_INVALID_SETTINGS', 'defaultIdentity 只能是 user 或 bot', { hint: '例如 {"defaultIdentity":"user"}' })
    }
    next.defaultIdentity = patch.defaultIdentity
  }
  if (patch.enabledDomains !== undefined) {
    if (!Array.isArray(patch.enabledDomains)) {
      throw new FeishuError('FEISHU_INVALID_SETTINGS', 'enabledDomains 必须是业务域数组', { hint: `可选值：${FEISHU_DOMAINS.join(', ')}` })
    }
    const domains: FeishuDomain[] = []
    for (const item of patch.enabledDomains) {
      if (typeof item !== 'string' || !(FEISHU_DOMAINS as readonly string[]).includes(item)) {
        throw new FeishuError('FEISHU_INVALID_SETTINGS', `enabledDomains 含未知业务域：${describeValue(item)}`, { hint: `可选值：${FEISHU_DOMAINS.join(', ')}` })
      }
      if (!domains.includes(item as FeishuDomain)) domains.push(item as FeishuDomain)
    }
    next.enabledDomains = domains
  }
  if (patch.writeConfirm !== undefined) {
    if (typeof patch.writeConfirm !== 'boolean') throw new FeishuError('FEISHU_INVALID_SETTINGS', 'writeConfirm 必须是布尔值')
    next.writeConfirm = patch.writeConfirm
  }
  if (patch.autoUpgrade !== undefined) {
    if (typeof patch.autoUpgrade !== 'boolean') throw new FeishuError('FEISHU_INVALID_SETTINGS', 'autoUpgrade 必须是布尔值')
    next.autoUpgrade = patch.autoUpgrade
  }
  if (patch.auditRetentionDays !== undefined) {
    const value = patch.auditRetentionDays
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 365) {
      throw new FeishuError('FEISHU_INVALID_SETTINGS', 'auditRetentionDays 必须是 1–365 的整数', { hint: '例如 {"auditRetentionDays":30}' })
    }
    next.auditRetentionDays = value
  }
  return next
}

function parseAuthData(data: Record<string, unknown>): FeishuAuthStatus {
  const identities = isRecord(data.identities) ? data.identities : {}
  const user = isRecord(identities.user) ? identities.user : {}
  const bot = isRecord(identities.bot) ? identities.bot : {}
  const rawIdentity = stringOf(data.identity).trim()
  const identity = rawIdentity === 'user' || rawIdentity === 'bot'
    ? rawIdentity
    : (user.available === true ? 'user' : bot.available === true ? 'bot' : 'none')
  const status: FeishuAuthStatus = { loggedIn: identity !== 'none', identity }
  const userName = stringOf(user.userName).trim() || stringOf(user.name).trim()
  if (userName) status.userName = userName
  const openId = stringOf(user.openId).trim()
  if (openId) status.openId = openId
  const scopes = stringOf(user.scope).split(/\s+/).map(item => item.trim()).filter(Boolean)
  if (scopes.length > 0) status.scopes = scopes
  const userError = isRecord(user.error) ? user.error : {}
  const missingScopes = listOfStrings(userError.missing_scopes ?? userError.missingScopes)
  if (missingScopes.length > 0) {
    status.missingScopes = missingScopes
    const hint = stringOf(user.hint).trim() || stringOf(userError.hint).trim()
    if (hint) status.error = hint
  }
  return status
}

/** 把 CLI 结果转成含 code/hint/missingScopes 的 FeishuError。 */
function actionableError(result: LarkCliResult, fallbackMessage: string): FeishuError {
  const code = result.errorCode || (result.ok ? 'FEISHU_FAILED' : `EXIT_${result.code}`)
  const message = result.error || fallbackMessage
  const hint = result.hint || (result.confirmationRequired ? '请向用户确认后传入 confirm=true 重试；可先用 dryRun=true 预览请求' : '请稍后重试；若持续失败请检查飞书接入状态与授权')
  if (result.missingScopes.length > 0) return new FeishuError(code, message, { hint, missingScopes: result.missingScopes })
  return new FeishuError(code, message, { hint })
}

/** 把 CLI 结果转成工具/路由统一的业务操作结果。 */
function operationResult(result: LarkCliResult, dryRun: boolean): FeishuOperationResult {
  return {
    ok: result.ok,
    dryRun,
    confirmationRequired: result.confirmationRequired,
    code: result.ok ? '' : result.errorCode,
    data: result.data,
    error: result.error,
    hint: result.hint,
    missingScopes: result.missingScopes,
  }
}

function sanitizeBaseName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 120)
  return cleaned || 'file.bin'
}

function extensionForMime(mime: string): string {
  const value = mime.trim().toLowerCase()
  if (value === 'application/pdf') return '.pdf'
  if (value === 'image/png') return '.png'
  if (value === 'image/jpeg') return '.jpg'
  if (value === 'image/gif') return '.gif'
  if (value === 'image/webp') return '.webp'
  if (value === 'text/plain') return '.txt'
  if (value === 'text/markdown') return '.md'
  if (value === 'application/json') return '.json'
  if (value === 'text/csv') return '.csv'
  if (value === 'application/zip') return '.zip'
  if (value === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return '.docx'
  if (value === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return '.xlsx'
  if (value === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') return '.pptx'
  return ''
}

/**
 * 飞书接入服务。
 * @param options - 宿主凭据存储、数据目录与可注入的 runner/fetch/spawn/时钟。
 */
export class FeishuService {
  readonly runner: LarkCliRunner
  readonly dataDir: string
  private readonly credentials: FeishuCredentialStore
  private readonly now: () => number
  private readonly autoUpgradeHook: ((service: FeishuService) => void) | undefined
  private config: { appId: string; brand: FeishuBrand } = { appId: '', brand: 'feishu' }
  private settingsValue: FeishuSettings = defaultFeishuSettings()
  private pending: FeishuPendingAuth | null = null
  private loaded = false

  constructor(options: FeishuServiceOptions) {
    this.credentials = options.credentials
    this.now = options.now ?? Date.now
    this.autoUpgradeHook = options.autoUpgradeHook
    this.runner = options.runner ?? new LarkCliRunner({
      ...(options.packageRoot ? { packageRoot: options.packageRoot } : {}),
      ...(options.dataDir ? { dataRoot: options.dataDir } : {}),
      ...(options.dshHome ? { dshHome: options.dshHome } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(options.platform ? { platform: options.platform } : {}),
      ...(options.arch ? { arch: options.arch } : {}),
      ...(options.env ? { env: options.env } : {}),
      ...(options.spawn ? { spawn: options.spawn } : {}),
      ...(options.explicitCliPath ? { explicitPath: options.explicitCliPath } : {}),
      ...(options.bundledDir ? { bundledDir: options.bundledDir } : {}),
      ...(options.resourcesPath ? { resourcesPath: options.resourcesPath } : {}),
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.maxOutputBytes ? { maxOutputBytes: options.maxOutputBytes } : {}),
      ...(options.checksumProvider ? { checksumProvider: options.checksumProvider } : {}),
    })
    this.dataDir = options.runner ? options.runner.dataRoot : (options.dataDir ?? this.runner.dataRoot)
  }

  /** 飞书域数据目录 `$DSH_HOME/awbotdsh-ecosystem/feishu`。 */
  feishuDir(): string {
    return join(this.dataDir, 'feishu')
  }

  /** 非敏感配置与用户设置文件。 */
  settingsFile(): string {
    return join(this.feishuDir(), 'settings.json')
  }

  /** CLI 调用审计日志（JSONL）。 */
  auditFile(): string {
    return join(this.feishuDir(), 'audit.jsonl')
  }

  /** 加载 settings.json；幂等。 */
  async init(): Promise<void> {
    if (this.loaded) return
    const raw = await readJsonFile(this.settingsFile())
    const row = isRecord(raw) ? raw : {}
    this.config = {
      appId: stringOf(row.appId).trim(),
      brand: row.brand === 'lark' ? 'lark' : 'feishu',
    }
    this.settingsValue = normalizeFeishuSettings(row.settings)
    this.loaded = true
    await this.pruneAudit().catch(() => undefined)
  }

  private async persistState(): Promise<void> {
    await writeJsonFile(this.settingsFile(), {
      version: 1,
      appId: this.config.appId,
      brand: this.config.brand,
      settings: this.settingsValue,
    })
  }

  private async readSecret(): Promise<string> {
    try {
      const value = await this.credentials.get(FEISHU_APP_SECRET_CREDENTIAL)
      return typeof value === 'string' ? value.trim() : ''
    } catch {
      return ''
    }
  }

  private async secretSaved(): Promise<boolean> {
    try {
      if (typeof this.credentials.exists === 'function') {
        if (await this.credentials.exists(FEISHU_APP_SECRET_CREDENTIAL)) return true
      }
    } catch {
      // exists 探测失败时退回读取值判断
    }
    return (await this.readSecret()).length > 0
  }

  private async cliCredentials(): Promise<LarkCliCredentials> {
    const appSecret = await this.readSecret()
    const credentials: LarkCliCredentials = {
      appId: this.config.appId,
      brand: this.config.brand,
      defaultIdentity: this.settingsValue.defaultIdentity,
    }
    if (appSecret) credentials.appSecret = appSecret
    return credentials
  }

  private async runCli(action: string, domain: string, args: string[], options: LarkCliRunOptions = {}): Promise<LarkCliResult> {
    const started = this.now()
    const credentials = await this.cliCredentials()
    const secret = credentials.appSecret ?? ''
    const extraSecrets = options.secrets ?? []
    const runOptions: LarkCliRunOptions = {
      ...options,
      credentials,
      ...(secret || extraSecrets.length > 0 ? { secrets: secret ? [secret, ...extraSecrets] : extraSecrets } : {}),
    }
    const result = await this.runner.run(args, runOptions)
    const durationMs = Math.max(0, this.now() - started)
    await this.appendAudit({
      ts: started,
      iso: new Date(started).toISOString(),
      action,
      domain,
      identity: options.identity ?? this.settingsValue.defaultIdentity,
      ok: result.ok,
      code: result.ok ? '' : result.errorCode,
      durationMs,
    }).catch(() => undefined)
    return result
  }

  private async appendAudit(entry: FeishuAuditEntry): Promise<void> {
    await mkdir(this.feishuDir(), { recursive: true, mode: 0o700 })
    await appendFile(this.auditFile(), `${JSON.stringify(entry)}\n`, { mode: 0o600 })
  }

  private async readAuditEntries(): Promise<FeishuAuditEntry[]> {
    let text = ''
    try {
      text = await readFile(this.auditFile(), 'utf8')
    } catch {
      return []
    }
    const entries: FeishuAuditEntry[] = []
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (!isRecord(parsed)) continue
        entries.push({
          ts: numberOf(parsed.ts, 0),
          iso: stringOf(parsed.iso),
          action: stringOf(parsed.action),
          domain: stringOf(parsed.domain),
          identity: stringOf(parsed.identity),
          ok: parsed.ok === true,
          code: stringOf(parsed.code),
          durationMs: numberOf(parsed.durationMs, 0),
        })
      } catch {
        // 单行损坏只跳过该行，不影响其它审计记录
      }
    }
    return entries
  }

  private async pruneAudit(): Promise<void> {
    const entries = await this.readAuditEntries()
    if (entries.length === 0) return
    const retentionDays = Math.max(1, Math.trunc(this.settingsValue.auditRetentionDays))
    const cutoff = this.now() - retentionDays * 86_400_000
    const kept = entries.filter(entry => entry.ts >= cutoff)
    if (kept.length === entries.length) return
    const file = this.auditFile()
    if (kept.length === 0) {
      await rm(file, { force: true })
      return
    }
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(file, `${kept.map(entry => JSON.stringify(entry)).join('\n')}\n`, { mode: 0o600 })
  }

  private async auditCount(): Promise<number> {
    return (await this.readAuditEntries()).length
  }

  /**
   * 列出最近审计记录（新→旧）。
   * @param limit - 条数上限，1–200，默认 50。
   */
  async audit(limit = 50): Promise<FeishuAuditEntry[]> {
    await this.init()
    await this.pruneAudit().catch(() => undefined)
    const bounded = Math.min(200, Math.max(1, Math.trunc(limit) || 50))
    const entries = await this.readAuditEntries()
    return entries.slice(-bounded).reverse()
  }

  /** 清空审计日志。 */
  async clearAudit(): Promise<void> {
    await this.init()
    await rm(this.auditFile(), { force: true })
  }

  /** 读取授权状态并刷新。 */
  private async fetchAuthStatus(): Promise<FeishuAuthStatus> {
    const result = await this.runCli('auth/status', 'auth', ['auth', 'status', '--json'], { timeoutMs: 15_000 })
    if (!result.ok) {
      return { loggedIn: false, identity: 'none', ...(result.error ? { error: result.error } : {}) }
    }
    return parseAuthData(isRecord(result.data) ? result.data : {})
  }

  private currentPending(): FeishuPendingAuth | null {
    if (!this.pending) return null
    if (this.pending.expiresAt !== undefined && this.now() > this.pending.expiresAt) {
      this.pending = null
      return null
    }
    const pending = this.pending
    const copy: FeishuPendingAuth = { deviceCode: pending.deviceCode, verificationUrl: pending.verificationUrl }
    if (pending.qrDataUrl) copy.qrDataUrl = pending.qrDataUrl
    if (pending.expiresAt !== undefined) copy.expiresAt = pending.expiresAt
    return copy
  }

  /** 通知外部安排后台升级检查：仅在开启 autoUpgrade 且调用方注入钩子时触发，不阻塞当前操作。 */
  private notifyAutoUpgrade(): void {
    if (!this.settingsValue.autoUpgrade || !this.autoUpgradeHook) return
    try {
      this.autoUpgradeHook(this)
    } catch {
      // 升级检查失败不影响当前工具调用。
    }
  }

  /** 综合状态：无 CLI/未授权不抛错，用布尔与错误字段表达。 */
  async status(): Promise<FeishuStatus> {
    await this.init()
    this.notifyAutoUpgrade()
    let resolution: LarkCliResolution
    try {
      resolution = await this.runner.resolve()
    } catch (error) {
      resolution = {
        available: false,
        version: '',
        expectedVersion: LARK_CLI_VERSION,
        path: '',
        source: 'none',
        bundled: false,
        lastError: error instanceof Error ? error.message : String(error),
      }
    }
    const appSecretSaved = await this.secretSaved()
    const update = this.runner.cachedUpdate()
    const cli: FeishuCliStatus = {
      available: resolution.available,
      version: resolution.version,
      expectedVersion: resolution.expectedVersion,
      path: resolution.path,
      source: resolution.source,
      bundled: resolution.bundled,
      ...(update?.ok && update.available ? { updateAvailable: true, latestVersion: update.latestVersion } : {}),
      ...(resolution.lastError ? { lastError: resolution.lastError } : {}),
    }
    const auth: FeishuAuthStatus = resolution.available && this.config.appId
      ? await this.fetchAuthStatus()
      : { loggedIn: false, identity: 'none' }
    await this.pruneAudit().catch(() => undefined)
    const auditCount = await this.auditCount().catch(() => 0)
    return {
      configured: Boolean(this.config.appId) && appSecretSaved,
      appId: this.config.appId,
      brand: this.config.brand,
      appSecretSaved,
      cli,
      auth,
      settings: { ...this.settingsValue, enabledDomains: [...this.settingsValue.enabledDomains] },
      pendingAuth: this.currentPending(),
      auditCount,
    }
  }

  /** 保存配置：校验 AppID/brand；AppSecret 仅在非空时写入宿主凭据服务且永不回显。 */
  async saveConfig(input: FeishuConfigInput): Promise<FeishuConfigSummary> {
    await this.init()
    const appId = input.appId === undefined ? this.config.appId : input.appId.trim()
    if (!APP_ID_PATTERN.test(appId)) {
      throw new FeishuError('FEISHU_INVALID_APP_ID', 'AppID 格式不正确（应形如 cli_xxxxxxxx）', { hint: '请从飞书开放平台「凭证与基础信息」复制 App ID' })
    }
    let brand: FeishuBrand = this.config.brand
    if (input.brand !== undefined) {
      const value = input.brand.trim()
      if (value !== 'feishu' && value !== 'lark') {
        throw new FeishuError('FEISHU_INVALID_BRAND', 'brand 只能是 feishu 或 lark', { hint: '国内飞书用 feishu，海外 Lark 用 lark' })
      }
      brand = value
    }
    if (input.appSecret !== undefined) {
      const secret = input.appSecret.trim()
      if (secret.length > 512) throw new FeishuError('FEISHU_INVALID_APP_SECRET', 'AppSecret 长度异常')
      if (secret) await this.credentials.set(FEISHU_APP_SECRET_CREDENTIAL, secret)
    }
    this.config = { appId, brand }
    await this.persistState()
    const appSecretSaved = await this.secretSaved()
    return { ok: true, configured: appSecretSaved, appId, brand, appSecretSaved }
  }

  /** 清除配置与凭据，并默认退出登录（不返回 token）。 */
  async clearConfig(input: { logout?: boolean } = {}): Promise<FeishuClearConfigResult> {
    await this.init()
    try {
      await this.credentials.remove(FEISHU_APP_SECRET_CREDENTIAL)
    } catch {
      // 凭据服务不可用时仍继续清除非敏感配置
    }
    this.config = { appId: '', brand: 'feishu' }
    this.pending = null
    await this.persistState()
    let logout: FeishuLogoutResult | null = null
    if (input.logout !== false) logout = await this.logout()
    return { ok: true, cleared: true, logout }
  }

  /** 校验并保存设置；只接受已知字段且严格校验类型。 */
  async saveSettings(patch: Record<string, unknown>): Promise<FeishuSettings> {
    await this.init()
    this.settingsValue = applySettingsPatch(this.settingsValue, patch)
    await this.persistState()
    return { ...this.settingsValue, enabledDomains: [...this.settingsValue.enabledDomains] }
  }

  private async ensureLoginReady(): Promise<void> {
    if (!this.config.appId || !(await this.secretSaved())) {
      throw new FeishuError('FEISHU_NOT_CONFIGURED', '尚未保存飞书 AppID 或 AppSecret', { hint: '先调用 POST feishu/config 保存 appId 与 appSecret（AppSecret 只写入宿主凭据服务）' })
    }
    const resolution = await this.runner.resolve()
    if (!resolution.available) {
      throw new FeishuError('FEISHU_CLI_UNAVAILABLE', resolution.lastError ?? '未找到可用的 lark-cli', { hint: '调用 POST feishu/cli/install 安装随包 CLI，或把 lark-cli 加入 PATH' })
    }
  }

  private async renderQr(url: string): Promise<string | undefined> {
    const dir = join(this.feishuDir(), 'qrcode')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const fileName = `qr-${randomBytes(6).toString('hex')}.png`
    const filePath = join(dir, fileName)
    try {
      const result = await this.runCli('auth/qrcode', 'auth', ['auth', 'qrcode', url, '--output', fileName, '--size', '256'], { cwd: dir, timeoutMs: 15_000 })
      if (!result.ok) return undefined
      const bytes = await readFile(filePath)
      if (bytes.length === 0 || bytes.length > 2 * 1024 * 1024) return undefined
      return `data:image/png;base64,${bytes.toString('base64')}`
    } catch {
      return undefined
    } finally {
      await rm(filePath, { force: true }).catch(() => undefined)
    }
  }

  /**
   * 发起设备码登录：`auth login --no-wait --json` 拿授权链接与 device_code，再尝试 `auth qrcode` 生成 PNG。
   * @param input - 可选 domains/recommend/scope（透传给 CLI 的 scope 选择参数）。
   */
  async startLogin(input: FeishuLoginStartInput = {}): Promise<FeishuPendingAuth> {
    await this.init()
    await this.ensureLoginReady()
    const args = ['auth', 'login', '--no-wait', '--json']
    const scope = typeof input.scope === 'string' ? input.scope.trim() : ''
    if (scope) {
      if (scope.length > 4000) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'scope 过长')
      args.push('--scope', scope)
    }
    if (input.recommend === true) args.push('--recommend')
    const domains = Array.isArray(input.domains) ? input.domains.map(item => (typeof item === 'string' ? item.trim() : '')).filter(Boolean) : []
    if (domains.length > 0) {
      for (const domain of domains) {
        if (!/^[a-z][a-z0-9_-]{0,39}$/.test(domain)) throw new FeishuError('FEISHU_INVALID_ARGUMENT', `domains 含非法业务域：${domain}`)
      }
      args.push('--domain', domains.join(','))
    }
    const result = await this.runCli('auth/login/start', 'auth', args, { timeoutMs: 25_000 })
    if (!result.ok) throw actionableError(result, '发起飞书授权失败')
    const row = isRecord(result.data) ? result.data : {}
    const deviceCode = stringOf(row.device_code).trim() || stringOf(row.deviceCode).trim()
    const verificationUrl = stringOf(row.verification_url).trim()
      || stringOf(row.verification_uri_complete).trim()
      || stringOf(row.verification_uri).trim()
    if (!deviceCode || !verificationUrl) {
      throw new FeishuError('FEISHU_AUTH_BAD_RESPONSE', 'lark-cli 未返回授权链接或 device_code', { hint: '请确认 lark-cli 版本为 1.0.101，并检查 AppID/AppSecret 是否正确' })
    }
    const expiresIn = Math.min(3600, Math.max(30, Math.trunc(numberOf(row.expires_in, 300))))
    const qrDataUrl = await this.renderQr(verificationUrl)
    const pending: FeishuPendingAuth = {
      deviceCode,
      verificationUrl,
      ...(qrDataUrl ? { qrDataUrl } : {}),
      expiresAt: this.now() + expiresIn * 1000,
    }
    this.pending = pending
    return { ...pending }
  }

  /**
   * 轮询完成登录：`auth login --device-code <code> --json`。CLI 自身会阻塞等待扫码；
   * 超时视为仍在等待（保留 pending），用户完成后刷新授权状态并清空 pending。
   * @param deviceCode - 可选；缺省取当前 pending 的 deviceCode。
   * @param options - 可选轮询超时（默认 30s）。
   */
  async pollLogin(deviceCode?: string, options: { timeoutMs?: number } = {}): Promise<FeishuLoginPollResult> {
    await this.init()
    const code = (deviceCode ?? this.pending?.deviceCode ?? '').trim()
    if (!code) {
      throw new FeishuError('FEISHU_AUTH_NO_PENDING', '当前没有待完成的飞书授权', { hint: '先调用 POST feishu/auth/start 获取授权链接或二维码' })
    }
    const result = await this.runCli('auth/login/poll', 'auth', ['auth', 'login', '--device-code', code, '--json'], { timeoutMs: options.timeoutMs ?? 30_000 })
    const data = isRecord(result.data) ? result.data : {}
    const event = stringOf(data.event).trim()
    const matchesPending = this.pending?.deviceCode === code
    if (result.ok || event === 'authorization_complete') {
      if (matchesPending) this.pending = null
      const missingScopes = listOfStrings(data.missing)
      const rowOpenId = stringOf(data.user_open_id).trim()
      const rowUserName = stringOf(data.user_name).trim()
      const rowScopes = stringOf(data.scope).split(/\s+/).map(item => item.trim()).filter(Boolean)
      let auth: FeishuAuthStatus = {
        loggedIn: true,
        identity: 'user',
        ...(rowUserName ? { userName: rowUserName } : {}),
        ...(rowOpenId ? { openId: rowOpenId } : {}),
        ...(rowScopes.length > 0 ? { scopes: rowScopes } : {}),
      }
      try {
        const fresh = await this.fetchAuthStatus()
        if (fresh.loggedIn) auth = fresh
      } catch {
        // 授权完成后的状态刷新失败不影响本次授权结果；下次 status 会重新读取
      }
      return { ok: true, status: 'authorized', pendingAuth: null, missingScopes, auth }
    }
    if (result.errorCode === 'CLI_TIMEOUT') {
      return { ok: true, status: 'pending', pendingAuth: this.currentPending(), missingScopes: [], code: result.errorCode }
    }
    if (event === 'authorization_failed') {
      if (matchesPending) this.pending = null
      const message = stringOf(data.error).trim() || result.error || '飞书授权失败'
      return { ok: false, status: 'failed', pendingAuth: null, missingScopes: result.missingScopes, code: result.errorCode || 'AUTHORIZATION_FAILED', error: message, hint: result.hint || '请重新发起授权并确认在浏览器完成同意' }
    }
    if (result.code === LARK_CLI_EXIT.network || result.retryable) {
      return { ok: false, status: 'pending', pendingAuth: this.currentPending(), missingScopes: result.missingScopes, code: result.errorCode, error: result.error, hint: result.hint || '网络异常，稍后重试轮询' }
    }
    if (matchesPending) this.pending = null
    return {
      ok: false,
      status: 'failed',
      pendingAuth: this.currentPending(),
      missingScopes: result.missingScopes,
      code: result.errorCode,
      error: result.error || '飞书授权失败',
      hint: result.hint,
    }
  }

  /** 退出登录：调用 `auth logout --json` 并清 pending；不返回任何令牌。 */
  async logout(): Promise<FeishuLogoutResult> {
    await this.init()
    this.pending = null
    const resolution = await this.runner.resolve()
    if (!resolution.available) {
      return { ok: true, loggedOut: false, reason: 'cli_unavailable' }
    }
    const result = await this.runCli('auth/logout', 'auth', ['auth', 'logout', '--json'], { timeoutMs: 20_000 })
    if (!result.ok) {
      return { ok: false, loggedOut: false, code: result.errorCode, error: result.error, hint: result.hint }
    }
    const row = isRecord(result.data) ? result.data : {}
    const reason = stringOf(row.reason).trim()
    return { ok: true, loggedOut: row.loggedOut === true, ...(reason ? { reason } : {}) }
  }

  /** 安装随包 CLI 到自管目录；没有随包二进制时报告现有可用版本或给出可行动错误。 */
  async installCli(): Promise<FeishuInstallCliResult> {
    await this.init()
    const installed: LarkCliInstallResult = await this.runner.installBundled()
    if (installed.ok) {
      return {
        ok: true,
        copied: installed.copied,
        available: true,
        path: installed.path,
        version: installed.version,
        source: installed.source,
        activeVersion: installed.activeVersion,
      }
    }
    const resolution = await this.runner.resolve()
    if (resolution.available) {
      return {
        ok: true,
        copied: false,
        available: true,
        path: resolution.path,
        version: resolution.version,
        source: resolution.source,
        ...(installed.error ? { error: installed.error } : {}),
        ...(installed.hint ? { hint: installed.hint } : {}),
      }
    }
    throw new FeishuError('FEISHU_CLI_UNAVAILABLE', installed.error ?? '未找到可用的 lark-cli，且当前安装包没有内置版本', { hint: installed.hint || '使用包含 runtime/vendor/lark-cli 的安装包，或安装官方 lark-cli 1.0.101' })
  }

  /** 检查或执行 CLI 升级；失败只返回结构化错误，不影响当前版本与正在进行的调用。 */
  async upgradeCli(input: { checkOnly?: boolean } = {}): Promise<FeishuUpgradeResult> {
    await this.init()
    const checkOnly = input.checkOnly === true
    const info: LarkCliUpdateInfo = await this.runner.checkUpdate()
    if (!info.ok) {
      return { ok: false, checkOnly, available: false, updated: false, currentVersion: info.currentVersion, latestVersion: info.latestVersion, error: info.error ?? '检查更新失败', ...(info.hint ? { hint: info.hint } : {}) }
    }
    if (checkOnly || !info.available) {
      return {
        ok: true,
        checkOnly,
        available: info.available,
        updated: false,
        currentVersion: info.currentVersion,
        latestVersion: info.latestVersion,
      }
    }
    const staged: LarkCliStagedUpgrade = await this.runner.stageUpgrade(info)
    if (!staged.ok) {
      return { ok: false, checkOnly, available: true, updated: false, currentVersion: info.currentVersion, latestVersion: info.latestVersion, error: staged.error ?? '暂存新版本失败', ...(staged.hint ? { hint: staged.hint } : {}) }
    }
    const applied: LarkCliApplyResult = await this.runner.applyStagedUpgrade(staged)
    return {
      ok: applied.ok,
      checkOnly,
      available: true,
      updated: applied.updated,
      currentVersion: info.currentVersion,
      latestVersion: info.latestVersion,
      ...(applied.version ? { version: applied.version } : {}),
      ...(applied.previousVersion ? { previousVersion: applied.previousVersion } : {}),
      ...(applied.error ? { error: applied.error } : {}),
      ...(applied.hint ? { hint: applied.hint } : {}),
    }
  }

  private appendFlag(args: string[], name: string, value: FeishuFlagValue): void {
    if (value === undefined) return
    if (typeof value === 'boolean') {
      if (value) args.push(`--${name}`)
      return
    }
    if (typeof value === 'number') {
      if (Number.isFinite(value)) args.push(`--${name}`, String(Math.trunc(value)))
      return
    }
    if (typeof value === 'string') {
      const cleaned = value.replace(/\u0000/g, '').slice(0, 8000)
      if (cleaned.trim()) args.push(`--${name}`, cleaned)
      return
    }
    if (isStringArray(value)) {
      for (const item of value.slice(0, 100)) {
        const cleaned = item.replace(/\u0000/g, '').slice(0, 2000)
        if (cleaned.trim()) args.push(`--${name}`, cleaned)
      }
    }
  }

  /**
   * 受控 shortcut 调用：业务域启用检查 → 白名单检查 → 写确认闸门 → 参数名/保留 flag 校验 → 审计。
   * @param call - 服务名、shortcut 命令、flag 映射、身份与确认/预览选项。
   */
  async runShortcut(call: FeishuShortcutCall): Promise<FeishuOperationResult> {
    await this.init()
    this.notifyAutoUpgrade()
    const domain = feishuDomainOfService(call.service)
    const enabled = this.settingsValue.enabledDomains.length === 0 || this.settingsValue.enabledDomains.includes(domain)
    const dryRun = call.dryRun === true
    if (!enabled) {
      return {
        ok: false,
        dryRun,
        confirmationRequired: false,
        code: 'FEISHU_DOMAIN_DISABLED',
        data: null,
        error: `飞书业务域未启用：${domain}`,
        hint: `在飞书接入设置里启用 ${domain} 后重试`,
        missingScopes: [],
      }
    }
    const allowed = FEISHU_ALLOWED_SHORTCUTS[call.service]
    if (!allowed.includes(call.command)) {
      throw new FeishuError('FEISHU_COMMAND_NOT_ALLOWED', `不在白名单内的 shortcut：${call.service} ${call.command}`, { hint: '只能调用受控飞书工具提供的 shortcut；不支持裸 api 路径' })
    }
    if (!this.config.appId) {
      throw new FeishuError('FEISHU_NOT_CONFIGURED', '尚未配置飞书 AppID', { hint: '先调用 POST feishu/config 保存 appId 与 appSecret' })
    }
    const write = isWriteShortcut(call.service, call.command)
    if (write && this.settingsValue.writeConfirm && call.confirm !== true && !dryRun) {
      return {
        ok: false,
        dryRun: false,
        confirmationRequired: true,
        code: 'CONFIRMATION_REQUIRED',
        data: null,
        error: `写操作需要用户确认：${call.service} ${call.command}`,
        hint: '先向用户说明将执行的操作并取得同意；确认后传入 confirm=true 重试，或先传 dryRun=true 预览请求',
        missingScopes: [],
      }
    }
    const args: string[] = [call.service, call.command]
    for (const [name, value] of Object.entries(call.flags ?? {})) {
      if (!FLAG_NAME_PATTERN.test(name) || RESERVED_FLAG_NAMES.has(name)) {
        throw new FeishuError('FEISHU_INVALID_ARGUMENT', `不支持的参数名：${name}`, { hint: '参数名只能是小写字母/数字/连字符，且不能覆盖 as/dry-run/format/yes/jq 等保留 flag' })
      }
      this.appendFlag(args, name, value)
    }
    if (write && call.confirm === true && !dryRun && isHighRiskShortcut(call.service, call.command)) args.push('--yes')
    const identity = call.identity ?? this.settingsValue.defaultIdentity
    const result = await this.runCli(call.action ?? `${call.service} ${call.command}`, domain, args, {
      identity,
      ...(dryRun ? { dryRun: true } : {}),
      ...(call.stdin !== undefined ? { stdin: call.stdin } : {}),
      ...(call.timeoutMs !== undefined ? { timeoutMs: call.timeoutMs } : {}),
      ...(call.cwd ? { cwd: call.cwd } : {}),
    })
    return operationResult(result, dryRun)
  }

  /** 发送文本消息（`im +messages-send`）；写操作受 writeConfirm 闸门约束。 */
  async sendTextMessage(input: FeishuSendMessageInput): Promise<FeishuOperationResult> {
    const chatId = typeof input.chatId === 'string' ? input.chatId.trim() : ''
    const userId = typeof input.userId === 'string' ? input.userId.trim() : ''
    const text = typeof input.text === 'string' ? input.text : ''
    if (Boolean(chatId) === Boolean(userId)) {
      throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'chatId 与 userId 必须二选一', { hint: '群聊传 chatId（oc_xxx），单聊传 userId（ou_xxx）' })
    }
    if (chatId && !CHAT_ID_PATTERN.test(chatId)) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'chatId 格式不正确（应以 oc_ 开头）')
    if (userId && !USER_ID_PATTERN.test(userId)) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'userId 格式不正确（应以 ou_ 开头）')
    if (!text.trim()) throw new FeishuError('FEISHU_INVALID_ARGUMENT', '消息文本不能为空')
    if (text.length > 20_000) throw new FeishuError('FEISHU_INVALID_ARGUMENT', '消息文本过长（最多 20000 字符）', { hint: '拆分为多条或在文档中发布后发送链接' })
    const flags: Record<string, FeishuFlagValue> = { text }
    if (chatId) flags['chat-id'] = chatId
    if (userId) flags['user-id'] = userId
    return await this.runShortcut({
      service: 'im',
      command: '+messages-send',
      flags,
      action: 'im/send',
      ...(input.as ? { identity: input.as } : {}),
      ...(input.confirm !== undefined ? { confirm: input.confirm } : {}),
      ...(input.dryRun !== undefined ? { dryRun: input.dryRun } : {}),
    })
  }

  /** 以 Markdown 创建云文档（`docs +create --doc-format markdown --content -`，正文走 stdin）。 */
  async publishMarkdownDoc(input: FeishuPublishDocInput): Promise<FeishuOperationResult> {
    const title = typeof input.title === 'string' ? input.title.trim() : ''
    const markdown = typeof input.markdown === 'string' ? input.markdown : ''
    if (!title) throw new FeishuError('FEISHU_INVALID_ARGUMENT', '文档标题不能为空')
    if (title.length > 200) throw new FeishuError('FEISHU_INVALID_ARGUMENT', '文档标题过长（最多 200 字符）')
    if (!markdown.trim()) throw new FeishuError('FEISHU_INVALID_ARGUMENT', '文档内容不能为空')
    if (markdown.length > 512 * 1024) throw new FeishuError('FEISHU_INVALID_ARGUMENT', '文档内容过长（最多 512KB）')
    const folderToken = typeof input.folderToken === 'string' ? input.folderToken.trim() : ''
    const flags: Record<string, FeishuFlagValue> = { 'doc-format': 'markdown', title, content: '-' }
    if (folderToken) flags['parent-token'] = folderToken
    return await this.runShortcut({
      service: 'docs',
      command: '+create',
      flags,
      stdin: markdown,
      action: 'docs/create',
      ...(input.as ? { identity: input.as } : {}),
      ...(input.confirm !== undefined ? { confirm: input.confirm } : {}),
      ...(input.dryRun !== undefined ? { dryRun: input.dryRun } : {}),
    })
  }

  /** 上传文件到云空间（`drive +upload`）：支持本地路径或 base64（临时落盘后上传并清理）。 */
  async uploadFile(input: FeishuUploadFileInput): Promise<FeishuOperationResult> {
    await this.init()
    const localPath = typeof input.path === 'string' ? input.path.trim() : ''
    const base64Raw = typeof input.base64 === 'string' ? input.base64.replace(/\s+/g, '') : ''
    if (Boolean(localPath) === Boolean(base64Raw)) {
      throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'path 与 base64 必须二选一')
    }
    const folderToken = typeof input.folderToken === 'string' ? input.folderToken.trim() : ''
    const requestedName = typeof input.name === 'string' ? sanitizeBaseName(input.name) : ''
    const run = async (fileArg: string, nameArg: string, cwd?: string): Promise<FeishuOperationResult> => {
      const flags: Record<string, FeishuFlagValue> = { file: fileArg }
      if (nameArg) flags.name = nameArg
      if (folderToken) flags['folder-token'] = folderToken
      return await this.runShortcut({
        service: 'drive',
        command: '+upload',
        flags,
        action: 'drive/upload',
        ...(cwd ? { cwd } : {}),
        ...(input.as ? { identity: input.as } : {}),
        ...(input.confirm !== undefined ? { confirm: input.confirm } : {}),
        ...(input.dryRun !== undefined ? { dryRun: input.dryRun } : {}),
      })
    }
    if (localPath) return await run(localPath, requestedName)
    if (!BASE64_PATTERN.test(base64Raw)) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'base64 内容格式不正确')
    const bytes = Buffer.from(base64Raw, 'base64')
    if (bytes.length === 0) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'base64 内容为空')
    if (bytes.length > 20 * 1024 * 1024) throw new FeishuError('FEISHU_INVALID_ARGUMENT', 'base64 上传内容过大（最多 20MB）；大文件请使用 path')
    const mime = typeof input.mime === 'string' ? input.mime.trim() : ''
    const extension = extensionForMime(mime)
    let remoteName = requestedName
    if (!remoteName) remoteName = `upload${extension || '.bin'}`
    else if (extension && !/\.[A-Za-z0-9]{1,8}$/.test(remoteName)) remoteName = `${remoteName}${extension}`
    const dir = join(this.feishuDir(), 'uploads')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const localName = `up-${randomBytes(4).toString('hex')}-${remoteName}`
    const tempPath = join(dir, localName)
    try {
      await writeFile(tempPath, bytes, { mode: 0o600 })
      return await run(localName, remoteName, dir)
    } finally {
      await rm(tempPath, { force: true }).catch(() => undefined)
    }
  }
}

export default FeishuService
export type { FeishuCliSource, FeishuIdentity, LarkCliResult, LarkCliUpdateInfo } from './cli.ts'
