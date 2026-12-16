import { createRequire } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'
import { record, strOf } from '../src/browser/narrow.ts'
import type { VendorRpa } from '../src/browser/vendor-loader.ts'

const require = createRequire(import.meta.url)
const extensionId = 'a'.repeat(32)
const workflow = { id: 'workflow-1', drawflow: { nodes: [{ label: 'trigger' }] } }

interface FakeClient {
  onText(callback: (text: string) => void): void
  onClose(callback: () => void): void
  sendText(text: string): void
  close(): void
}

/** require.cache 的写入面：Node 的 NodeModule 类型已废弃，这里只声明替身模块用到的成员。 */
interface StubModule {
  id: string
  filename: string
  loaded: boolean
  exports: unknown
  children: unknown[]
  paths: string[]
  parent: unknown
}

const moduleCache = require.cache as Record<string, StubModule | undefined>

function loadRunner(options: { workTabIds?: number[]; failOutcome?: boolean } = {}) {
  const calls: Array<{ method: string; params: Record<string, unknown>; expression?: string }> = []
  const closed: string[] = []
  let textCallback: ((text: string) => void) | undefined
  let closeCallback: (() => void) | undefined
  const client: FakeClient = {
    onText(callback) { textCallback = callback },
    onClose(callback) { closeCallback = callback },
    close() { closeCallback?.() },
    sendText(raw) {
      const message = record(JSON.parse(raw))
      const method = strOf(message.method)
      const params = record(message.params)
      calls.push({ method, params })
      let result: Record<string, unknown> = {}
      if (method === 'Target.getTargets') result = { targetInfos: [{ targetId: 'sender', type: 'page', url: `chrome-extension://${extensionId}/newtab.html` }] }
      else if (method === 'Target.createTarget') result = { targetId: 'created-work-tab' }
      else if (method === 'Target.attachToTarget') result = { sessionId: 'attached-' + strOf(params.targetId) }
      else if (method === 'Target.closeTarget') closed.push(strOf(params.targetId))
      else if (method === 'Runtime.evaluate') {
        const expression = strOf(params.expression)
        calls.push({ method, params, expression })
        if (expression.includes('background--workflow:execute')) result = { result: { value: JSON.stringify({ sent: true }) } }
        else if (expression.includes('chrome.scripting.executeScript')) result = { result: { value: JSON.stringify({ ids: options.workTabIds ?? [42] }) } }
        else if (expression.includes('indexedDB.open')) {
          if (options.failOutcome) result = { result: { value: JSON.stringify({ running: false, item: null }) } }
          else result = { result: { value: JSON.stringify({ running: false, item: { status: 'success', startedAt: Date.now(), endedAt: Date.now() } }) } }
        } else result = { result: { value: true } }
      }
      queueMicrotask(() => { textCallback?.(JSON.stringify({ id: message.id, result })) })
    },
  }
  const modulePath = require.resolve('../src/browser/vendor/rpa-runner.cjs')
  const dependencies: Array<[string, unknown]> = [
    [require.resolve('../src/browser/vendor/ws-client.cjs'), { browserWs: async () => 'ws://127.0.0.1:1/devtools/browser', connect: async () => client }],
    [require.resolve('../src/browser/vendor/launch.cjs'), { open: async () => ({ cdpPort: 9222 }) }],
    [require.resolve('../src/browser/vendor/profiles.cjs'), { agentProfile: () => ({ id: 'agent' }), list: () => [], get: () => ({ id: 'agent', name: 'Agent' }) }],
    [require.resolve('../src/browser/vendor/chrome-extensions.cjs'), { runtimeId: () => extensionId }],
  ]
  const previous: Array<StubModule | undefined> = dependencies.map(([path]) => moduleCache[path])
  for (const [path, exports] of dependencies) {
    moduleCache[path] = { id: path, filename: path, loaded: true, exports, children: [], paths: [], parent: null }
  }
  moduleCache[modulePath] = undefined
  const runner = require(modulePath) as VendorRpa
  return { runner, calls, closed, restore() {
    moduleCache[modulePath] = undefined
    dependencies.forEach(([path], index) => {
      const saved = previous[index]
      if (saved !== undefined) moduleCache[path] = saved
      else moduleCache[path] = undefined
    })
  } }
}

afterEach(() => { /* each loader restores its own cache entry */ })

describe('Automa work-tab ownership', () => {
  it('rejects invalid start URLs before creating any target', async () => {
    const loaded = loadRunner()
    try {
      expect(() => loaded.runner.normalizeStartUrl('javascript:alert(1)')).toThrow()
      expect(() => loaded.runner.normalizeStartUrl('example.com')).toThrow()
      const outcome = await loaded.runner.run({ workflow, startUrl: 'file:///tmp/secret' })
      expect(outcome.status).toBe('failed')
      expect(loaded.calls.some(call => call.method === 'Target.createTarget')).toBe(false)
    } finally { loaded.restore() }
  })

  it('marks the exact created target, passes only its tab id, and closes it in finally', async () => {
    const loaded = loadRunner()
    try {
      const outcome = await loaded.runner.run({ workflow, startUrl: 'https://example.com/start' })
      expect(outcome.status).toBe('success')
      const marker = loaded.calls.find(call => call.expression?.includes('Object.defineProperty'))
      const lookup = loaded.calls.find(call => call.expression?.includes('chrome.scripting.executeScript'))
      expect(marker).toBeDefined()
      expect(lookup?.expression).toContain('world: "MAIN"')
      expect(lookup?.expression).not.toContain('active: true')
      const trigger = loaded.calls.find(call => call.expression?.includes('background--workflow:execute'))
      expect(trigger?.expression).toContain('"tabId":42')
      expect(loaded.closed).toEqual(['created-work-tab'])
    } finally { loaded.restore() }
  })

  it('fails without fallback when the created tab cannot be uniquely identified, but still closes it', async () => {
    const loaded = loadRunner({ workTabIds: [] })
    try {
      const outcome = await loaded.runner.run({ workflow, startUrl: 'https://example.com/start' })
      expect(outcome.status).toBe('failed')
      expect(outcome.message).toMatch(/拒绝操作其它标签页/)
      expect(loaded.closed).toEqual(['created-work-tab'])
    } finally { loaded.restore() }
  })
})
