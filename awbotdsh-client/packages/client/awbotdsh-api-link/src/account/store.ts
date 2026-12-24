/**
 * Platform account and device binding: the one writer of `link.json`.
 *
 * This store owns the session, the server profiles, the platform HTTP client
 * and profile refresh. Product behavior above it (model channels, assets,
 * phone ledgers, command execution) consumes `session()` / `call()` and is
 * composed by the plugin entry, so account state has exactly one owner.
 */
import type { RemoteControl } from '../integrations/remote-control.ts'
import { readJsonFile, statePath, writeJson0600 } from '../core/fs.ts'
import { isRecord, recordOf, stringOf } from '../core/json.ts'
import { apiRoot, cleanBase } from '../core/platform-url.ts'
import type { AWBotDSHLinkBinding } from './link-service.ts'
import { EMPTY, emptyState, stateOf, type ServerProfile, type State } from './state.ts'

export type PlatformJson = Record<string, unknown>

/** Read-only session projection used by the other platform-domain clients. */
export interface PlatformSession {
  baseUrl: string
  username: string
  userToken: string
  hostToken: string
  hostId: number
  hostName: string
  siteName: string
}

export interface AccountStoreOptions {
  /** Current Remote control surface; undefined before the Remote plugin is ready. */
  remote: () => RemoteControl | undefined
  /** Called after a 401 invalidates the local profile. */
  onInvalidated?: () => void
}

export class AccountStore {
  private state: State = { ...EMPTY }
  /** Bumped whenever an operation replaces the identity; stale refreshes must not persist. */
  private stateEpoch = 0
  /** Serialize profile writes so an earlier refresh cannot rename over a later logout. */
  private persistChain: Promise<void> = Promise.resolve()

  constructor(private readonly options: AccountStoreOptions) {}

  private get file(): string {
    return statePath('awbotdsh-link', 'link.json')
  }

  async init(): Promise<void> {
    const raw = await readJsonFile(this.file)
    this.state = raw === null ? emptyState() : stateOf(raw)
    this.state.hostId = this.state.hostId || 0
    this.state.avatar = stringOf(this.state.avatar)
    if (!Object.keys(this.state.servers).length && this.state.baseUrl) this.persistProfile()
    if (!this.state.active) this.state.active = this.state.baseUrl || ''
    if (this.state.userToken) void this.refreshProfile()
  }

  /**
   * Re-read `link.json` so the in-memory profile follows an external write.
   * Timers and in-flight commands stay with this instance.
   */
  async reload(): Promise<void> {
    const raw = await readJsonFile(this.file)
    if (raw === null || !isRecord(raw)) return
    this.stateEpoch += 1
    this.state = stateOf(raw)
    this.state.active = stringOf(raw.active) || stringOf(raw.baseUrl)
  }

  private persistProfile(): void {
    if (!this.state.baseUrl) return
    const profile: ServerProfile = {
      baseUrl: this.state.baseUrl,
      username: this.state.username,
      avatar: this.state.avatar,
      userToken: this.state.userToken,
      token: this.state.token,
      hostId: this.state.hostId,
      hostName: this.state.hostName,
      siteName: this.state.siteName,
      pairedAt: this.state.pairedAt,
    }
    // One device binds one platform: a new profile replaces every previous profile.
    this.state.servers = { [profile.baseUrl]: profile }
    this.state.active = profile.baseUrl
  }

  private activateProfile(baseUrl: string): void {
    const profile = this.state.servers[baseUrl]
    if (!profile) throw new Error('服务器档案不存在')
    this.stateEpoch += 1
    this.state.baseUrl = profile.baseUrl
    this.state.username = profile.username
    this.state.avatar = profile.avatar || ''
    this.state.userToken = profile.userToken
    this.state.token = profile.token
    this.state.hostId = profile.hostId
    this.state.hostName = profile.hostName
    this.state.siteName = profile.siteName
    this.state.pairedAt = profile.pairedAt
    this.state.active = profile.baseUrl
  }

  private persist(): Promise<void> {
    const snapshot = structuredClone(this.state)
    const write = this.persistChain.then(() => writeJson0600(this.file, snapshot))
    // The chain must survive a failed write, but the failure is not swallowed: the caller gets
    // the rejecting promise, and one log line (no token, no path) records that it happened.
    this.persistChain = write.catch((error: unknown) => {
      const code = typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : ''
      console.warn(`账号档案写入失败${code ? `（${code}）` : ''}：本次绑定可能未保存到本地`)
    })
    return write
  }

  status(): Record<string, unknown> {
    return {
      baseUrl: this.state.baseUrl,
      username: this.state.username,
      avatar: this.state.avatar,
      loggedIn: Boolean(this.state.userToken),
      paired: Boolean(this.state.token),
      hostId: this.state.hostId,
      hostName: this.state.hostName,
      siteName: this.state.siteName,
      pairedAt: this.state.pairedAt,
      active: this.state.active,
      servers: Object.values(this.state.servers).map(profile => ({
        baseUrl: profile.baseUrl,
        username: profile.username,
        siteName: profile.siteName,
        paired: Boolean(profile.token),
        active: profile.baseUrl === this.state.active,
      })),
    }
  }

  /** Read-only binding view for other plugins through `awbotdshLink`. */
  currentBinding(): AWBotDSHLinkBinding | null {
    if (!this.state.baseUrl) return null
    return {
      baseUrl: this.state.baseUrl,
      username: this.state.username,
      userToken: this.state.userToken,
      hostToken: this.state.token,
      hostId: this.state.hostId,
      hostName: this.state.hostName,
      siteName: this.state.siteName,
    }
  }

  /** Session fields consumed by model, asset, phone, feedback and command clients. */
  session(): PlatformSession {
    return {
      baseUrl: this.state.baseUrl,
      username: this.state.username,
      userToken: this.state.userToken,
      hostToken: this.state.token,
      hostId: this.state.hostId,
      hostName: this.state.hostName,
      siteName: this.state.siteName,
    }
  }

  /** Authenticated JSON call with the platform's two response envelopes. */
  async call(pathname: string, init: RequestInit = {}, bearer: boolean = true): Promise<PlatformJson> {
    if (!this.state.baseUrl) throw new Error('还没有填写平台地址')
    const base = pathname.startsWith('/enterprise/') ? apiRoot(this.state.baseUrl) : this.state.baseUrl.replace(/\/+$/, '')
    const headers = new Headers()
    headers.set('accept', 'application/json')
    if (init.body) headers.set('content-type', 'application/json')
    if (bearer && this.state.userToken) headers.set('authorization', `Bearer ${this.state.userToken}`)
    for (const [key, value] of new Headers(init.headers)) headers.set(key, value)
    const res = await fetch(`${base}${pathname}`, {
      ...init,
      headers,
      signal: AbortSignal.timeout(20000),
    })
    const data: unknown = await res.json().catch((): null => null)
    if (res.status === 401) {
      await this.invalidateProfile()
      throw new Error('平台配对已失效，身份已清除：请到「设置 → 账号与余额」重新完成设备绑定')
    }
    const payload = recordOf(data)
    if (!res.ok || !(payload.ok === true || payload.code === 0)) {
      throw new Error(stringOf(payload.message) || `平台返回 HTTP ${res.status}`)
    }
    return payload
  }

  /** Host-token call: the bot channel never touches the user session. */
  async botCall(pathname: string): Promise<PlatformJson> {
    const base = this.state.baseUrl
    if (!base) throw new Error('还没有填写平台地址')
    const res = await fetch(`${base}${pathname}`, {
      headers: { accept: 'application/json', 'x-bot-token': this.state.token },
      redirect: 'manual',
      signal: AbortSignal.timeout(45_000),
    })
    const data = recordOf(await res.json().catch((): null => null))
    if (res.status === 401) throw new Error('主机令牌已失效，请重新配对')
    if (!res.ok || data.ok !== true) throw new Error(stringOf(data.message) || `平台返回 HTTP ${res.status}`)
    return data
  }

  /** Claim a platform pairing code. Model channels and heartbeat start in the facade. */
  async claim(baseUrl: unknown, code: unknown) {
    const url = cleanBase(baseUrl)
    const value = stringOf(code).trim().toUpperCase()
    if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(value)) throw new Error('请输入 XXXX-XXXX 格式的绑定码')
    const control = this.options.remote()
    const claimBinding = control?.claimBinding
    if (control === undefined || typeof claimBinding !== 'function') throw new Error('Remote 插件未就绪，请重启客户端后重试')
    const previous = {
      baseUrl: this.state.baseUrl,
      username: this.state.username,
      token: this.state.token,
    }
    // 必须保留 control 作为 this 调用：PluginControlRuntime.claimBinding 是原型方法，
    // 取出函数后裸调用会让 this 变成 undefined，读到 this.storageAvailable 时直接崩溃。
    const claimOnce = () => claimBinding.call(control, { serverUrl: url, code: value })
    let result: Record<string, unknown>
    try {
      result = await claimOnce()
    } catch (reason) {
      // A binding code is single-use: the platform consumes it before the remote registers the
      // device, so retrying the same code after a rejection can only return BIND_CODE_USED.
      if (String(reason).includes('PAIRING_ACCOUNT_CONFLICT')) {
        await this.retireRemoteBinding()
        throw new Error('已解除本机旧绑定；当前服务器拒绝直接更换账号，请重新生成配对码后再绑定')
      }
      throw this.claimError(reason)
    }
    const bot = recordOf(result.bot)
    this.stateEpoch += 1
    const nextName = stringOf(result.displayName) || stringOf(result.account)
    if (previous.baseUrl && (previous.baseUrl !== url || previous.username !== nextName)) {
      await this.goPlatformOffline(previous.baseUrl, previous.token)
      if (previous.baseUrl !== url) {
        const servers = { ...this.state.servers }
        // oxlint-disable-next-line typescript/no-dynamic-delete -- keys are user-entered server URLs.
        delete servers[previous.baseUrl]
        this.state.servers = servers
      }
    }
    this.state.baseUrl = url
    this.state.username = nextName
    this.state.avatar = ''
    this.state.siteName = stringOf(result.siteName)
    this.state.userToken = stringOf(result.platformToken)
    this.state.token = stringOf(bot.token)
    this.state.hostId = Number(bot.hostId) || 0
    this.state.hostName = stringOf(bot.hostName)
    this.state.pairedAt = new Date().toISOString()
    this.persistProfile()
    await this.persist()
    void this.refreshProfile()
    return this.status()
  }

  /** Drop local Remote credentials so a re-submitted binding can replace the previous account. */
  private async retireRemoteBinding(): Promise<void> {
    const control = this.options.remote()
    if (typeof control?.logout === 'function') await control.logout().catch(() => undefined)
    this.state = emptyState()
    await this.persist().catch(() => undefined)
  }

  /** Turn a binding claim rejection into an actionable message instead of a raw server code. */
  private claimError(reason: unknown): Error {
    const code = typeof reason === 'object' && reason !== null
      ? stringOf((reason as { code?: unknown }).code)
      : ''
    const text = `${code} ${reason instanceof Error ? reason.message : String(reason)}`
    if (text.includes('BIND_CODE_USED')) return new Error('绑定码已被使用，请在平台重新生成配对码后再绑定')
    if (text.includes('BIND_CODE_INVALID')) return new Error('绑定码无效或已过期，请在平台重新生成配对码后再绑定')
    if (text.includes('BINDING_DENIED')) return new Error('平台拒绝了本次绑定，请确认平台地址与绑定码匹配后重试')
    if (text.includes('DEVICE_SCOPE_REQUIRED')) return new Error('该绑定码不支持桌面端绑定，请在平台重新生成桌面端配对码')
    if (text.includes('BIND_DEVICE_CONFLICT')) return new Error('本机设备身份与平台登记冲突，请在平台重新生成配对码后再试')
    return reason instanceof Error ? reason : new Error(String(reason))
  }

  /** Read the nickname, avatar and site name with the platform session. */
  async refreshProfile(): Promise<void> {
    if (!this.state.baseUrl || !this.state.userToken) return
    const token = this.state.userToken
    const epoch = this.stateEpoch
    try {
      const response = await fetch(`${this.state.baseUrl}/api/public/awbotdsh/session`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.state.userToken}`, accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      })
      const payload = recordOf(await response.json().catch((): null => null))
      if (!response.ok || payload.ok !== true) return
      // A late response must not revive a logged-out or rebound identity.
      if (this.state.userToken !== token || this.stateEpoch !== epoch) return
      const username = stringOf(recordOf(payload.user).username)
      const avatar = stringOf(recordOf(payload.user).avatar)
      const siteName = stringOf(recordOf(payload.site).name)
      if (username === this.state.username && avatar === this.state.avatar && siteName === this.state.siteName) return
      if (username) this.state.username = username
      this.state.avatar = avatar
      if (siteName) this.state.siteName = siteName
      this.persistProfile()
      // The logout may have cleared the profile while the response was in flight.
      if (this.stateEpoch !== epoch) return
      await this.persist()
    } catch {
      /* Platform offline: keep the old profile. */
    }
  }

  /** Switch to an archived server profile. */
  async switchServer(baseUrl: unknown) {
    const base = cleanBase(baseUrl)
    this.activateProfile(base)
    await this.persist()
    const control = this.options.remote()
    if (typeof control?.activateServer === 'function') await control.activateServer(base)
    return this.status()
  }

  /** Unbind this device: tell the platform the host is offline and clear the whole binding. */
  async unbind() {
    await this.goPlatformOffline()
    const control = this.options.remote()
    if (typeof control?.logout === 'function') await control.logout().catch(() => undefined)
    this.stateEpoch += 1
    this.state = emptyState()
    await this.persist()
    return this.status()
  }

  /** Clear the local identity and ask the platform to mark this host offline. */
  async logout() {
    await this.goPlatformOffline()
    const control = this.options.remote()
    const logout = control?.logout
    if (typeof logout === 'function') await logout.call(control).catch(() => undefined)
    this.stateEpoch += 1
    this.state = emptyState()
    await this.persist()
    return this.status()
  }

  private async goPlatformOffline(baseUrl: string = this.state.baseUrl, token: string = this.state.token): Promise<void> {
    if (!baseUrl || !token) return
    await fetch(`${baseUrl.replace(/\/+$/, '')}/api/public/awbotdsh/logout`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json', 'x-bot-token': token },
      body: '{}',
      signal: AbortSignal.timeout(10000),
    }).catch(() => undefined)
  }

  /** Platform said the session is gone: clear the whole profile, not just the token. */
  async invalidateProfile(): Promise<void> {
    this.stateEpoch += 1
    this.state = emptyState()
    await this.persist().catch(() => undefined)
    this.options.onInvalidated?.()
  }

  /** Read-only token presence for callers that only need a boolean. */
  get paired(): boolean {
    return Boolean(this.state.token)
  }
}
