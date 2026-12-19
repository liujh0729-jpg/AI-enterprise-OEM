import { describe, expect, it } from 'vitest'
import { BrowserAutomationService, type BrowserServiceDeps } from '../src/browser/browser-service.ts'
import { record, strOf } from '../src/browser/narrow.ts'

/** Minimal deps whose one tab answers CDP calls through `call`. */
function deps(call: (method: string, params: Record<string, unknown>) => Record<string, unknown>): BrowserServiceDeps {
  const profile = { id: 'agent', name: 'Agent', platform: 'linux' }
  return {
    dataDir: '.',
    profiles: { list: () => [profile], get: () => profile, agentProfile: () => profile, markOpened: () => undefined },
    launch: {
      open: async () => ({ profileId: profile.id, cdpPort: 9222 }),
      close: async () => ({ closed: true }),
      closeAll: async () => ({ closed: true }),
      listOpen: () => [{ profileId: profile.id, cdpPort: 9222 }],
      pages: async () => [],
      shutdown: async () => undefined,
    },
    wsClient: {
      listPages: async () => [{ id: 'tab-1', targetId: 'tab-1', url: 'https://example.com/' }],
      browserSession: async () => ({
        page: { targetId: 'tab-1' },
        sessionId: 's',
        call: async (method, params) => {
          const value = call(method, params ?? {})
          return method === 'Runtime.evaluate' ? { result: { value } } : value
        },
        browserCall: async () => ({}),
        close: () => undefined,
      }),
    },
    rpa: { run: async () => ({}), status: () => ({}), catalog: async () => [], get: async () => ({}), stop: async () => ({}) },
    extensions: { list: () => [], setEnabled: () => undefined, runtimeId: () => '' },
    throttle: { startDelayMs: 250, maxDelayMs: 250, targetConcurrency: 1 },
    kernelReady: () => true,
  }
}

/** The step a Runtime.evaluate expression was asked to run. */
function stepOf(params: Record<string, unknown>): Record<string, unknown> {
  const expression = strOf(params.expression)
  const json = expression.slice(expression.indexOf('})(') + 3, -1)
  try { return record(JSON.parse(json)) } catch { return {} }
}

describe('adaptive browser actions', () => {
  it('relocates a stale selector through the stored fingerprint and reports the score', async () => {
    let selectorMatches = true
    const service = new BrowserAutomationService(deps((method, params) => {
      if (method !== 'Runtime.evaluate') return {}
      const step = stepOf(params)
      if (step.op === 'count') return { ok: true, count: selectorMatches ? 1 : 0 }
      if (step.op === 'fingerprint') {
        const fingerprint = { tag: 'button', attributes: { 'aria-label': 'Submit' }, text: 'Submit', path: ['form', 'button'], parentTag: 'form' }
        return { ok: true, matched: true, fingerprint, candidates: [{ selector: 'form > button:nth-of-type(2)', fingerprint }] }
      }
      if (step.op === 'click') {
        return { ok: true, matched: true, tag: 'BUTTON', text: 'Submit' }
      }
      return { ok: true }
    }))
    const first = await service.act({ action: 'click', selector: '#old-submit' })
    expect(record(first.relocated)).toEqual({})
    selectorMatches = false
    const second = await service.act({ action: 'click', selector: '#old-submit' })
    expect(second.relocated).toEqual({ from: '#old-submit', score: 100 })
  })

  it('keeps the original selector when nothing scores above the threshold', async () => {
    let calls = 0
    const service = new BrowserAutomationService(deps((method, params) => {
      if (method !== 'Runtime.evaluate') return {}
      const step = stepOf(params)
      if (step.op === 'count') return { ok: true, count: calls++ === 0 ? 1 : 0 }
      if (step.op === 'fingerprint') {
        return {
          ok: true,
          matched: true,
          fingerprint: { tag: 'button', attributes: { 'aria-label': 'Submit' }, text: 'Submit', path: ['form', 'button'], parentTag: 'form' },
          candidates: [{ selector: 'footer > a', fingerprint: { tag: 'a', attributes: {}, text: 'Legal', path: ['footer', 'a'], parentTag: 'footer' } }],
        }
      }
      return { ok: true, matched: true }
    }))
    await service.act({ action: 'click', selector: '#old-submit' })
    const result = await service.act({ action: 'click', selector: '#old-submit' })
    expect(result.relocated).toBeUndefined()
  })
})

describe('throttled navigation', () => {
  it('retries a failed navigation and backs off per host, then succeeds', async () => {
    const attempts: string[] = []
    const service = new BrowserAutomationService(deps((method, params) => {
      if (method === 'Page.navigate') {
        const url = strOf(params.url)
        attempts.push(url)
        return attempts.length < 3 ? { errorText: 'net::ERR_CONNECTION_RESET' } : { frameId: 'f' }
      }
      if (method === 'Runtime.evaluate') return { result: { value: 'https://example.com/ok' } }
      return {}
    }))
    const outcome = await service.manage({ action: 'navigate', url: 'https://example.com/ok' })
    expect(attempts).toHaveLength(3)
    expect(outcome.url).toBe('https://example.com/ok')
  })

  it('reports a typed failure when every attempt fails', async () => {
    const service = new BrowserAutomationService(deps(method => method === 'Page.navigate' ? { errorText: 'net::ERR_BLOCKED_BY_CLIENT' } : {}))
    await expect(service.manage({ action: 'navigate', url: 'https://blocked.example/' }))
      .rejects.toMatchObject({ code: 'BROWSER_NAVIGATION_FAILED' })
  })
})
