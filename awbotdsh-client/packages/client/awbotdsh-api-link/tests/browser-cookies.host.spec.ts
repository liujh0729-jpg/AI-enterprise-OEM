/**
 * 浏览器服务的宿主侧动作：back 走 CDP 历史栈、Cookie 读写/导出导入映射到 Network.*、
 * 文件上传经 DOM.setFileInputFiles 且路径必须在工作区或 $DSH_HOME 内。
 * 用记录调用的假 CDP 会话驱动真实服务代码。
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BrowserAutomationService, type BrowserServiceDeps } from '../src/browser/browser-service.ts'

let home = ''
let dataDir = ''
const temporaryDirectories: string[] = []

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-cookies-'))
  temporaryDirectories.push(home)
  dataDir = join(home, 'awbotdsh-browser')
})

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

interface CdpCall { method: string; params: Record<string, unknown> }

/** 假 CDP 会话：记录每次调用，并按方法名返回预置结果。 */
function cdpSession (calls: CdpCall[], answers: Record<string, (params: Record<string, unknown>) => Record<string, unknown>> = {}) {
  const call = async (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    calls.push({ method, params })
    const answer = answers[method]
    if (answer) return answer(params)
    if (method === 'Runtime.evaluate') return { result: { value: 'https://example.com/after' } }
    return {}
  }
  return {
    page: { targetId: 'tab-1', url: 'https://example.com/' },
    sessionId: 'session-1',
    call,
    browserCall: async (method: string, params: Record<string, unknown> = {}) => { calls.push({ method, params }); return {} },
    close: () => undefined,
  }
}

function deps (calls: CdpCall[], answers: Record<string, (params: Record<string, unknown>) => Record<string, unknown>> = {}): BrowserServiceDeps {
  const profile = { id: 'agent', name: 'Agent', platform: 'linux' }
  return {
    dataDir,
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
      browserSession: async () => cdpSession(calls, answers),
    },
    rpa: {
      run: async () => ({}),
      status: () => ({ active: false }),
      catalog: async () => [],
      get: async () => ({}),
      stop: async () => ({}),
    },
    extensions: {
      list: () => [],
      setEnabled: () => undefined,
      runtimeId: () => '',
    },
    kernelReady: () => true,
  }
}

describe('history and cookies', () => {
  it('back navigates to the previous CDP history entry and returns its url', async () => {
    const calls: CdpCall[] = []
    const service = new BrowserAutomationService(deps(calls, {
      'Page.getNavigationHistory': () => ({
        currentIndex: 2,
        entries: [
          { id: 11, url: 'https://example.com/' },
          { id: 12, url: 'https://example.com/list' },
          { id: 13, url: 'https://example.com/detail' },
        ],
      }),
    }))
    const result = await service.manage({ action: 'back' })
    expect(result).toMatchObject({ action: 'back', url: 'https://example.com/list', via: 'cdp' })
    expect(calls.find(call => call.method === 'Page.navigateToHistoryEntry')?.params).toEqual({ entryId: 12 })
    expect(calls.some(call => call.method === 'Runtime.evaluate')).toBe(false)
  })

  it('back falls back to history.back() when the CDP history is unavailable', async () => {
    const calls: CdpCall[] = []
    const service = new BrowserAutomationService(deps(calls, {
      'Page.getNavigationHistory': () => { throw new Error('not supported') },
    }))
    const result = await service.manage({ action: 'back' })
    expect(result).toMatchObject({ action: 'back', via: 'history.back', url: 'https://example.com/after' })
    const evaluated = calls.filter(call => call.method === 'Runtime.evaluate')
    expect(evaluated[0]?.params.expression).toBe('history.back()')
  })

  it('cookies_get maps to Network.getCookies with bounded urls and returns values', async () => {
    const calls: CdpCall[] = []
    const service = new BrowserAutomationService(deps(calls, {
      'Network.getCookies': () => ({
        cookies: [
          { name: 'sid', value: 'v'.repeat(5000), domain: '.example.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', expires: 1 },
          { name: 'theme', value: 'dark', domain: '.example.com', path: '/' },
        ],
      }),
    }))
    const result = await service.manage({ action: 'cookies_get', urls: ['https://example.com/'] })
    expect(calls.find(call => call.method === 'Network.getCookies')?.params).toEqual({ urls: ['https://example.com/'] })
    expect(result.count).toBe(2)
    const cookies = result.cookies as Array<Record<string, unknown>>
    expect(cookies[0]).toMatchObject({ name: 'sid', domain: '.example.com', secure: true, httpOnly: true, sameSite: 'Lax' })
    expect(String(cookies[0]?.value)).toHaveLength(4096)
  })

  it('cookies_set maps every field to Network.setCookie and rejects bad sameSite or oversized values', async () => {
    const calls: CdpCall[] = []
    const service = new BrowserAutomationService(deps(calls))
    await service.manage({
      action: 'cookies_set', name: 'sid', value: 'abc', domain: '.example.com', path: '/',
      secure: true, httpOnly: true, sameSite: 'lax', expires: 1_800_000_000,
    })
    expect(calls.find(call => call.method === 'Network.setCookie')?.params).toEqual({
      name: 'sid', value: 'abc', domain: '.example.com', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', expires: 1_800_000_000,
    })
    await expect(service.manage({ action: 'cookies_set', name: 'sid', value: 'abc', sameSite: 'Sometimes' }))
      .rejects.toMatchObject({ code: 'BROWSER_COOKIE_INVALID' })
    await expect(service.manage({ action: 'cookies_set', name: 'sid', value: 'x'.repeat(4097) }))
      .rejects.toMatchObject({ code: 'BROWSER_COOKIE_INVALID' })
    expect(calls.filter(call => call.method === 'Network.setCookie')).toHaveLength(1)
  })

  it('cookies_clear clears all cookies or one url through the right Network method', async () => {
    const calls: CdpCall[] = []
    const service = new BrowserAutomationService(deps(calls))
    await service.manage({ action: 'cookies_clear' })
    await service.manage({ action: 'cookies_clear', url: 'https://example.com/app' })
    expect(calls.find(call => call.method === 'Network.clearBrowserCookies')?.params).toEqual({})
    expect(calls.find(call => call.method === 'Network.deleteCookies')?.params).toEqual({ url: 'https://example.com/app' })
  })

  it('cookies_export and cookies_import round-trip inside the export directory', async () => {
    const calls: CdpCall[] = []
    const service = new BrowserAutomationService(deps(calls, {
      'Network.getCookies': () => ({ cookies: [{ name: 'sid', value: 'abc', domain: '.example.com', path: '/', sameSite: 'Strict', expires: 5 }] }),
    }))
    const exported = await service.manage({ action: 'cookies_export', file: '../../evil' })
    const file = String(exported.path)
    expect(file.startsWith(join(dataDir, 'exports'))).toBe(true)
    expect(file.endsWith('evil.json')).toBe(true)
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ cookies: [{ name: 'sid', value: 'abc', domain: '.example.com' }] })
    calls.length = 0
    const imported = await service.manage({ action: 'cookies_import', file: 'evil.json' })
    expect(imported).toMatchObject({ imported: 1, rejected: 0, count: 1 })
    expect(calls.find(call => call.method === 'Network.setCookie')?.params).toMatchObject({ name: 'sid', value: 'abc', sameSite: 'Strict', expires: 5 })
  })

  it('cookies_import caps at 500 cookies and skips malformed entries', async () => {
    const calls: CdpCall[] = []
    const service = new BrowserAutomationService(deps(calls))
    const dir = join(dataDir, 'exports')
    await mkdir(dir, { recursive: true })
    const cookies = Array.from({ length: 520 }, (_item, index) => ({ name: `c${index}`, value: 'v', domain: '.example.com', path: '/' }))
    cookies.push({ name: '', value: 'v', domain: '.example.com', path: '/' } as never)
    await writeFile(join(dir, 'many.json'), JSON.stringify({ cookies }))
    const result = await service.manage({ action: 'cookies_import', file: 'many.json' })
    expect(result).toMatchObject({ count: 500, imported: 500, rejected: 0 })
    expect(calls.filter(call => call.method === 'Network.setCookie')).toHaveLength(500)
  })

  it('cookies_import reports a missing export file', async () => {
    const service = new BrowserAutomationService(deps([]))
    await expect(service.manage({ action: 'cookies_import', file: 'missing.json' }))
      .rejects.toMatchObject({ code: 'BROWSER_COOKIE_FILE_MISSING' })
  })
})

describe('file upload', () => {
  it('refuses a path outside the workspace and $DSH_HOME without touching CDP', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'awbotdsh-outside-'))
    temporaryDirectories.push(outside)
    const file = join(outside, 'secret.txt')
    await writeFile(file, 'secret')
    const calls: CdpCall[] = []
    const service = new BrowserAutomationService(deps(calls))
    await expect(service.act({ action: 'upload', selector: 'input[type=file]', files: [file] }))
      .rejects.toMatchObject({ code: 'BROWSER_UPLOAD_BLOCKED' })
    expect(calls).toHaveLength(0)
    await expect(service.act({ action: 'upload', selector: 'input[type=file]', files: [join(dataDir, 'missing.txt')] }))
      .rejects.toMatchObject({ code: 'BROWSER_UPLOAD_INVALID' })
  })

  it('accepts a file inside $DSH_HOME and passes the backend node id to DOM.setFileInputFiles', async () => {
    await mkdir(dataDir, { recursive: true })
    const file = join(dataDir, 'photo.png')
    await writeFile(file, 'png')
    const calls: CdpCall[] = []
    const service = new BrowserAutomationService(deps(calls, {
      'DOM.getDocument': () => ({ root: { nodeId: 7 } }),
      'DOM.querySelector': (params) => params.selector === 'input[type=file]' ? { nodeId: 42 } : { nodeId: 0 },
      'DOM.describeNode': () => ({ node: { backendNodeId: 9001 } }),
    }))
    const result = await service.act({ action: 'upload', selector: 'input[type=file]', files: [file] })
    expect(result).toMatchObject({ action: 'upload', files: 1 })
    expect(calls.find(call => call.method === 'DOM.querySelector')?.params).toEqual({ nodeId: 7, selector: 'input[type=file]' })
    expect(calls.find(call => call.method === 'DOM.setFileInputFiles')?.params).toEqual({ files: [file], backendNodeId: 9001 })
  })

  it('reports a selector that matches no element', async () => {
    await mkdir(dataDir, { recursive: true })
    const file = join(dataDir, 'photo.png')
    await writeFile(file, 'png')
    const service = new BrowserAutomationService(deps([], {
      'DOM.getDocument': () => ({ root: { nodeId: 7 } }),
      'DOM.querySelector': () => ({ nodeId: 0 }),
    }))
    await expect(service.act({ action: 'upload', selector: '#nope', files: [file] }))
      .rejects.toMatchObject({ code: 'BROWSER_SELECTOR_INVALID' })
  })
})
