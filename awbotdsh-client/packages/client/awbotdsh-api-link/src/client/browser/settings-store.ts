import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { isAborted } from '../../browser/narrow.ts'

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
      const data = record(value)
      if (!Array.isArray(data.profiles) || !Array.isArray(data.open) || !Array.isArray(data.extensions)) {
        throw new Error('The browser settings response is invalid.')
      }
      this.set({ status: 'ready', data: value as BrowserState })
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
