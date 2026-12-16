import { describe, expect, it } from 'vitest'
import { callExtension } from '../src/browser/extension-runtime.ts'
import { record, strOf } from '../src/browser/narrow.ts'
import type { BrowserServiceDeps } from '../src/browser/browser-service.ts'

const extensionId = 'a'.repeat(32)

function runtime(targets: unknown[], onMessage?: (message: Record<string, unknown>) => unknown) {
  const events: string[] = []
  const closed: string[] = []
  const deps = {
    profiles: { markOpened: () => events.push('markOpened') },
    launch: {
      listOpen: () => [],
      open: async () => ({ profileId: 'agent', cdpPort: 9222 }),
      close: async () => ({ closed: true }),
    },
    wsClient: {
      browserSession: async (_port: number, _timeout: number | undefined, targetId: string | undefined, signal?: AbortSignal) => {
        events.push(`session:${targetId || 'browser'}:${signal?.aborted ? 'aborted' : 'live'}`)
        if (!targetId) {
          return {
            page: { targetId: '' },
            sessionId: 'discovery',
            call: async () => ({}),
            browserCall: async (method: string, params: Record<string, unknown>) => {
              if (method === 'Target.getTargets') return { targetInfos: targets }
              if (method === 'Target.createTarget') {
                events.push('createTarget')
                return { targetId: 'temporary-extension-page' }
              }
              if (method === 'Target.closeTarget') {
                closed.push(strOf(params.targetId))
                return { success: true }
              }
              return {}
            },
            close: () => events.push('close:discovery'),
          }
        }
        return {
          page: { targetId },
          sessionId: 'sender',
          call: async (_method: string, params: Record<string, unknown>) => {
            const match = strOf(params.expression).match(/chrome\.runtime\.sendMessage\((.*), \(response\)/)
            const message = record(JSON.parse(strOf(match?.[1]) || '{}'))
            events.push('message:' + strOf(message.type))
            return { result: { value: JSON.stringify({ response: onMessage?.(message) || { ok: true } }) } }
          },
          browserCall: async () => ({}),
          close: () => events.push('close:sender'),
        }
      },
    },
  } as unknown as BrowserServiceDeps
  return { deps, events, closed }
}

describe('extension runtime boundary', () => {
  it('rejects invalid extension ids and pages before opening a browser', async () => {
    const { deps, events } = runtime([])
    await expect(callExtension(deps, 'agent', 'x', 'sidepanel.html', { type: 'PING' }))
      .rejects.toMatchObject({ code: 'BROWSER_EXTENSION_PROTOCOL' })
    await expect(callExtension(deps, 'agent', extensionId, '../sidepanel.html', { type: 'PING' }))
      .rejects.toMatchObject({ code: 'BROWSER_EXTENSION_PROTOCOL' })
    expect(events).toEqual([])
  })

  it('reuses an extension-owned page and parses its JSON response', async () => {
    const { deps, events } = runtime([
      { targetId: 'web-page', type: 'page', url: `chrome-extension://${extensionId}/sidepanel.html` },
    ], message => ({ ok: true, echoed: message.type }))
    await expect(callExtension(deps, 'agent', extensionId, 'sidepanel.html', { type: 'AIPDD_RPA_CAPABILITIES' }))
      .resolves.toEqual({ ok: true, echoed: 'AIPDD_RPA_CAPABILITIES' })
    expect(events).toContain('session:web-page:live')
    expect(events).toContain('message:AIPDD_RPA_CAPABILITIES')
    expect(events).not.toContain('createTarget')
  })

  it('does not attach to a web page masquerading as an extension endpoint', async () => {
    const { deps, events, closed } = runtime([
      { targetId: 'web-page', type: 'page', url: 'https://example.com/' },
      { targetId: 'wrong-extension', type: 'page', url: `chrome-extension://${'b'.repeat(32)}/sidepanel.html` },
    ])
    await expect(callExtension(deps, 'agent', extensionId, 'sidepanel.html', { type: 'AIPDD_RPA_STATUS' }))
      .resolves.toEqual({ ok: true })
    expect(events).toContain('createTarget')
    expect(events).toContain('session:temporary-extension-page:live')
    expect(closed).toEqual(['temporary-extension-page'])
    expect(events.some(event => event.startsWith('session:web-page:'))).toBe(false)
    expect(events.some(event => event.startsWith('session:wrong-extension:'))).toBe(false)
  })

  it('cleans up a temporary extension page after a failed response', async () => {
    const { deps, closed } = runtime([], () => { throw new Error('failed response') })
    await expect(callExtension(deps, 'agent', extensionId, 'sidepanel.html', { type: 'AIPDD_RPA_STATUS' }))
      .rejects.toThrow('failed response')
    expect(closed).toEqual(['temporary-extension-page'])
  })

  it('rejects malformed extension responses', async () => {
    const { deps } = runtime([], () => 'not-an-envelope')
    await expect(callExtension(deps, 'agent', extensionId, 'sidepanel.html', { type: 'AIPDD_RPA_STATUS' }))
      .rejects.toMatchObject({ code: 'BROWSER_EXTENSION_PROTOCOL' })
  })

  it('honors cancellation before browser discovery', async () => {
    const { deps, events } = runtime([])
    await expect(callExtension(deps, 'agent', extensionId, 'sidepanel.html', { type: 'AIPDD_RPA_STATUS' }, AbortSignal.abort()))
      .rejects.toMatchObject({ code: 'ABORTED' })
    expect(events).toEqual([])
  })
})
