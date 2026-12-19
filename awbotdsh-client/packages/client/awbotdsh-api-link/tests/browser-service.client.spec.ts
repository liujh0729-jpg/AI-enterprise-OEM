import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolExecutionToken, ToolRunContext } from '@deepseek-ai/dsh-tools'
import {
  BrowserAutomationService,
  boundedJson,
  decodeScreenshotBase64,
  normalizeBrowserUrl,
  type BrowserServiceDeps,
} from '../src/browser/browser-service.ts'
import { boundedEscapedJson, browserTools } from '../src/browser/browser-tools.ts'
import { list, record, records, strOf } from '../src/browser/narrow.ts'

const temporaryDirectories: string[] = []

function runContext(signal: AbortSignal): ToolRunContext {
  return {
    callId: 'call-browser-tool' as ToolCallId,
    rootCallId: 'call-browser-tool' as ToolCallId,
    name: 'awbotdsh_browser',
    arguments: {},
    signal,
    token: Symbol('browser-tool') as ToolExecutionToken,
    deferContext() {},
    concludeTurn() {},
  }
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function session(overrides: Record<string, unknown> = {}) {
  return {
    page: { targetId: 'tab-1', url: 'https://example.com/' },
    sessionId: 'session-1',
    call: async () => ({ result: { value: {} } }),
    browserCall: async () => ({}),
    close: () => undefined,
    ...overrides,
  }
}

function deps(overrides: Partial<BrowserServiceDeps> = {}): BrowserServiceDeps {
  const profile = { id: 'agent', name: 'Agent', platform: 'linux' }
  return {
    dataDir: tmpdir(),
    profiles: {
      list: () => [profile],
      get: id => id === profile.id ? profile : null,
      agentProfile: () => profile,
      markOpened: () => undefined,
    },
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
      browserSession: async () => session(),
    },
    rpa: {
      run: async () => ({ status: 'success' }),
      status: () => ({ active: false }),
      catalog: async () => [{ id: 'workflow-1', name: 'Example' }],
      get: async (_profileId, workflowId) => ({ id: workflowId, drawflow: { nodes: [] } }),
      stop: async (_profileId, workflowId) => ({ workflowId, stopped: true }),
    },
    extensions: {
      list: () => [{ id: 'a'.repeat(32), name: 'AIPDD', version: '1.0.0', builtin: true }],
      setEnabled: () => undefined,
      runtimeId: id => id === 'aipdd-enterprise' ? 'a'.repeat(32) : 'b'.repeat(32),
    },
    kernelReady: () => true,
    ...overrides,
  }
}

describe('browser service boundaries', () => {
  it('normalizes http(s) URLs and blocks local schemes and non-blank about pages', () => {
    expect(normalizeBrowserUrl('example.com/path?q=1')).toBe('https://example.com/path?q=1')
    expect(normalizeBrowserUrl('about:blank')).toBe('about:blank')
    for (const value of ['', 'file:///C:/secret.txt', 'javascript:alert(1)', 'data:text/html,x', 'about:config']) {
      expect(() => normalizeBrowserUrl(value)).toThrow()
    }
  })

  it('bounds serialized tool data without mutating the source', () => {
    const value = { text: 'x'.repeat(1000) }
    const output = boundedJson(value, 100)
    expect(output.length).toBeLessThanOrEqual(100)
    expect(JSON.parse(output)).toMatchObject({ truncated: true })
    expect(value.text).toHaveLength(1000)
  })

  it('never falls back to another tab when an explicit target is missing', async () => {
    let sessions = 0
    const service = new BrowserAutomationService(deps({
      wsClient: {
        listPages: async () => [{ id: 'other-tab', targetId: 'other-tab', url: 'https://example.com/' }],
        browserSession: async () => { sessions += 1; return session() },
      },
    }))
    await expect(service.read({ targetId: 'missing-tab' }))
      .rejects.toMatchObject({ code: 'BROWSER_TAB_MISSING' })
    expect(sessions).toBe(0)
  })

  it('does not expose proxy passwords or CDP ports in capabilities', () => {
    const service = new BrowserAutomationService(deps({
      profiles: {
        list: () => [{ id: 'agent', name: 'Agent', platform: 'linux', proxy: { mode: 'proxy', host: 'proxy.local', hasPassword: true } }],
        get: () => ({ id: 'agent', name: 'Agent', platform: 'linux' }),
        agentProfile: () => ({ id: 'agent', name: 'Agent', platform: 'linux' }),
        markOpened: () => undefined,
      },
    }))
    const capabilities = record(service.capabilities())
    const unified = record(capabilities.unifiedRpa)
    expect(record(records(capabilities.profiles)[0]?.proxy)).toEqual({ mode: 'proxy', host: 'proxy.local', hasPassword: true })
    expect(list(unified.tools)).toContain('awbotdsh_rpa_act')
    expect(list(unified.channels)).toEqual(['managed', 'desktop'])
    // 已实现的能力必须在能力清单里可见：markdown 读取、指纹重定位与导航限速。
    const actions = record(capabilities.actions)
    const resilience = record(capabilities.resilience)
    expect(list(actions.read)).toContain('markdown')
    expect(strOf(resilience.adaptiveRelocation)).toContain('relocated')
    expect(strOf(resilience.navigationThrottle)).toContain('3 attempts')
    expect(strOf(resilience.markdownRead)).toContain('remaining')
    expect(JSON.stringify(capabilities)).not.toContain('passwordCipher')
    expect(JSON.stringify(capabilities)).not.toContain('cdpPort')
  })

  it('serializes RPA catalog calls', async () => {
    const first = deferred<unknown[]>()
    const second = deferred<unknown[]>()
    const started = deferred<undefined>()
    const secondStarted = deferred<undefined>()
    let calls = 0
    let active = 0
    let maximumActive = 0
    const service = new BrowserAutomationService(deps({
      rpa: {
        run: async () => ({ status: 'success' }),
        status: () => ({ active: false }),
        catalog: async () => {
          const index = calls++
          if (index === 0) started.resolve(undefined)
          else secondStarted.resolve(undefined)
          active += 1
          maximumActive = Math.max(maximumActive, active)
          const result = await (index === 0 ? first.promise : second.promise)
          active -= 1
          return result
        },
        get: async () => ({}),
        stop: async () => ({}),
      },
    }))
    const one = service.automa({ action: 'list' })
    const two = service.automa({ action: 'list' })
    await started.promise
    expect(calls).toBe(1)
    first.resolve([])
    await one
    await secondStarted.promise
    expect(calls).toBe(2)
    second.resolve([])
    await two
    expect(maximumActive).toBe(1)
  })

  it('keeps a successor behind the running predecessor when an aborted waiter leaves the queue', async () => {
    const pending = deferred<unknown[]>()
    let calls = 0
    const service = new BrowserAutomationService(deps({
      rpa: {
        run: async () => ({ status: 'success' }),
        status: () => ({ active: false }),
        catalog: async () => ++calls === 1 ? pending.promise : [],
        get: async () => ({}),
        stop: async () => ({}),
      },
    }))
    const first = service.automa({ action: 'list' })
    const controller = new AbortController()
    const cancelled = service.automa({ action: 'list' }, controller.signal)
    controller.abort()
    await expect(cancelled).rejects.toMatchObject({ code: 'ABORTED' })
    const third = service.automa({ action: 'list' })
    await Promise.resolve()
    await Promise.resolve()
    expect(calls).toBe(1)
    pending.resolve([])
    await Promise.all([first, third])
    expect(calls).toBe(2)
  })

  it('bounds screenshot encoding before decoding and bounds JSON after escaping', () => {
    expect(decodeScreenshotBase64(Buffer.from('png').toString('base64')).toString()).toBe('png')
    expect(() => decodeScreenshotBase64('A'.repeat(Math.ceil(8 * 1024 * 1024 / 3) * 4 + 4)))
      .toThrow(/8 MiB/)
    expect(() => decodeScreenshotBase64('not base64')).toThrow(/invalid screenshot/)
    const escaped = boundedEscapedJson({ text: '<>&'.repeat(20_000) })
    expect(escaped.length).toBeLessThanOrEqual(24_000)
    expect(JSON.parse(escaped)).toMatchObject({ truncated: true })
    expect(escaped).not.toContain('<')
  })

  it('reads Markdown from the main content and reports what a truncation left behind', async () => {
    const long = 'Paragraph text. '.repeat(2000)
    const expressions: string[] = []
    const service = new BrowserAutomationService(deps({
      wsClient: {
        listPages: async () => [{ id: 'tab-1', targetId: 'tab-1', url: 'https://example.com/doc' }],
        browserSession: async () => session({
          call: async (_method: string, params: Record<string, unknown>) => {
            expressions.push(strOf(params.expression))
            return { result: { value: { ok: true, matched: true, value: long, truncated: false } } }
          },
        }),
      },
    }))
    const result = await service.read({ mode: 'markdown', maxChars: 1_000 })
    expect(result.mode).toBe('markdown')
    expect(result.truncated).toBe(true)
    expect(typeof result.text).toBe('string')
    expect((result.text as string).length).toBeLessThanOrEqual(1_000)
    expect((result.text as string).endsWith(' ')).toBe(false)
    expect(result.remaining).toBe(long.length - (result.text as string).length)
    expect(result.chunks).toBeGreaterThan(1)
    expect(expressions[0]).toContain('"mode":"markdown"')
    expect(expressions[0]).toContain('"main":true')
  })

  it('does not convert an unsupported read mode', async () => {
    const service = new BrowserAutomationService(deps())
    await expect(service.read({ mode: 'screenshot' })).rejects.toMatchObject({ code: 'BROWSER_ACTION_UNSUPPORTED' })
  })

  it('maps every supported read mode to its page step', async () => {
    const steps: Record<string, unknown>[] = []
    const service = new BrowserAutomationService(deps({
      wsClient: {
        listPages: async () => [{ id: 'tab-1', targetId: 'tab-1', url: 'https://example.com/' }],
        browserSession: async () => session({
          call: async (_method: string, params: Record<string, unknown>) => {
            const expression = strOf(params.expression)
            const json = expression.slice(expression.indexOf('})(') + 3, -1)
            steps.push(record(JSON.parse(json)))
            return { result: { value: { ok: true, matched: true, value: 'v', values: ['a'], count: 2 } } }
          },
        }),
      },
    }))
    for (const mode of ['text', 'all', 'attribute', 'count', 'snapshot']) {
      await service.read({ mode, selector: '#main', attribute: 'href', maxChars: 2_000 })
    }
    expect(steps.map(step => step.op)).toEqual(['read', 'read', 'read', 'count', 'snapshot'])
    expect(steps[0]).toMatchObject({ mode: 'text', selectors: ['#main'] })
    expect(steps[1]).toMatchObject({ mode: 'all' })
    expect(steps[2]).toMatchObject({ mode: 'attribute', attribute: 'href' })
    expect(steps[4]).toMatchObject({ maxElements: 100 })
  })

  it('maps each act action to its bounded page step', async () => {
    const steps: Record<string, unknown>[] = []
    const service = new BrowserAutomationService(deps({
      wsClient: {
        listPages: async () => [{ id: 'tab-1', targetId: 'tab-1', url: 'https://example.com/' }],
        browserSession: async () => session({
          call: async (_method: string, params: Record<string, unknown>) => {
            const expression = strOf(params.expression)
            const json = expression.slice(expression.indexOf('})(') + 3, -1)
            const step = record(JSON.parse(json))
            steps.push(step)
            if (step.op === 'count') return { result: { value: { ok: true, count: 0 } } }
            return { result: { value: { ok: true, matched: true } } }
          },
        }),
      },
    }))
    await service.act({ action: 'fill', selector: '#name', value: 'Ada' })
    await service.act({ action: 'select', selector: '#city', value: 'Paris' })
    await service.act({ action: 'check', selector: '#agree', value: true })
    await service.act({ action: 'wait', selector: '#done', gone: true, visible: false, timeoutMs: 50_000 })
    await service.act({ action: 'press', selector: '#search', key: 'Escape' })
    await service.act({ action: 'scroll', direction: 'up' })
    await service.act({ action: 'submit', selector: '#form' })
    await service.act({ action: 'focus', selector: '#email' })
    expect(steps.filter(step => step.op !== 'count')).toEqual([
      { op: 'fill', selectors: ['#name'], value: 'Ada' },
      { op: 'select', selectors: ['#city'], value: 'Paris' },
      { op: 'check', selectors: ['#agree'], checked: true },
      { op: 'wait', selectors: ['#done'], gone: true, visible: false, timeoutMs: 20_000 },
      { op: 'press', key: 'Escape', selectors: ['#search'] },
      { op: 'scroll', direction: 'up' },
      { op: 'submit', selectors: ['#form'] },
      { op: 'focus', selectors: ['#email'] },
    ])
  })

  it('forwards the operation signal into page CDP calls', async () => {
    const controller = new AbortController()
    const signals: Array<AbortSignal | undefined> = []
    const service = new BrowserAutomationService(deps({
      wsClient: {
        listPages: async () => [{ id: 'tab-1', targetId: 'tab-1', url: 'https://example.com/' }],
        browserSession: async () => session({
          call: async (_method: string, _params: unknown, _timeout: number, signal?: AbortSignal) => {
            signals.push(signal)
            return { result: { value: {} } }
          },
        }),
      },
    }))
    await service.read({ mode: 'text' }, controller.signal)
    expect(signals.length).toBeGreaterThan(0)
    expect(signals.every(signal => signal?.aborted === false)).toBe(true)
  })

  it('forwards cancellation to Automa and rejects oversized workflows', async () => {
    const controller = new AbortController()
    let received: AbortSignal | undefined
    const service = new BrowserAutomationService(deps({
      rpa: {
        run: async (_task, options) => {
          received = options?.signal
          controller.abort()
          return { status: 'cancelled' }
        },
        status: () => ({ active: false }),
        catalog: async () => [],
        get: async () => ({}),
        stop: async () => ({}),
      },
    }))
    await expect(service.automa({ action: 'run', workflow: { id: 'one' } }, controller.signal))
      .rejects.toMatchObject({ code: 'ABORTED' })
    expect(received?.aborted).toBe(true)
    await expect(service.automa({ action: 'run', workflow: { text: '界'.repeat(400_000) } }))
      .rejects.toMatchObject({ code: 'BROWSER_WORKFLOW_TOO_LARGE' })
  })

  it('rejects uploads and arbitrary AIPDD primitives before extension messaging', async () => {
    let browserCalls = 0
    const service = new BrowserAutomationService(deps({
      wsClient: {
        listPages: async () => [],
        browserSession: async () => {
          browserCalls += 1
          return session()
        },
      },
    }))
    for (const primitive of ['upload_file', 'login', 'set_token']) {
      await expect(service.aipdd({ action: 'execute', primitive }))
        .rejects.toMatchObject({ code: 'BROWSER_ACTION_UNSUPPORTED' })
    }
    expect(browserCalls).toBe(0)
  })

  it('redacts AIPDD status and stores bounded screenshots', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'awbotdsh-browser-'))
    temporaryDirectories.push(directory)
    const png = Buffer.from('89504e470d0a1a0a', 'hex')
    let extensionMessage: Record<string, unknown> = {}
    const service = new BrowserAutomationService(deps({
      dataDir: directory,
      wsClient: {
        listPages: async () => [{ id: 'tab-1', targetId: 'tab-1', url: 'https://example.com/' }],
        browserSession: async () => session({
          browserCall: async (method: string) => method === 'Target.getTargets'
            ? { targetInfos: [{ targetId: 'extension-page', type: 'page', url: `chrome-extension://${'a'.repeat(32)}/sidepanel.html` }] }
            : {},
          call: async (_method: string, params: Record<string, unknown>) => {
            const match = strOf(params.expression).match(/chrome\.runtime\.sendMessage\((.*), \(response\)/)
            extensionMessage = record(JSON.parse(strOf(match?.[1]) || '{}'))
            if (extensionMessage.type === 'AIPDD_RPA_STATUS') {
              return { result: { value: JSON.stringify({ response: { ok: true, token: 'secret-token', confirms: [{ id: 1 }], phase: 'ready' } }) } }
            }
            return { result: { value: JSON.stringify({ response: { ok: true, data: { screenshot: 'data:image/png;base64,' + png.toString('base64'), tabId: 3 } } }) } }
          },
        }),
      },
    }))
    const status = await service.aipdd({ action: 'status' })
    expect(status).toMatchObject({ phase: 'ready', pendingConfirmations: 1 })
    expect(JSON.stringify(status)).not.toContain('secret-token')
    const screenshot = await service.aipdd({ action: 'execute', primitive: 'screenshot' })
    expect(screenshot).toMatchObject({ bytes: png.length, mediaType: 'image/png', tabId: 3 })
    expect(extensionMessage.type).toBe('AIPDD_RPA_LOCAL_EXEC')
    await service.aipdd({ action: 'execute', primitive: 'list_tabs', payload: { action: 'login' } })
    expect(extensionMessage.action).toEqual({ action: 'list_tabs' })
  })

  it('shutdown cancels in-flight work and closes the browser runtime', async () => {
    const pending = deferred<unknown[]>()
    let shutdown = false
    const service = new BrowserAutomationService(deps({
      launch: {
        open: async () => ({ profileId: 'agent', cdpPort: 9222 }),
        close: async () => ({ closed: true }),
        closeAll: async () => ({ closed: true }),
        listOpen: () => [{ profileId: 'agent', cdpPort: 9222 }],
        pages: async () => [],
        shutdown: async () => { shutdown = true },
      },
      rpa: {
        run: async () => ({}),
        status: () => ({ active: false }),
        catalog: async () => pending.promise,
        get: async () => ({}),
        stop: async () => ({}),
      },
    }))
    const operation = service.automa({ action: 'list' })
    const stopping = service.shutdown()
    let stopped = false
    void stopping.then(() => { stopped = true })
    await Promise.resolve()
    expect(stopped).toBe(false)
    pending.resolve([])
    await expect(operation).rejects.toMatchObject({ code: 'ABORTED' })
    await stopping
    expect(shutdown).toBe(true)
  })
})

describe('Agent browser tools', () => {
  it('provides eight canonical string-output tools with explicit schemas', () => {
    const tools = browserTools(new BrowserAutomationService(deps()))
    expect(tools).toHaveLength(8)
    expect(new Set(tools.map(tool => tool.name)).size).toBe(8)
    for (const tool of tools) {
      expect(tool.parameters.type).toBe('object')
      expect(tool.output.schema).toEqual({ type: 'string' })
      expect(tool.output.render({}, 'value')).toEqual([{ type: 'text', text: 'value' }])
    }
  })

  it('forwards cancellation and escapes HTML-like tool output', async () => {
    const tools = browserTools(new BrowserAutomationService(deps({
      rpa: {
        run: async () => ({}),
        status: () => ({}),
        catalog: async () => [{ name: '<script>&' }],
        get: async () => ({}),
        stop: async () => ({}),
      },
    })))
    const automa = tools.find(tool => tool.name === 'awbotdsh_browser_automa')
    const capabilitiesTool = tools.find(tool => tool.name === 'awbotdsh_browser_capabilities')
    if (!automa || !capabilitiesTool) throw new Error('browser tools missing')
    const controller = new AbortController()
    controller.abort()
    await expect(automa.execute({ action: 'list' }, runContext(controller.signal)))
      .rejects.toMatchObject({ code: 'ABORTED' })
    const output = await automa.execute({ action: 'list' }, runContext(new AbortController().signal))
    expect(output).toContain('\\u003cscript\\u003e\\u0026')
    const large = await capabilitiesTool.execute({}, runContext(new AbortController().signal))
    if (typeof large !== 'string') throw new Error('capabilities output is not text')
    expect(large.length).toBeLessThanOrEqual(24_000)
  })
})
