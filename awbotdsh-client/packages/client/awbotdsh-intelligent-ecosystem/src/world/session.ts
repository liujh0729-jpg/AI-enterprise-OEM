/**
 * 世界域会话适配器：把并入前的「小世界」上游 runtime 挂到智慧生态宿主上。
 *
 * - 上游源码整树保存在包根 `runtime/`（内容与上游一致，便于随上游升级重放），
 *   这里只做适配，不复制、不改写其中任何实现。
 * - 数据目录默认 `$DSH_HOME/awbotdsh-ecosystem/world`（设计 §8.1），
 *   `AWBOT_SMALL_WORLD_DATA_DIR` 优先，兼容并入前已经指过去的部署。
 * - 旧小世界目录只做只读提示：搬运与回滚由迁移器负责，本会话不搬、不写旧目录。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/world/session
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import { dshHome } from '../settings.ts'

/** 世界域失败码；HTTP 层按码交给客户端分支，不解析文案。 */
export type WorldErrorCode =
  | 'world.action-missing'
  | 'world.action-unknown'
  | 'world.body-invalid'
  | 'world.body-too-large'
  | 'world.closing'
  | 'world.failed'
  | 'world.forbidden'
  | 'world.init-failed'
  | 'world.method-not-allowed'
  | 'world.runtime-unavailable'
  | 'world.social-action-required'
  | 'world.store-unavailable'

/** 带 HTTP 状态的世界域失败；上游纯 `Error` 由路由层补成 `world.failed`。 */
export class WorldError extends Error {
  readonly code: WorldErrorCode
  readonly status: number

  constructor (code: WorldErrorCode, message: string, status = 400) {
    super(message)
    this.name = 'WorldError'
    this.code = code
    this.status = status
  }
}

/** 世界库内容行（`contents` 表），字段名沿用上游，客户端照旧读取。 */
export interface WorldContentRow {
  id: string
  kind: string
  title: string
  body: string
  visibility: string
  updated_at: number
}

/** 世界库文件行（`files` 表）。 */
export interface WorldFileRow {
  id: string
  size: number
  mime: string
  created_at: number
}

/** 世界库频道行（`channels` 表）。 */
export interface WorldChannelRow {
  id: string
  name: string
  icon: string | null
  custom: number
}

/** 会话线程摘要（`listChats` 的 `threads`）。 */
export interface WorldChatRow {
  id: string
  kind: string
  message_count: number
  last_message_at: number | null
}

/** 直播状态：`supported` 为 false 表示宿主没接媒体适配器。 */
export interface WorldLiveState {
  active?: boolean
  mode?: string | null
  supported?: boolean
  message?: string
}

/** 世界首页快照，字段与上游 `readHome` 一致，供既有客户端直接渲染。 */
export interface WorldHome {
  name: string
  visibility: string
  contents: WorldContentRow[]
  gallery: WorldContentRow[]
  files: WorldFileRow[]
  channels: WorldChannelRow[]
  chats: WorldChatRow[]
  live: WorldLiveState
}

/** 旧小世界目录提示：只报告位置与只读约定，不承载搬运结果。 */
export interface WorldLegacyNotice {
  path: string
  readOnly: true
  message: string
}

/**
 * 上游 runtime 里世界域用到的成员；其余能力由各自域按需接入。
 * `open` / `status` 是可选成员：早期 runtime 不暴露它们时，
 * 会话按「开放回退为当前状态、诊断回退为未就绪」处理，而不是抛错。
 */
export interface WorldRuntime {
  init (): Promise<unknown>
  status?(): unknown
  listChats (input: Record<string, unknown>): unknown
  social (action: string, input?: Record<string, unknown>): Promise<unknown>
  obsSetup (input?: { host?: string }): unknown
  pair (code: string, name: string): Promise<unknown>
  open?(): Promise<unknown>
  close (): Promise<unknown>
  setVisibility (value: string): Promise<unknown>
  backup (destination: string, password: string): Promise<unknown>
  restoreInspect (filename: string, password: string): Promise<unknown>
  restore (filename: string, password: string, confirmation: string): Promise<unknown>
  network (): Promise<unknown>
  themes (): unknown
  setTheme (id: string): unknown
  importTheme (content: string): unknown
  themeTemplate (): unknown
  exportSource (destination: string): Promise<unknown>
  whipState (): unknown
  whipStop (): unknown
  shutdown (): Promise<void>
  store?: WorldStore
  live?: { status?: WorldLiveState }
  room?: { status?: WorldLiveState }
}

/** runtime 的世界库读写口：只声明这里用到的部分。 */
interface WorldStore {
  setting (key: string, fallback?: string): string | null
  setSetting? (key: string, value: string): void
  list (kind: string): WorldContentRow[]
  db: { prepare (sql: string): { all (...params: unknown[]): unknown[] } }
}

/**
 * 开放上线前把运行时探测到的全球单播 IPv6 写进运行时设置。
 * 上游 `open()` 只信 `store.setting('ipv6')`，不会自己探测；并入前的桥接层
 * 每次开放前都会做这一步，合并后漏接导致明明配好了 IPv6 仍报未检测到。
 */
export async function diagnoseRuntimeAddress (runtime: WorldRuntime): Promise<unknown> {
  if (typeof runtime.network !== 'function') return {}
  const report = recordOf(await runtime.network())
  const addresses = arrayOf<unknown>(report.globalAddresses).filter((value): value is string => typeof value === 'string')
  const store = runtime.store
  const configured = store?.setting('ipv6')
  if (configured && addresses.includes(configured)) return report
  const preferred = report.preferredAddress
  if (typeof preferred === 'string' && addresses.includes(preferred) && typeof store?.setSetting === 'function') {
    store.setSetting('ipv6', preferred)
  }
  return report
}

/**
 * 路由消费的会话接口：路由不依赖上游 runtime，测试用内存实现替换即可。
 * `shutdown` 由注册方在 effect 拆除时调用，保证会话不随路由泄漏。
 */
export interface WorldSessionLike {
  /** false 表示已进入关闭流程，新请求应被拒绝。 */
  readonly available: boolean
  /** 幂等初始化；失败后可重试。 */
  init (): Promise<void>
  /** 最近一次运行状态；未初始化时只有 `ready: false`。 */
  status (): unknown
  /** 世界首页快照。 */
  home (): Promise<WorldHome>
  /** 社交动作透传，`action` 是上游社交服务的动作名。 */
  social (action: string, input: Record<string, unknown>): Promise<unknown>
  /** OBS 推流参数；`host` 缺省时由上游按已保存的对外地址推断。 */
  liveObs (input?: { host?: string }): Promise<unknown>
  pair (code: string, name: string): Promise<unknown>
  /** 开放世界；运行时没有 `open()` 时回退为当前状态。 */
  open (): Promise<unknown>
  /** 诊断：返回运行时自身状态；运行时没有 `status()` 时返回 `{ ready: true }`。 */
  diagnose (): Promise<unknown>
  openWorld (): Promise<unknown>
  close (): Promise<unknown>
  setVisibility (value: string): Promise<unknown>
  ipv6 (): Promise<unknown>
  backup (destination: string, password: string): Promise<unknown>
  restoreInspect (filename: string, password: string): Promise<unknown>
  restore (filename: string, password: string, confirmation: string): Promise<unknown>
  themes (): unknown
  setTheme (id: string): unknown
  importTheme (content: string): unknown
  themeTemplate (): unknown
  sourceState (): Promise<unknown>
  exportSource (destination: string): Promise<unknown>
  whipState (): unknown
  whipStop (): unknown
  listPendingComments (): Promise<Array<{ id: string; content_id: string; created_at: number }>>
  /** 停止 runtime 并释放句柄；可重复调用。 */
  shutdown (): Promise<void>
}

/** 世界数据目录：显式覆盖优先，否则 `$DSH_HOME/awbotdsh-ecosystem/world`。 */
export function worldDataDir (): string {
  const override = process.env.AWBOT_SMALL_WORLD_DATA_DIR?.trim()
  return override ? override : path.join(dshHome(), 'awbotdsh-ecosystem', 'world')
}

/**
 * 并入前的小世界数据目录。
 * 覆盖变量一旦给出，它本身就是世界数据目录，此时没有第二个旧目录可提示。
 */
export function legacyWorldDir (): string | null {
  if (process.env.AWBOT_SMALL_WORLD_DATA_DIR?.trim()) return null
  const base = process.env.APPDATA || process.env.HOME || process.cwd()
  return path.join(base, 'AWBotDSH', 'data', 'plugins', 'xiaoshijie')
}

/**
 * 定位包根 `runtime/`。
 * 源码运行（`src/world/session.ts`）与打包运行（`lib/index.js`）到包根的深度不同，
 * 因此逐级向上找带 `lib/runtime.js` 的 `runtime` 目录，两种布局都能命中。
 */
function runtimeRoot (): string {
  const start = fileURLToPath(new URL('.', import.meta.url))
  let dir = start
  for (let depth = 0; depth < 4; depth += 1) {
    const candidate = path.join(dir, 'runtime')
    if (existsSync(path.join(candidate, 'lib', 'runtime.js'))) return candidate
    dir = path.dirname(dir)
  }
  return path.join(start, '..', '..', 'runtime')
}

function messageOf (error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

/** 把上游的 unknown 结果按对象读取，非对象包成 `{ value }`，避免散落的断言。 */
function recordOf (value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : { value }
}

function arrayOf<T> (value: unknown): T[] {
  return Array.isArray(value) ? value as T[] : []
}

/** 上游 `listChats` 返回 `{ threads }`；形状不符时按空列表处理，首页照常渲染。 */
function chatsOf (value: unknown): WorldChatRow[] {
  return arrayOf<WorldChatRow>(recordOf(value).threads)
}

/**
 * 上游 runtime 的凭据适配器契约：两个成员都按可选处理。
 * 上游在每位成员上做能力探测，缺失时降级（社交身份则直接报
 * `secure credential adapter unavailable`），因此宿主没有凭据服务时给空对象。
 */
export type RuntimeCredentialAdapter = {
  getCredential?: (name: string) => Promise<string | null>
  setCredential?: (name: string, value: string) => Promise<void>
}

/**
 * 上游连字符凭据名转宿主的 CredentialRef：
 * `small-world-social-identity` → `SMALL_WORLD_SOCIAL_IDENTITY`。
 * 宿主只接受环境变量式引用（`[A-Za-z_][A-Za-z0-9_]*`），其余字符统一换成下划线。
 */
export function runtimeCredentialRef (name: string): CredentialRef {
  return credentialRef(name.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase())
}

/**
 * 把宿主 `ctx.get('credentials')` 的 `resolve`/`set` 映射成上游需要的
 * `getCredential`/`setCredential`。这是两者之间唯一的翻译点。
 *
 * 凭据服务按调用时解析：它在会话加载时可能尚未 ACTIVE，若把服务快照进闭包，
 * 之后的社交身份读写会永久不可用。服务仍缺席时给出可操作错误，而不是伪装成空值。
 */
export function runtimeCredentialAdapter (context: Context): RuntimeCredentialAdapter {
  const requireCredentials = () => {
    const credentials = context.get('credentials')
    if (!credentials) throw new Error('凭据服务不可用：社交身份需要宿主在「设置 → 账号」启用安全凭据存储')
    return credentials
  }
  return {
    getCredential: async (name: string) => (await requireCredentials().resolve(runtimeCredentialRef(name)))?.value ?? null,
    setCredential: async (name: string, value: string) => { await requireCredentials().set(runtimeCredentialRef(name), value) },
  }
}

/** 会话构造参数。 */
export interface WorldSessionOptions {
  /** 覆盖世界数据目录；省略时按覆盖变量与 `$DSH_HOME` 约定解析。 */
  dataDir?: string
  /** 已建好的上游 runtime：省略时从包根 `runtime/` 加载；测试与复用既有 runtime 的宿主可直接注入。 */
  runtime?: WorldRuntime
}

export class WorldSession implements WorldSessionLike {
  /** 世界数据目录（已按覆盖变量与 `$DSH_HOME` 约定解析）。 */
  readonly dataDir: string
  private readonly context: Context
  private runtime: WorldRuntime | undefined
  private loading: Promise<void> | undefined
  private disposal: Promise<void> | undefined
  private disposed = false
  private legacy: WorldLegacyNotice | null = null

  constructor (context: Context, options: WorldSessionOptions = {}) {
    this.context = context
    this.dataDir = options.dataDir ?? worldDataDir()
    this.runtime = options.runtime
  }

  get available (): boolean {
    return !this.disposed
  }

  /** 首次初始化时给出的旧目录提示；没有旧目录或已迁移时为 null。 */
  get legacyNotice (): WorldLegacyNotice | null {
    return this.legacy
  }

  init (): Promise<void> {
    if (this.disposed) return Promise.reject(new WorldError('world.closing', '世界域正在关闭', 503))
    // 注入的 runtime 已经初始化过，不必再走一遍加载器。
    this.loading ??= this.runtime
      ? Promise.resolve()
      : this.load().catch((error: unknown) => {
        // 失败不缓存：下次请求可以重试，而不是永久 503。
        this.loading = undefined
        throw error instanceof WorldError
          ? error
          : new WorldError('world.init-failed', `世界运行时初始化失败：${messageOf(error)}`, 503)
      })
    return this.loading
  }

  status (): unknown {
    if (!this.runtime) return { ready: false, dataDir: this.dataDir, legacy: this.legacy }
    const report = this.runtime.status ? recordOf(this.runtime.status()) : { ready: true }
    return this.legacy ? { ...report, legacy: this.legacy } : report
  }

  async pair (code: string, name: string): Promise<unknown> {
    const runtime = await this.ready()
    return runtime.pair(code, name)
  }

  /**
   * 开放世界：调用上游 `open()`；早于该能力存在的 runtime 只返回当前状态。
   * 上游把 open 状态挂在实例上遮蔽原型方法，沿用旧桥的处理方式。
   */
  async open (): Promise<unknown> {
    const runtime = await this.ready()
    await diagnoseRuntimeAddress(runtime)
    const prototype = Object.getPrototypeOf(runtime) as { open?: (this: WorldRuntime) => Promise<unknown> } | null
    const open = prototype?.open
    if (typeof open === 'function') return await open.call(runtime)
    if (typeof runtime.open === 'function') return await runtime.open()
    return this.status()
  }

  /** 诊断：上游 `status()` 就是自检报告；没有该成员时给出未就绪。 */
  async diagnose (): Promise<unknown> {
    const runtime = await this.ready()
    return runtime.status ? runtime.status() : { ready: true }
  }

  async openWorld (): Promise<unknown> {
    return await this.open()
  }

  async close (): Promise<unknown> {
    const runtime = await this.ready()
    return runtime.close()
  }

  async setVisibility (value: string): Promise<unknown> {
    const runtime = await this.ready()
    return runtime.setVisibility(value)
  }

  async ipv6 (): Promise<unknown> {
    const runtime = await this.ready()
    return diagnoseRuntimeAddress(runtime)
  }

  async backup (destination: string, password: string): Promise<unknown> {
    const runtime = await this.ready()
    return runtime.backup(destination, password)
  }

  async restoreInspect (filename: string, password: string): Promise<unknown> {
    const runtime = await this.ready()
    return runtime.restoreInspect(filename, password)
  }

  async restore (filename: string, password: string, confirmation: string): Promise<unknown> {
    const runtime = await this.ready()
    return runtime.restore(filename, password, confirmation)
  }

  themes (): unknown {
    return this.runtime?.themes()
  }

  setTheme (id: string): unknown {
    return this.runtime?.setTheme(id)
  }

  importTheme (content: string): unknown {
    return this.runtime?.importTheme(content)
  }

  themeTemplate (): unknown {
    return this.runtime?.themeTemplate()
  }

  async sourceState (): Promise<unknown> {
    await this.ready()
    const { sourceState } = await import(pathToFileURL(path.join(runtimeRoot(), 'lib', 'source.js')).href) as {
      sourceState: (directory: string) => Promise<unknown>
    }
    return sourceState(runtimeRoot())
  }

  async exportSource (destination: string): Promise<unknown> {
    const runtime = await this.ready()
    return runtime.exportSource(destination)
  }

  whipState (): unknown {
    return this.runtime?.whipState()
  }

  whipStop (): unknown {
    return this.runtime?.whipStop()
  }

  async listPendingComments (): Promise<Array<{ id: string; content_id: string; created_at: number }>> {
    const runtime = await this.ready()
    const db = runtime.store?.db
    if (!db) return []
    return db.prepare("SELECT id,content_id,created_at FROM social_comments WHERE status='PENDING' ORDER BY created_at").all() as Array<{ id: string; content_id: string; created_at: number }>
  }

  async home (): Promise<WorldHome> {
    const runtime = await this.ready()
    const store = runtime.store
    if (!store) throw new WorldError('world.store-unavailable', '世界库尚未打开', 503)
    return {
      name: store.setting('name', '小世界') || '小世界',
      visibility: store.setting('visibility', 'PUBLIC') || 'PUBLIC',
      contents: [...store.list('blog'), ...store.list('page')],
      gallery: [...store.list('gallery'), ...store.list('video')],
      files: store.db.prepare('SELECT id,size,mime,created_at FROM files ORDER BY created_at DESC').all() as WorldFileRow[],
      channels: store.db.prepare('SELECT id,name,icon,custom FROM channels ORDER BY position').all() as WorldChannelRow[],
      chats: chatsOf(runtime.listChats({})),
      live: runtime.live?.status || runtime.room?.status || { active: false, supported: false },
    }
  }

  async social (action: string, input: Record<string, unknown> = {}): Promise<unknown> {
    const runtime = await this.ready()
    return await runtime.social(action, input)
  }

  async liveObs (input: { host?: string } = {}): Promise<unknown> {
    const runtime = await this.ready()
    const host = input.host?.trim()
    return runtime.obsSetup(host ? { host } : {})
  }

  shutdown (): Promise<void> {
    if (this.disposal) return this.disposal
    this.disposed = true
    this.disposal = (async () => {
      // 初始化仍在飞时等它落地，避免 runtime 在 init 中途被拆掉。
      await this.loading?.catch(() => undefined)
      const runtime = this.runtime
      this.runtime = undefined
      if (runtime) await runtime.shutdown().catch(() => undefined)
    })()
    return this.disposal
  }

  private async ready (): Promise<WorldRuntime> {
    await this.init()
    if (!this.runtime) throw new WorldError('world.runtime-unavailable', '世界运行时未就绪', 503)
    return this.runtime
  }

  private async load (): Promise<void> {
    const root = runtimeRoot()
    const moduleUrl = pathToFileURL(path.join(root, 'lib', 'runtime.js')).href
    const loaded = await import(moduleUrl) as { Runtime: new (options: Record<string, unknown>) => WorldRuntime }
    const runtime = new loaded.Runtime({
      ctx: this.context,
      adapter: runtimeCredentialAdapter(this.context),
      dataDir: this.dataDir,
      sourceDir: root,
      baseUrl: process.env.AIWORKIN_BASE_URL?.trim() || 'https://api.aiworkin.com',
      capabilities: {
        services: ['awbotdsh-intelligent-ecosystem'],
        panel: false,
        menu: false,
        camera: false,
        electron: !!process.versions.electron,
        mediaAdapter: false,
        structuredRepair: false,
      },
    })
    await runtime.init()
    this.runtime = runtime
    this.legacy = this.detectLegacy()
  }

  /** 新世界库还没建、旧目录却已有库时才提示；提示不读取也不写入旧目录。 */
  private detectLegacy (): WorldLegacyNotice | null {
    const legacy = legacyWorldDir()
    if (!legacy) return null
    if (path.resolve(legacy) === path.resolve(this.dataDir)) return null
    if (existsSync(path.join(this.dataDir, 'world.sqlite'))) return null
    if (!existsSync(path.join(legacy, 'world.sqlite'))) return null
    return {
      path: legacy,
      readOnly: true,
      message: `检测到旧小世界数据目录 ${legacy}：本会话只提示、不写入旧目录，搬运与回滚由生态迁移器负责。`,
    }
  }
}

/** 按宿主 Context 建一个世界域会话，接线方负责在 effect 拆除时 `shutdown()`。 */
export function createWorldSession (context: Context, options: WorldSessionOptions = {}): WorldSession {
  return new WorldSession(context, options)
}
