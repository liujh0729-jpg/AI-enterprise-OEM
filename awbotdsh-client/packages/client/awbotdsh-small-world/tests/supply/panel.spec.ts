// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 面板是浏览器脚本，测试按浏览器方式装载同一份源码；vitest 的模块 URL 不是 file 协议，因此按工作目录定位。
const panelDir = [resolve(process.cwd(), 'panel/supply'), resolve(process.cwd(), 'packages/client/awbotdsh-small-world/panel/supply')]
  .find(candidate => existsSync(resolve(candidate, 'app.js')))
if (!panelDir) throw new Error('panel directory not found for the panel suite')
const localesSrc = readFileSync(resolve(panelDir, 'locales.js'), 'utf8')
const appSrc = readFileSync(resolve(panelDir, 'app.js'), 'utf8')

const KEY = `sk-${'d'.repeat(48)}`
const STATUS_UNSET = { configured: false, maskedKey: '', source: '', baseUrl: 'https://api.aiworkin.com' }
const STATUS_SET = { configured: true, maskedKey: 'sk-****dddd', source: 'file', baseUrl: 'https://api.aiworkin.com' }
const MARKET = { list: [{ id: 'listing-1', direction: 'DEMAND', title: '本地探店需求', description: '需要 3 位达人', province: '重庆市', city: '渝中区', status: 'ONLINE' }], total: 1, page: 1, pageSize: 12 }

let requests: Array<{ url: string; method: string; body: unknown }>

/** 面板统一 POST 到小世界路由：动作在正文 `supplyAction`，读接口的查询参数在 `query`。 */
function actionOf (item: { body: unknown }): string {
  const body = item.body as { supplyAction?: unknown } | undefined
  return typeof body?.supplyAction === 'string' ? body.supplyAction : ''
}

function stubPlatform (status: Record<string, unknown>): void {
  requests = []
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = input
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    const item = { url, method: init?.method ?? 'GET', body }
    requests.push(item)
    const action = actionOf(item)
    const payload = action === 'status' ? status
      : action === 'market' ? MARKET
        : action === 'categories' ? { items: [] }
          : action === 'conversations' ? { items: [{ conversationId: 'conv-1', listingTitle: '探店沟通' }] }
            : action === 'conversation' ? { conversationId: 'conv-1', messages: [{ senderName: '甲方', content: '你好' }] }
              : {}
    return { ok: true, status: 200, json: async () => ({ result: payload }) }
  })
}

async function boot (): Promise<void> {
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  Reflect.deleteProperty(window, 'SupplyLocales')
  // 间接 eval 把面板脚本按全局脚本执行，等同浏览器 <script>；分号隔开两个 IIFE。
  ;(0, eval)(`${localesSrc};\n${appSrc}`)
}

const appText = (): string => document.getElementById('app')?.textContent ?? ''
const toolCards = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.feature-card')]
const toolTitles = (): Array<string | null | undefined> => toolCards().map(node => node.querySelector('h3')?.textContent)
const openTool = (name: string): void => {
  const card = toolCards().find(node => node.querySelector('h3')?.textContent === name)
  if (!card) throw new Error(`tool card missing: ${name}`)
  card.click()
}
const backToTools = (): void => {
  const back = [...document.querySelectorAll('button')].find(node => node.textContent === '← 返回工具')
  if (!back) throw new Error('back button missing')
  back.click()
}
const openSettings = (): void => {
  const button = [...document.querySelectorAll<HTMLElement>('.topbar button')].find(node => node.textContent === '设置')
  if (!button) throw new Error('settings button missing')
  button.click()
}

beforeEach(() => {
  vi.unstubAllGlobals()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('supply panel', () => {
  it('blocks the workbench and points at the aggregate settings until the key exists', async () => {
    stubPlatform(STATUS_UNSET)
    await boot()
    await vi.waitFor(() => { expect(appText()).toContain('AIPDD') })
    expect(document.querySelector('input[type="password"]')).toBeNull()
    expect(appText()).toContain('API 聚合设置')
    expect(requests.filter(item => actionOf(item) === 'market')).toHaveLength(0)
    expect(appText()).not.toContain('本地探店需求')
  })

  it('only rechecks the shared key and never writes one from this panel', async () => {
    stubPlatform(STATUS_UNSET)
    await boot()
    await vi.waitFor(() => { expect(appText()).toContain('API 聚合设置') })
    const recheck = [...document.querySelectorAll('button')].find(node => node.textContent?.includes('重新检测'))
    if (!recheck) throw new Error('recheck button missing')
    recheck.click()
    await vi.waitFor(() => {
      expect(requests.filter(item => actionOf(item) === 'status').length).toBeGreaterThanOrEqual(2)
    })
    expect(requests.some(item => actionOf(item) !== 'status' && item.method === 'POST')).toBe(false)
    expect(requests.every(item => !item.url.startsWith('http'))).toBe(true)
  })

  it('renders the workbench without waiting for the slow category lookup and shows its loading state', async () => {
    let releaseCategories: (() => void) | undefined
    requests = []
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = input
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      const item = { url, method: init?.method ?? 'GET', body }
      requests.push(item)
      const payload = actionOf(item) === 'status' ? STATUS_SET : MARKET
      if (actionOf(item) === 'categories') {
        return new Promise((resolve) => {
          releaseCategories = () => { resolve({ ok: true, status: 200, json: async () => ({ result: { items: [] } }) }) }
        })
      }
      return { ok: true, status: 200, json: async () => ({ result: payload }) }
    })
    await boot()
    await vi.waitFor(() => { expect(toolCards().length).toBe(4) })
    expect(requests.some(item => actionOf(item) === 'categories')).toBe(false)
    openTool('市场')
    await vi.waitFor(() => { expect(appText()).toContain('本地探店需求') })
    expect(requests.some(item => actionOf(item) === 'categories' && item.body && (item.body as { query?: Record<string, string> }).query?.direction === 'SUPPLY')).toBe(true)
    const loadingOptions = [...document.querySelectorAll('select option')].filter(option => option.textContent === '加载中…')
    expect(loadingOptions.length).toBeGreaterThan(0)
    releaseCategories?.()
  })

  it('renders tool cards once the key is configured and keeps it masked', async () => {
    stubPlatform(STATUS_SET)
    await boot()
    await vi.waitFor(() => { expect(toolCards().length).toBe(4) })
    expect(appText()).not.toContain(KEY)
    expect(toolTitles()).toEqual(['市场', '我的需求', '我的服务', '会话'])
    expect(requests.filter(item => item.url.includes('/market'))).toHaveLength(0)
    openTool('市场')
    await vi.waitFor(() => { expect(appText()).toContain('本地探店需求') })
    expect((requests.find(item => actionOf(item) === 'market')?.body as { query?: Record<string, string> } | undefined)?.query?.direction).toBe('SUPPLY')
    backToTools()
    await vi.waitFor(() => { expect(toolCards().length).toBe(4) })
    openSettings()
    await vi.waitFor(() => { expect(appText()).toContain('sk-****dddd') })
    expect(appText()).toContain('API 聚合设置')
    expect(appText()).not.toContain(KEY)
    expect(appText()).toContain('https://www.aipdd.work')
    expect(appText()).toContain('https://www.aiworkin.com')
    expect(appText()).not.toContain('https://api.aiworkin.com')
  })

  it('styles the conversation reply box as a full-width form field', async () => {
    stubPlatform(STATUS_SET)
    await boot()
    await vi.waitFor(() => { expect(toolCards().length).toBe(4) })
    openTool('会话')
    await vi.waitFor(() => { expect(appText()).toContain('探店沟通') })
    const view = [...document.querySelectorAll('button')].find(node => node.textContent === '查看')
    if (!view) throw new Error('view button missing')
    view.click()
    await vi.waitFor(() => { expect(document.querySelector('.modal textarea.reply-area')).not.toBeNull() })
  })
})

describe('public market resilience', () => {
  it('filters by the level-1 category key returned by the REST category fallback', async () => {
    requests = []
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = input
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      const item = { url, method: init?.method ?? 'GET', body }
      requests.push(item)
      const payload = actionOf(item) === 'status' ? STATUS_SET
        : actionOf(item) === 'market' ? MARKET
          : actionOf(item) === 'categories' ? {
            categories: [{ id: 'cat-1', key: 'influencer_distribution', name: '找达人 / 找分销', nameEn: 'Influencer & Distribution', children: [{ id: 'cat-2', key: 'influencer_distribution.store_visits', name: '达人探店', nameEn: 'Store Visits', level: 2, children: [] }] }],
          }
            : {}
      return { ok: true, status: 200, json: async () => ({ result: payload }) }
    })
    await boot()
    await vi.waitFor(() => { expect(toolCards().length).toBe(4) })
    openTool('市场')
    await vi.waitFor(() => { expect(appText()).toContain('本地探店需求') })
    await vi.waitFor(() => {
      const selects = [...document.querySelectorAll('select')]
      const category = selects.find(select => [...select.options].some(option => option.value === 'influencer_distribution'))
      expect(category).toBeDefined()
    })
    const selects = [...document.querySelectorAll('select')]
    const category = selects.find(select => [...select.options].some(option => option.value === 'influencer_distribution'))!
    expect([...category.options].find(option => option.value === 'influencer_distribution')?.textContent).toBe('找达人 / 找分销')
    category.value = 'influencer_distribution'
    const search = [...document.querySelectorAll('button')].find(node => node.textContent === '搜索')!
    search.click()
    await vi.waitFor(() => {
      expect(requests.some(item => actionOf(item) === 'market' && item.body && (item.body as { query?: Record<string, string> }).query?.category === 'influencer_distribution')).toBe(true)
    })
  })

  it('explains an upstream supply-pool 503 and switches to the demand pool in one click', async () => {
    requests = []
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = input
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      const item = { url, method: init?.method ?? 'GET', body }
      requests.push(item)
      if (actionOf(item) === 'status') return { ok: true, status: 200, json: async () => ({ result: STATUS_SET }) }
      if (actionOf(item) === 'categories') return { ok: true, status: 200, json: async () => ({ result: { categories: [] } }) }
      if (actionOf(item) === 'market' && (body as { query?: Record<string, string> } | undefined)?.query?.direction === 'DEMAND') return { ok: true, status: 200, json: async () => ({ result: MARKET }) }
      if (actionOf(item) === 'market') {
        return {
          ok: false,
          status: 503,
          json: async () => ({ code: 'AIWORKIN_UNAVAILABLE', error: 'AIworkin 服务暂时不可用（上游 HTTP 503）。公开服务池的大范围查询目前在平台侧失败：先填写关键词、地区或类目再搜索，或切换到需求池；稍后重试。' }),
        }
      }
      return { ok: true, status: 200, json: async () => ({ result: {} }) }
    })
    await boot()
    await vi.waitFor(() => { expect(toolCards().length).toBe(4) })
    openTool('市场')
    await vi.waitFor(() => {
      expect([...document.querySelectorAll('button')].some(node => node.textContent === '改看需求池')).toBe(true)
    })
    expect(appText()).toContain('上游 HTTP 503')
    const switchButton = [...document.querySelectorAll('button')].find(node => node.textContent === '改看需求池')!
    switchButton.click()
    await vi.waitFor(() => { expect(appText()).toContain('本地探店需求') })
    expect(requests.some(item => actionOf(item) === 'market' && (item.body as { query?: Record<string, string> } | undefined)?.query?.direction === 'DEMAND')).toBe(true)
  })
})

describe('plugin appearance', () => {
  it('switches light/dark from settings and persists through the host route', async () => {
    requests = []
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = input
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      const item = { url, method: init?.method ?? 'GET', body }
      requests.push(item)
      const payload = actionOf(item) === 'status' ? { ...STATUS_SET, appearance: 'light' }
        : actionOf(item) === 'appearance' ? { appearance: 'dark' }
          : actionOf(item) === 'categories' ? { categories: [] }
            : {}
      return { ok: true, status: 200, json: async () => ({ result: payload }) }
    })
    await boot()
    await vi.waitFor(() => { expect(toolCards().length).toBe(4) })
    const settingsButton = [...document.querySelectorAll('button')].find(node => node.textContent === '设置')!
    settingsButton.click()
    await vi.waitFor(() => { expect(document.documentElement.dataset.theme).toBe('light') })
    const select = [...document.querySelectorAll('select')].find(node => [...node.options].some(option => option.value === 'follow'))!
    expect(select.value).toBe('light')
    select.value = 'dark'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => {
      expect(requests.some(item => actionOf(item) === 'appearance' && item.method === 'POST')).toBe(true)
    })
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(requests.find(item => actionOf(item) === 'appearance')?.body).toMatchObject({ value: 'dark' })
  })
})
