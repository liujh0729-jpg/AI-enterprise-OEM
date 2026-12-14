/**
 * 工具运行时选模型的优先级：显式选择 → 创作设置分类默认 → 全局默认（平台
 * 「模型设置」）；目录里列出的模型本身不构成默认，无默认时给出统一提示。
 */
import type { Context } from '@deepseek-ai/cordis'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { createToolRun } from '../src/toolbox/run.js'
import { defaultSettings } from '../src/settings.js'
import type { DramaSettings } from '../src/types.js'

interface HostOptions {
  readonly models?: Readonly<Record<string, readonly { readonly id: string }[]>>
  readonly platformDefaults?: Record<string, string>
}

/** Host context stub: model directory plus platform category defaults. */
function fakeContext(options: HostOptions = {}): Context {
  const models = options.models ?? {}
  const ctx = {
    llm: {
      listProviders: () => Object.keys(models).map(id => ({ id, name: id })),
      listModels: async (provider: string) => models[provider] ?? [],
    },
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'host', model: 'deepseek-v4' }),
    },
    get: (name: string) => (name === 'awbotdshPlatformModel' ? { defaults: () => options.platformDefaults ?? {} } : undefined),
  }
  return ctx as never
}

function settingsWith(patch: Partial<DramaSettings>): DramaSettings {
  return { ...defaultSettings(), ...patch }
}

function runWith(ctx: Context, settings: DramaSettings = settingsWith({})) {
  return createToolRun({
    ctx,
    workspaceDir: join(tmpdir(), 'drama-tool-model-pick'),
    projectId: 'project',
    settings,
    llm: {} as never,
    signal: new AbortController().signal,
    progress() {},
    log() {},
  })
}

/** Directory covering vision, music and asr ids the capability rules recognise. */
const CATALOG = { host: [{ id: 'deepseek-v4' }, { id: 'gpt-4o' }, { id: 'suno-v3' }, { id: 'whisper-large-v3' }] }

describe('toolbox pickModel priority for vision, music and asr', () => {
  it('lets the explicit choice win for every capability', () => {
    const run = runWith(fakeContext({ models: CATALOG, platformDefaults: { vision: 'platform-vl' } }))
    expect(run.pickModel('vision', 'pinned-vl')).toBe('pinned-vl')
    expect(run.pickModel('music', 'pinned-music')).toBe('pinned-music')
    expect(run.pickModel('asr', 'pinned-asr')).toBe('pinned-asr')
  })

  it('uses the creation default before the platform default', () => {
    const run = runWith(
      fakeContext({
        models: { host: [{ id: 'gpt-4o' }, { id: 'suno-v3' }, { id: 'whisper-large-v3' }] },
        platformDefaults: { vision: 'platform-vl', asr: 'platform-asr' },
      }),
      settingsWith({
        visionSelection: { provider: 'host', model: 'own-vl' },
        musicModel: 'own-music',
        ttsModel: 'own-tts',
      }),
    )
    expect(run.pickModel('vision')).toBe('own-vl')
    expect(run.pickModel('music')).toBe('own-music')
    // 字幕识别没有创作默认，只有平台默认可用。
    expect(run.pickModel('asr')).toBe('platform-asr')
  })

  it('does not invent a default from the directory alone', () => {
    const withPlatform = runWith(
      fakeContext({ models: { host: [{ id: 'gpt-4o' }, { id: 'suno-v3' }] }, platformDefaults: { vision: 'platform-vl' } }),
    )
    expect(withPlatform.pickModel('vision')).toBe('platform-vl')

    const directoryOnly = runWith(fakeContext({ models: { host: [{ id: 'gpt-4o' }, { id: 'suno-v3' }] } }))
    expect(() => directoryOnly.pickModel('vision')).toThrow(/设置 → 模型/u)
    expect(() => directoryOnly.pickModel('music')).toThrow(/设置 → 模型/u)
  })

  it('reports the shared missing-model guidance for music when nothing is configured', () => {
    const run = runWith(fakeContext({ models: { host: [{ id: 'deepseek-v4' }] } }))
    expect(() => run.pickModel('music')).toThrow(/音乐模型/u)
    expect(() => run.pickModel('music')).toThrow(/设置 → 模型/u)
  })
})
