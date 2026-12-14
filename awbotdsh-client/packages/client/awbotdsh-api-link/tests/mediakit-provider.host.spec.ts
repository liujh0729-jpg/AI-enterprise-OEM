/**
 * 火山引擎 AI MediaKit 作为「第三方模型提供商」的注册与凭据解析：
 * 目录条目可添加、档案引用优先于旧环境变量、缺凭据给可操作错误、
 * 旧 VOLCENGINE_API_KEY 仍然有效，以及媒体增强仍用解析到的凭据发请求。
 */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MEDIAKIT_API_KEY_REF,
  MEDIAKIT_DIRECTORY_ENTRY,
  MEDIAKIT_DISPLAY_NAME,
  MEDIAKIT_LEGACY_API_KEY_REF,
  MEDIAKIT_MISSING_MESSAGE,
  MEDIAKIT_PROVIDER_ID,
  mediaKitProviderRef,
  registerMediaKitProvider,
  resolveMediaKitKey,
} from '../src/models/mediakit.ts'
import { hasVolcKey, resolveVolcKey, volcJson } from '../src/multimodal/volc/engine.ts'

/** Host context: credentials map plus an optional settings descriptor. */
function harness(
  values: Record<string, string>,
  options: { settings?: boolean } = {},
): Context {
  const ctx = new Context()
  ctx.provide('credentials', {
    resolve: async (ref: string) => (values[ref] === undefined ? undefined : { value: values[ref], source: 'file' }),
  } as never)
  if (options.settings !== false) {
    ctx.provide('settings', {
      describe: () => [
        { ns: 'llm-pi-ai', value: { providers: {} } },
        values.__providerRef === undefined
          ? { ns: 'awbotdsh-api-link', value: { mediaProviders: {} } }
          : {
            ns: 'awbotdsh-api-link',
            value: { mediaProviders: { [MEDIAKIT_PROVIDER_ID]: { apiKeyEnv: values.__providerRef } } },
          },
      ],
    } as never)
  }
  return ctx
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('火山引擎 AI MediaKit 第三方提供商', () => {
  it('注册一条媒体提供商目录条目：可添加、持有凭据引用、没有聊天模型', () => {
    const register = vi.fn(() => () => undefined)
    const ctx = new Context()
    ctx.provide('llm', { registerConfigurableProviders: register } as never)
    registerMediaKitProvider(ctx)

    expect(register).toHaveBeenCalledOnce()
    const [entries] = register.mock.calls[0] as unknown as [Array<Record<string, unknown>>]
    expect(entries).toEqual([{
      provider: MEDIAKIT_PROVIDER_ID,
      displayName: MEDIAKIT_DISPLAY_NAME,
      settingsNs: 'awbotdsh-api-link',
      settingsPath: ['mediaProviders', MEDIAKIT_PROVIDER_ID],
    }])
    expect(MEDIAKIT_DIRECTORY_ENTRY).not.toHaveProperty('nativeAuth')
    expect(MEDIAKIT_DIRECTORY_ENTRY.provider).toBe('volcengine-mediakit')
  })

  it('同名路由已声明时只记警告，不阻断插件装配', () => {
    const ctx = new Context()
    ctx.provide('llm', {
      registerConfigurableProviders: () => { throw new Error('already declared') },
    } as never)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    expect(() => { registerMediaKitProvider(ctx) }).not.toThrow()
    expect(warn).toHaveBeenCalledOnce()
  })

  it('档案声明的引用优先，其次专用 Key，最后通用 VOLCENGINE_API_KEY', async () => {
    const named = await resolveMediaKitKey(harness({
      __providerRef: 'TEAM_MEDIA_KEY', TEAM_MEDIA_KEY: 'team-key', [MEDIAKIT_API_KEY_REF]: 'dedicated-key',
    }))
    expect(named).toEqual({ ref: 'TEAM_MEDIA_KEY', value: 'team-key', source: 'provider' })

    const dedicated = await resolveMediaKitKey(harness({ [MEDIAKIT_API_KEY_REF]: 'dedicated-key', [MEDIAKIT_LEGACY_API_KEY_REF]: 'legacy-key' }))
    expect(dedicated).toEqual({ ref: MEDIAKIT_API_KEY_REF, value: 'dedicated-key', source: 'credential' })

    const legacy = await resolveMediaKitKey(harness({ [MEDIAKIT_LEGACY_API_KEY_REF]: 'legacy-key' }))
    expect(legacy).toEqual({ ref: MEDIAKIT_LEGACY_API_KEY_REF, value: 'legacy-key', source: 'credential' })
  })

  it('档案引用没存值时继续回退，不会被空引用挡住', async () => {
    const resolved = await resolveMediaKitKey(harness({
      __providerRef: 'MISSING_MEDIA_KEY', [MEDIAKIT_LEGACY_API_KEY_REF]: 'legacy-key',
    }))
    expect(resolved.value).toBe('legacy-key')
  })

  it('三个来源都没有凭据时给出指向模型页的可操作错误', async () => {
    const error = await resolveMediaKitKey(harness({})).then(
      () => null,
      (reason: unknown) => reason instanceof Error ? reason : new Error(String(reason)),
    )
    expect(error).toBeInstanceOf(Error)
    expect(error!.message).toBe(MEDIAKIT_MISSING_MESSAGE)
    expect(error!.message).toContain('设置 → 模型 → 第三方模型提供商')
    expect(error!.message).toContain(`「${MEDIAKIT_DISPLAY_NAME}」`)
    expect(error!.message).toContain(MEDIAKIT_API_KEY_REF)
    expect(error!.message).toContain(MEDIAKIT_LEGACY_API_KEY_REF)
  })

  it('没有设置服务时按未添加处理，旧凭据仍可用', async () => {
    const ctx = harness({ [MEDIAKIT_LEGACY_API_KEY_REF]: 'legacy-key' }, { settings: false })
    expect(await mediaKitProviderRef(ctx)).toBeUndefined()
    expect(await resolveVolcKey(ctx)).toBe('legacy-key')
    expect(await hasVolcKey(ctx)).toBe(true)
  })

  it('媒体增强用提供商档案的凭据发请求（mock 网络）', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true, result: { id: 'task-1' } }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = harness({ __providerRef: 'TEAM_MEDIA_KEY', TEAM_MEDIA_KEY: 'team-key' })

    const body = await volcJson(ctx, '/tools/enhance-video', {
      json: { video_url: 'https://media.example/a.mp4' },
      signal: new AbortController().signal,
    })

    expect(body).toEqual({ success: true, result: { id: 'task-1' } })
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain('/tools/enhance-video')
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer team-key')
  })
})
