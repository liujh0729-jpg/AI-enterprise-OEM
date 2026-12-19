import { describe, expect, it } from 'vitest'
import {
  BrowserSettingsController, BrowserSettingsRequestError,
  type BrowserSettingsRequest, type BrowserState,
} from '../src/client/browser/settings-store.ts'

function state(): BrowserState {
  return {
    profiles: [], open: [], defaultProfileId: '', platform: 'win32', extensions: [],
    kernels: [], currentKernel: '', kernelRoot: '', kernelError: '', dataDir: '/tmp/browser',
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

describe('browser settings controller', () => {
  it('loads Host state into its observable snapshot', async () => {
    const controller = new BrowserSettingsController(async () => state())
    await controller.load()
    expect(controller.store.getSnapshot()).toMatchObject({ status: 'ready', data: state(), error: null })
  })

  it('keeps failed reads visible without inventing an empty Host state', async () => {
    const controller = new BrowserSettingsController(async () => { throw new Error('offline') })
    await controller.load()
    expect(controller.store.getSnapshot()).toMatchObject({ status: 'error', data: null, error: 'offline' })
  })

  it('preserves stable Host error codes for localization', async () => {
    const controller = new BrowserSettingsController(async () => {
      throw new BrowserSettingsRequestError('No browser profile exists.', 'BROWSER_PROFILE_MISSING')
    })
    await controller.load()
    expect(controller.store.getSnapshot()).toMatchObject({
      status: 'error', errorCode: 'BROWSER_PROFILE_MISSING', error: 'No browser profile exists.',
    })
  })

  it('normalizes malformed Host fields instead of trusting them', async () => {
    const controller = new BrowserSettingsController(async () => ({
      profiles: [{ id: 'p1', name: 'main' }], open: [], extensions: [], kernels: 'broken',
      currentKernel: 7, maxOpen: 'many', rpa: { tasks: 'none' },
    }))
    await controller.load()
    const snapshot = controller.store.getSnapshot()
    expect(snapshot.status).toBe('ready')
    expect(snapshot.data).toMatchObject({
      profiles: [{ id: 'p1', name: 'main', seed: 0, platform: '', canvasNoise: 'off', audioNoise: 'off' }],
      kernels: [], currentKernel: '7', kernelRoot: '', dataDir: '', rpa: { tasks: [] },
    })
    expect(snapshot.data?.maxOpen).toBeUndefined()
  })

  it('rejects a Host state that is not even shaped like one', async () => {
    const controller = new BrowserSettingsController(async () => ({ profiles: [] }))
    await controller.load()
    expect(controller.store.getSnapshot()).toMatchObject({ status: 'error', data: null })
  })

  it('serializes actions, reloads state, and reports localized success text', async () => {
    const calls: string[] = []
    const pending = deferred<{ ok: boolean }>()
    const request: BrowserSettingsRequest = async (action) => {
      calls.push(action)
      if (action === 'profiles') return pending.promise
      return action === 'state' ? state() : { ok: true }
    }
    const controller = new BrowserSettingsController(request)
    await controller.load()
    calls.length = 0
    const first = controller.execute('profiles', {}, '已保存')
    await expect(controller.execute('extensions/aipdd', { enabled: false }, '不应执行')).resolves.toBe(false)
    expect(calls).toEqual(['profiles'])
    pending.resolve({ ok: true })
    await expect(first).resolves.toBe(true)
    expect(calls).toEqual(['profiles', 'state'])
    expect(controller.store.getSnapshot()).toMatchObject({ busy: '', message: '已保存', error: null })
  })

  it('ignores a read that settles after disposal', async () => {
    const pending = deferred<BrowserState>()
    const controller = new BrowserSettingsController(() => pending.promise)
    const loading = controller.load()
    controller.dispose()
    pending.resolve(state())
    await loading
    expect(controller.store.getSnapshot()).toMatchObject({ status: 'loading', data: null, error: null })
  })
})
