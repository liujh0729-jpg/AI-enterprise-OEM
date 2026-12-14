/**
 * Media stages resolve their default model only from Settings → Models:
 * an explicit choice wins, otherwise the host directory decides, and an
 * empty directory fails with guidance instead of reaching any remote host.
 */
import type { Context } from '@deepseek-ai/cordis'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { resolveMediaModel } from '../src/media/aipdd.js'
import { defaultSettings } from '../src/settings.js'
import { createToolRun } from '../src/toolbox/run.js'
import { missingModelError, pickHostModel } from '../src/toolbox/models.js'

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
  it('uses the platform default, and nothing when the user has none', async () => {
    const ctx = fakeContext({
      models: { host: [{ id: 'seedream-4.0' }, { id: 'flux-pro' }] },
      platformDefaults: { image: 'flux-pro' },
    })
    expect(pickHostModel(ctx, 'image')).toBe('flux-pro')

    const withoutDefault = fakeContext({ models: { host: [{ id: 'seedream-4.0' }] } })
    expect(pickHostModel(withoutDefault, 'image')).toBeUndefined()
  })

  it('reports no model when the directory has nothing for the capability', async () => {
    const ctx = fakeContext({ models: { host: [{ id: 'deepseek-v4' }] } })
    expect(pickHostModel(ctx, 'video')).toBeUndefined()
  })

  it('keeps an explicit project model ahead of the directory', async () => {
    const ctx = fakeContext({ models: { host: [{ id: 'seedream-4.0' }] } })
    expect(resolveMediaModel(ctx, 'image', 'pinned-model', new AbortController().signal)).toBe('pinned-model')
  })

  it('ranks the explicit creation default above the global default', async () => {
    // 节点/参数或创作设置里的值都作为显式值传入，优先于全局（平台）默认。
    const ctx = fakeContext({
      models: { host: [{ id: 'seedream-4.0' }] },
      platformDefaults: { image: 'platform-pick' },
    })
    expect(resolveMediaModel(ctx, 'image', 'creation-default', new AbortController().signal)).toBe('creation-default')
    // 创作设置为空时回退全局默认；全局也没有时拒绝生成并提示配置。
    expect(resolveMediaModel(ctx, 'image', '', new AbortController().signal)).toBe('platform-pick')
  })

  it('guides the user to configure a model instead of calling a remote host', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const ctx = fakeContext({ models: { host: [{ id: 'deepseek-v4' }] } })

    expect(() => resolveMediaModel(ctx, 'video', '', new AbortController().signal)).toThrow(/设置 → 模型/u)
    expect(fetchSpy).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('reports the same missing-model text from media stages and the toolbox', () => {
    // 文案只有一处来源：阶段解析与工具选择器必须给出完全一致的提示。
    const ctx = fakeContext({ models: { host: [{ id: 'deepseek-v4' }] } })
    const expected = missingModelError('video')
    const stage = (() => {
      try {
        resolveMediaModel(ctx, 'video', '', new AbortController().signal)
        return ''
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    })()
    expect(stage).toBe(expected)
    const run = createToolRun({
      ctx,
      workspaceDir: join(tmpdir(), 'drama-model-error'),
      projectId: 'project',
      settings: { ...defaultSettings(), videoModel: '' },
      llm: {} as never,
      signal: new AbortController().signal,
      progress() {},
      log() {},
    })
    expect(() => run.pickModel('video')).toThrow(expected)
  })
})
