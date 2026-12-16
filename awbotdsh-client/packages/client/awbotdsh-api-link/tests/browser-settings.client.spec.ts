import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { describe, expect, it } from 'vitest'
import { apply, inject } from '../src/client/browser/index.ts'
import { en, NS, zh } from '../src/client/browser/locales.ts'

const SLOT_ID = 'awbotdsh-browser-settings'

interface CapturedEntry {
  options: {
    name: string
    id?: string
    label?: string | (() => string)
    locale?: string
    inject?: () => unknown
  }
  component: unknown
}

function bench(): { ctx: Context; entries: CapturedEntry[] } {
  const ctx = new Context()
  const entries: CapturedEntry[] = []
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.provide('slots', {
    inject(_name: string, setup: () => unknown) {
      setup()
      return () => {}
    },
    register(options: CapturedEntry['options'], component: unknown, inject?: () => unknown) {
      entries.push({ options: inject === undefined ? options : { ...options, inject }, component })
      return () => {}
    },
  } as never)
  return { ctx, entries }
}

describe('browser settings browser half', () => {
  it('declares only the locale and slots services', () => {
    expect(inject).toEqual(['slots', 'locale'])
  })

  it('registers the localized app settings card', async () => {
    const { ctx, entries } = bench()
    await ctx.plugin({ inject: [...inject], apply }).await()
    const settings = entries.find(entry => entry.options.name === 'settings.app.general')
    expect(settings?.options).toMatchObject({ id: SLOT_ID, locale: NS })
    // vitest 的非对称匹配器返回 any，这里收成 unknown 再交给 toMatchObject。
    const anyObject: unknown = expect.any(Object)
    const anyFunction: unknown = expect.any(Function)
    expect(settings?.options.inject?.()).toMatchObject({
      hooks: { browserSettings: anyObject },
      load: anyFunction,
      execute: anyFunction,
      notify: anyFunction,
    })
    ctx.locale.setLocale('zh')
    expect(resolveSlotLabel(settings?.options.label)).toBe(zh['settings.title'])
    ctx.locale.setLocale('en')
    expect(resolveSlotLabel(settings?.options.label)).toBe(en['settings.title'])
  })

  it('keeps Chinese and English dictionaries key-identical', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })
})
