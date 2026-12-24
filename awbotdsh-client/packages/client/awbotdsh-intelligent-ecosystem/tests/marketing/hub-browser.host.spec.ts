import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { HubBrowser } from '../../src/awb-marketing/hub/hub-browser.ts'

interface Call { name: string; args: Record<string, unknown> }

function browserContext (handler: (call: Call, index: number) => { value?: string; throws?: string }): { ctx: Context; calls: Call[] } {
  const calls: Call[] = []
  const ctx = new Context()
  ctx.provide('tools', {
    execute: async (input: { calls: Array<{ name: string; arguments: string }> }) => {
      const call = input.calls[0]!
      const args = JSON.parse(call.arguments) as Record<string, unknown>
      const entry: Call = { name: call.name, args }
      calls.push(entry)
      const outcome = handler(entry, calls.length - 1)
      if (outcome.throws) throw new Error(outcome.throws)
      return { results: [{ callId: '1', result: { isError: false, value: outcome.value ?? JSON.stringify({ ok: true }) } }] }
    },
  } as never)
  return { ctx, calls }
}

describe('hub browser bridge', () => {
  it('opens a tab, closes Automa welcome tabs and activates the opened tab', async () => {
    let listed = 0
    const { ctx, calls } = browserContext(call => {
      if (call.args.action === 'open_tab') return { value: JSON.stringify({ action: 'open_tab', targetId: 'login-target', url: call.args.url }) }
      if (call.args.action === 'list_tabs') {
        listed += 1
        const items = listed === 1
          ? [{ targetId: 'login-target', url: 'https://www.kuaishou.com' }]
          : [
              { targetId: 'automa-welcome', url: 'chrome-extension://abcdefghijklmnop/newtab.html#/welcome' },
              { targetId: 'aipdd', url: 'chrome-extension://mnopabcdefghijkl/sidepanel.html' },
              { targetId: 'login-target', url: 'https://www.kuaishou.com' },
            ]
        return { value: JSON.stringify({ action: 'list_tabs', items }) }
      }
      return { value: JSON.stringify({ action: call.args.action, targetId: call.args.targetId }) }
    })
    const browser = new HubBrowser(ctx)
    await browser.openTab('https://www.kuaishou.com')
    expect(calls.find(call => call.args.action === 'open_tab')?.args.url).toBe('https://www.kuaishou.com')
    expect(calls.filter(call => call.args.action === 'close_tab').map(call => call.args.targetId)).toEqual(['automa-welcome'])
    expect(calls.find(call => call.args.action === 'activate_tab')?.args.targetId).toBe('login-target')
  })

  it('keeps working when listing tabs fails', async () => {
    const { ctx, calls } = browserContext(call => {
      if (call.args.action === 'open_tab') return { value: JSON.stringify({ action: 'open_tab', targetId: 't1' }) }
      if (call.args.action === 'list_tabs') return { throws: 'list failed' }
      return { value: JSON.stringify({ action: call.args.action, targetId: call.args.targetId }) }
    })
    const browser = new HubBrowser(ctx)
    await expect(browser.openTab('https://www.douyin.com')).resolves.toContain('t1')
    expect(calls.find(call => call.args.action === 'activate_tab')?.args.targetId).toBe('t1')
  })
})