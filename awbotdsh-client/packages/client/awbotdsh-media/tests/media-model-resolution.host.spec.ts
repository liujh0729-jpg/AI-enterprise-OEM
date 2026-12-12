/**
 * Media stages resolve their default model only from Settings → Models:
 * an explicit choice wins, otherwise the host directory decides, and an
 * empty directory fails with guidance instead of reaching any remote host.
 */
import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { resolveMediaModel } from '../src/media/aipdd.js'
import { pickHostModel } from '../src/toolbox/models.js'

interface HostOptions {
  readonly models?: Readonly<Record<string, readonly { readonly id: string }[]>>
  readonly platformDefaults?: Record<string, string>
}

/** Host context stub exposing only the model directory and platform defaults. */
function fakeContext(options: HostOptions = {}): Context {
  const models = options.models ?? {}
  const ctx = {
    llm: {
      listProviders: () => Object.keys(models).map(id => ({ id, name: id })),
      listModels: async (provider: string) => models[provider] ?? [],
    },
    get: (name: string) => (name === 'awbotdshPlatformModel' ? { defaults: () => options.platformDefaults ?? {} } : undefined),
  }
  return ctx as never
}

describe('media model resolution from Settings → Models', () => {
  it('prefers the platform default, then the first model of the capability', async () => {
    const ctx = fakeContext({
      models: { host: [{ id: 'seedream-4.0' }, { id: 'flux-pro' }] },
      platformDefaults: { image: 'flux-pro' },
    })
    expect(await pickHostModel(ctx, 'image')).toBe('flux-pro')

    const withoutDefault = fakeContext({ models: { host: [{ id: 'seedream-4.0' }] } })
    expect(await pickHostModel(withoutDefault, 'image')).toBe('seedream-4.0')
  })

  it('reports no model when the directory has nothing for the capability', async () => {
    const ctx = fakeContext({ models: { host: [{ id: 'deepseek-v4' }] } })
    expect(await pickHostModel(ctx, 'video')).toBeUndefined()
  })

  it('keeps an explicit project model ahead of the directory', async () => {
    const ctx = fakeContext({ models: { host: [{ id: 'seedream-4.0' }] } })
    expect(await resolveMediaModel(ctx, 'image', 'pinned-model', new AbortController().signal)).toBe('pinned-model')
  })

  it('guides the user to configure a model instead of calling a remote host', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const ctx = fakeContext({ models: { host: [{ id: 'deepseek-v4' }] } })

    await expect(
      resolveMediaModel(ctx, 'video', '', new AbortController().signal),
    ).rejects.toThrow(/设置 → 模型/u)
    expect(fetchSpy).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
