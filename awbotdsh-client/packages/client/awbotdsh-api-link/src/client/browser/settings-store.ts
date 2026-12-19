import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { flag, isAborted, num, records, text } from '../../browser/narrow.ts'

export interface BrowserProfile {
  id: string
  name: string
  seed: number
  platform: string
  proxyEnabled?: boolean
  proxy?: { host?: string; port?: number; username?: string }
  canvasNoise?: 'off' | 'light' | 'strict'
  audioNoise?: 'off' | 'light' | 'strict'
}

export interface BrowserState {
  profiles: BrowserProfile[]
  open: Array<{ profileId: string; name?: string; pid?: number; openedAt?: string; cdpPort?: number }>
  /** Maximum windows the Host keeps open at once; absent when the Host does not report it. */
  maxOpen?: number
  defaultProfileId: string
  platform: string
  extensions: Array<{ id: string; name: string; version: string; builtin?: boolean; disabled?: boolean }>
  kernels: Array<{ id: string; name: string; path: string }>
  currentKernel: string
  kernelRoot: string
  kernelError: string
  dataDir: string
  rpa?: {
    auto?: boolean
    last?: { status?: string; message?: string }
    tasks?: Array<{ id?: string; title?: string; done?: boolean; running?: boolean }>
    channels?: {
      managed?: { ready?: boolean; profiles?: number }
      desktop?: {
        provider?: string
        installed?: boolean
        enabled?: boolean
        providerReady?: boolean
        permissionReady?: boolean
        error?: string
      }
    }
  }
}

export interface BrowserSettingsSnapshot {
  status: 'idle' | 'loading' | 'ready' | 'error'
  data: BrowserState | null
  error: string | null
  errorCode: string | null
  busy: string
  message: string
}

export type BrowserSettingsRequest = (
  action: string,
  payload?: Record<string, unknown>,
  method?: 'GET' | 'POST',
  signal?: AbortSignal,
) => Promise<unknown>

const INITIAL: BrowserSettingsSnapshot = {
  status: 'idle', data: null, error: null, errorCode: null, busy: '', message: '',
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

/** 保留有限数字，其余（含字符串数字与缺失）得到 undefined。 */
function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function noise(value: unknown): BrowserProfile['canvasNoise'] {
  return value === 'off' || value === 'light' || value === 'strict' ? value : undefined
}

function profile(value: Record<string, unknown>): BrowserProfile {
  const proxy = record(value.proxy)
  return {
    id: text(value.id),
    name: text(value.name),
    seed: num(value.seed),
    platform: text(value.platform),
    proxyEnabled: flag(value.proxyEnabled),
    proxy: { host: text(proxy.host), port: num(proxy.port), username: text(proxy.username) },
    canvasNoise: noise(value.canvasNoise) ?? 'off',
    audioNoise: noise(value.audioNoise) ?? 'off',
  }
}

function openWindow(value: Record<string, unknown>): BrowserState['open'][number] {
  return {
    profileId: text(value.profileId),
    name: text(value.name),
    pid: num(value.pid),
    openedAt: text(value.openedAt),
    cdpPort: num(value.cdpPort),
  }
}

function extension(value: Record<string, unknown>): BrowserState['extensions'][number] {
  return {
    id: text(value.id),
    name: text(value.name),
    version: text(value.version),
    builtin: flag(value.builtin),
    disabled: flag(value.disabled),
  }
}

function kernel(value: Record<string, unknown>): BrowserState['kernels'][number] {
  return { id: text(value.id), name: text(value.name), path: text(value.path) }
}

function rpaState(value: unknown): NonNullable<BrowserState['rpa']> {
  const source = record(value)
  const last = record(source.last)
  const channels = record(source.channels)
  const managed = record(channels.managed)
  const desktop = record(channels.desktop)
  return {
    auto: flag(source.auto),
    last: { status: text(last.status), message: text(last.message) },
    tasks: records(source.tasks).map(task => ({
      id: text(task.id),
      title: text(task.title),
      done: flag(task.done),
      running: flag(task.running),
    })),
    channels: {
      managed: { ready: flag(managed.ready), profiles: num(managed.profiles) },
      desktop: {
        provider: text(desktop.provider),
        installed: flag(desktop.installed),
        enabled: flag(desktop.enabled),
        providerReady: flag(desktop.providerReady),
        permissionReady: flag(desktop.permissionReady),
        error: text(desktop.error),
      },
    },
  }
}

/**
 * 把 Host 回报的 JSON 归一化成面板可安全渲染的状态。
 * @param value - 原始回报。
 * @returns 归一化状态；缺少 profiles/open/extensions 数组时说明这不是一份状态回报，返回 null。
 */
function browserState(value: unknown): BrowserState | null {
  const source = record(value)
  if (!Array.isArray(source.profiles) || !Array.isArray(source.open) || !Array.isArray(source.extensions)) {
    return null
  }
  const maxOpen = finite(source.maxOpen)
  return {
    profiles: records(source.profiles).map(profile),
    open: records(source.open).map(openWindow),
    ...(maxOpen !== undefined ? { maxOpen } : {}),
    defaultProfileId: text(source.defaultProfileId),
    platform: text(source.platform),
    extensions: records(source.extensions).map(extension),
    kernels: records(source.kernels).map(kernel),
    currentKernel: text(source.currentKernel),
    kernelRoot: text(source.kernelRoot),
    kernelError: text(source.kernelError),
    dataDir: text(source.dataDir),
    rpa: rpaState(source.rpa),
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class BrowserSettingsRequestError extends Error {
  constructor(message: string, readonly code: string) {
    super(message)
    this.name = 'BrowserSettingsRequestError'
  }
}

function errorCode(error: unknown): string | null {
  return error instanceof BrowserSettingsRequestError ? error.code : null
}

export function browserSettingsRequest(
  action: string,
  payload?: Record<string, unknown>,
  method: 'GET' | 'POST' = 'POST',
  signal?: AbortSignal,
): Promise<unknown> {
  const hasBody = payload !== undefined || method === 'POST'
  return fetch('/api/awbotdsh-browser/' + action, {
    method,
    ...(hasBody ? { headers: { 'content-type': 'application/json' } } : {}),
    ...(hasBody ? { body: JSON.stringify(payload || {}) } : {}),
    ...(signal ? { signal } : {}),
  }).then(async (response) => {
    const data: unknown = await response.json().catch(() => ({}))
    if (!response.ok) {
      const body = record(data)
      const errorText = typeof body.error === 'string' && body.error ? body.error : `HTTP ${response.status}`
      const code = typeof body.code === 'string' ? body.code : ''
      throw new BrowserSettingsRequestError(errorText, code)
    }
    return data
  })
}

export class BrowserSettingsController {
  readonly store: SnapshotStore<BrowserSettingsSnapshot> = createSnapshotStore(INITIAL)
  private readonly lifecycle = new AbortController()
  private loading: Promise<void> | undefined
  private operation = 0

  constructor(private readonly request: BrowserSettingsRequest) {}

  private set(patch: Partial<BrowserSettingsSnapshot>): void {
    if (this.lifecycle.signal.aborted) return
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }

  load(): Promise<void> {
    if (this.lifecycle.signal.aborted) return Promise.resolve()
    return this.loading ??= this.read().finally(() => { this.loading = undefined })
  }

  private async read(): Promise<void> {
    this.set({ status: 'loading', error: null, errorCode: null })
    try {
      const value: unknown = await this.request('state', undefined, 'GET', this.lifecycle.signal)
      const data = browserState(value)
      if (!data) throw new Error('The browser settings response is invalid.')
      this.set({ status: 'ready', data })
    } catch (error) {
      if (!this.lifecycle.signal.aborted) this.set({ status: 'error', error: message(error), errorCode: errorCode(error) })
    }
  }

  async execute(action: string, payload: Record<string, unknown> | undefined, success: string): Promise<boolean> {
    if (this.lifecycle.signal.aborted || this.store.getSnapshot().busy) return false
    const operation = ++this.operation
    this.set({ busy: action, error: null, errorCode: null, message: '' })
    try {
      const result = record(await this.request(action, payload, 'POST', this.lifecycle.signal))
      if (result.ok === false) throw new Error('The browser action was rejected.')
      await this.load()
      if (operation === this.operation && !isAborted(this.lifecycle.signal)) this.set({ message: success })
      return true
    } catch (error) {
      if (operation === this.operation && !isAborted(this.lifecycle.signal)) {
        this.set({ error: message(error), errorCode: errorCode(error) })
      }
      return false
    } finally {
      if (operation === this.operation) this.set({ busy: '' })
    }
  }

  notify(value: string): void {
    this.set({ message: value, error: null, errorCode: null })
  }

  dispose(): void {
    this.lifecycle.abort()
    this.loading = undefined
  }
}
