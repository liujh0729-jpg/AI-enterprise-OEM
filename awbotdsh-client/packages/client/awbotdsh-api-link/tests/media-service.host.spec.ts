import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/multimodal/index.js'

describe('AIPDD media service', () => {
  it('publishes the gateway clients for the plugin lifetime', async () => {
    const ctx = new Context()
    const toolDisposers: Array<ReturnType<typeof vi.fn>> = []
    ctx.provide('tools', {
      register() {
        const dispose = vi.fn()
        toolDisposers.push(dispose)
        return dispose
      },
    } as never)
    ctx.provide('credentials', {} as never)
    ctx.provide('skills', { register: () => () => {} } as never)
    const plugin = await ctx.plugin({ name: 'awbotdsh-aipdd', inject, apply })
    const service = ctx.aipddMedia
    expect(service.api.AIPDD_KEY_REF).toBe('AIPDD_API_KEY')
    expect(service.volc.VOLC_MEDIAKIT_KEY_REFS).toContain('VOLCENGINE_MEDIAKIT_API_KEY')
    expect(toolDisposers.length).toBeGreaterThan(0)

    await plugin.dispose()
    expect(ctx.get('aipddMedia')).toBeUndefined()
    for (const dispose of toolDisposers) expect(dispose).toHaveBeenCalledOnce()
  })
})
