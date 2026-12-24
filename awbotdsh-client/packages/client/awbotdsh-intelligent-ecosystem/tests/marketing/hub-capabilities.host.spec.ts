// @vitest-environment jsdom
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const baseState = {
  features: [
    {
      id: 'creator-hub',
      name: '新媒体矩阵运营',
      description: '11 平台矩阵工作台。',
      status: 'ready',
      tags: ['矩阵'],
      group: 'acquisition',
    },
  ],
  settings: { parserSelection: null, modelBindings: {} },
  meta: {
    platforms: ['DeepSeek'],
    availablePlatforms: [],
    questionTypes: [],
    sentiments: [],
    citationGenres: [],
    gapTypes: [],
    pressLanguages: [],
    pressPricing: [],
    pressPlatforms: [],
    dataDir: '/tmp/awbotdsh-marketing',
  },
  projects: [],
  modelCatalog: { providers: [], defaultSelection: null },
  platformKey: { configured: false, masked: '' },
  serpKey: { configured: false, masked: '' },
}

function skillsState (capabilities: Array<Record<string, unknown>>) {
  return {
    skills: [],
    categories: [],
    outputFormats: [],
    reviewStatuses: [],
    publishStatuses: [],
    context: null,
    runs: [],
    artifacts: [],
    capabilities,
    loops: [],
  }
}

interface RecordedRequest {
  url: string
  method: string
  body: unknown
}

function json (data: unknown): { ok: boolean; status: number; json: () => Promise<unknown> } {
  return { ok: true, status: 200, json: async () => data }
}

async function flush (): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

const HUB_MODULES = [
  'hub-views-overview.js', 'hub-views-media.js', 'hub-views-accounts.js',
  'hub-views-hub.js', 'hub-views-growth.js',
  'hub-views-publish.js', 'hub-views-queue.js', 'hub-views-download.js', 'hub-views-risk.js',
  'hub-views-notify.js', 'hub-views-settings.js', 'hub-views-talent.js', 'hub-views-leads.js', 'hub-views-video-package.js', 'hub-views-production-plan.js', 'hub-views-local-geo.js', 'hub-views-drafts.js', 'hub-views-resource.js', 'hub-views-report.js', 'hub-leads-acq.js', 'hub-views-playbooks.js',
]

async function mountPanel (): Promise<void> {
  const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
    .find(candidate => existsSync(join(candidate, 'marketing-app.js')))
  if (!panelDir) throw new Error('panel directory not found for the marketing panel suite')
  const locales = await readFile(join(panelDir, 'marketing-locales.js'), 'utf8')
  Reflect.deleteProperty(window, '__AWBHUB__')
  const hubFiles = ['hub-core.js', ...HUB_MODULES, 'marketing-app.js']
  const hubScripts: string[] = []
  for (const name of hubFiles) hubScripts.push(await readFile(join(panelDir, name), 'utf8'))
  window.eval(locales)
  window.eval(hubScripts.join('\n;\n'))
  await flush()
}

async function openTool (name: string): Promise<void> {
  const back = Array.from(document.querySelectorAll('button')).find(button => button.textContent === '← 返回首页')
  if (back) {
    back.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
  }
  const card = Array.from(document.querySelectorAll('article.feature-card'))
    .find(node => node.querySelector('h3')?.textContent === name)
  if (!card) throw new Error(`tool card is missing: ${name}`)
  const open = card.querySelector('button')
  if (!open) throw new Error(`tool card action is missing: ${name}`)
  open.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flush()
}

async function openCapabilitiesNav (): Promise<void> {
  const button = Array.from(document.querySelectorAll('.hub-nav button'))
    .find(node => (node.textContent || '').indexOf('渠道连接') >= 0)
  if (!button) throw new Error('hub nav item is missing: 渠道连接')
  button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flush()
}

let requests: RecordedRequest[] = []
let capabilities: Array<Record<string, unknown>> = []

function stubMarketingFetch (): void {
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input)
    const method = (init && init.method) || 'GET'
    const body = init && typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    requests.push({ url, method, body })
    if (url.startsWith('/api/marketing/state')) return json(baseState)
    if (url.startsWith('/api/marketing/skills')) return json(skillsState(capabilities))
    if (url.startsWith('/api/marketing/capability/connect')) {
      const payload = (body || {}) as Record<string, unknown>
      const key = String(payload.key || '')
      const existing = capabilities.find(row => row.key === key)
      if (existing) {
        existing.name = payload.name
        existing.accountName = payload.accountName
        existing.connected = true
      } else {
        capabilities.push({
          key,
          name: String(payload.name || key),
          category: '',
          connected: true,
          accountName: String(payload.accountName || ''),
          connectedAt: '2026-12-18T00:00:00.000Z',
          lastSyncAt: '2026-12-18T00:00:00.000Z',
          note: String(payload.note || ''),
        })
      }
      return json(existing || capabilities[capabilities.length - 1])
    }
    if (url.startsWith('/api/marketing/capability/disconnect')) {
      const payload = (body || {}) as Record<string, unknown>
      const row = capabilities.find(item => item.key === payload.key)
      if (row) row.connected = false
      return json(row || {})
    }
    if (url.startsWith('/api/marketing/hub/overview')) return json({ online: 0, totalAccounts: 0, fans: 0, fansDelta: 0, published: 0, captured: 0, downloaded: 0, todayCaptured: 0, runningMonitors: 0, comments: 0, activeTasks: 0, unreadDm: 0, platforms: [] })
    if (url.startsWith('/api/marketing/hub/accounts')) return json({ accounts: [], groups: [], roles: [], platforms: {}, health: {} })
    if (url.startsWith('/api/marketing/hub')) return json({ items: [], total: 0, tasks: [], conversations: [], messages: [] })
    return json({ error: 'not found' })
  }))
}

beforeEach(() => {
  requests = []
  capabilities = []
  window.localStorage.clear()
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  const interval = window.setInterval
  window.setInterval = (() => 0) as never
  ;(window as Window & { __restoreInterval?: () => void }).__restoreInterval = () => { window.setInterval = interval }
  stubMarketingFetch()
})

afterEach(() => {
  ;(window as Window & { __restoreInterval?: () => void }).__restoreInterval?.()
  vi.unstubAllGlobals()
})

describe('hub capabilities view', () => {
  it('hides the channel connections card on the marketing home', async () => {
    await mountPanel()
    const homeCards = Array.from(document.querySelectorAll('article.feature-card h3')).map(node => node.textContent)
    expect(homeCards).not.toContain('渠道连接')
    expect(document.body.textContent).not.toContain('把营销渠道账号连接到本插件')
  }, 25_000)

  it('renders the capabilities nav item and view content', async () => {
    await mountPanel()
    await openTool('新媒体矩阵运营')
    expect(Array.from(document.querySelectorAll('.hub-nav button')).some(node => (node.textContent || '').indexOf('渠道连接') >= 0)).toBe(true)
    await openCapabilitiesNav()
    const viewText = document.querySelector('.hub-view')?.textContent ?? ''
    expect(viewText).toContain('把营销渠道账号连接到本插件')
    expect(viewText).toContain('连接渠道')
    expect(viewText).toContain('还没有连接任何渠道')
    expect(requests.some(item => item.url.startsWith('/api/marketing/skills'))).toBe(true)
  }, 25_000)

  it('connects a channel through the detail form form', async () => {
    await mountPanel()
    await openTool('新媒体矩阵运营')
    await openCapabilitiesNav()
    const connect = Array.from(document.querySelectorAll('.hub-view button')).find(node => node.textContent === '＋ 连接渠道')
    expect(connect).toBeTruthy()
    connect!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    const keyInput = document.querySelector('input[id^="field-key-"]') as HTMLInputElement | null
    const nameInput = document.querySelector('input[id^="field-name-"]') as HTMLInputElement | null
    const accountInput = document.querySelector('input[id^="field-accountName-"]') as HTMLInputElement | null
    const credentialInput = document.querySelector('input[id^="field-credential-"]') as HTMLInputElement | null
    expect(keyInput).toBeTruthy()
    expect(nameInput).toBeTruthy()
    expect(accountInput).toBeTruthy()
    expect(credentialInput?.getAttribute('type')).toBe('password')
    keyInput!.value = 'wechat'
    keyInput!.dispatchEvent(new Event('input', { bubbles: true }))
    nameInput!.value = '公众号渠道'
    nameInput!.dispatchEvent(new Event('input', { bubbles: true }))
    accountInput!.value = '品牌公众号'
    accountInput!.dispatchEvent(new Event('input', { bubbles: true }))
    const submit = Array.from(document.querySelectorAll('.panel button')).find(node => node.textContent === '保存')
    expect(submit).toBeTruthy()
    submit!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    const post = requests.find(item => item.url === '/api/marketing/capability/connect')
    expect(post).toBeTruthy()
    expect(post!.method).toBe('POST')
    expect(post!.body).toMatchObject({ key: 'wechat', name: '公众号渠道', accountName: '品牌公众号' })
    expect(document.getElementById('toast-root')?.textContent ?? '').toContain('已保存')
  }, 25_000)

  it('lists capabilities and confirms before disconnecting', async () => {
    capabilities = [
      { key: 'wechat', name: '公众号渠道', category: '', connected: true, accountName: '品牌公众号', connectedAt: '2026-12-17T00:00:00.000Z', lastSyncAt: '2026-12-17T08:00:00.000Z', note: '' },
      { key: 'douyin', name: '抖音渠道', category: '', connected: false, accountName: '品牌抖音', connectedAt: '2026-12-17T00:00:00.000Z', lastSyncAt: '', note: '' },
    ]
    await mountPanel()
    await openTool('新媒体矩阵运营')
    await openCapabilitiesNav()
    const rows = Array.from(document.querySelectorAll('.hub-view table tbody tr'))
    expect(rows).toHaveLength(2)
    expect(rows[0]?.textContent).toContain('公众号渠道')
    expect(rows[0]?.textContent).toContain('品牌公众号')
    expect(rows[0]?.textContent).toContain('已连接')
    expect(rows[1]?.textContent).toContain('抖音渠道')
    expect(rows[1]?.textContent).toContain('品牌抖音')
    expect(rows[1]?.textContent).toContain('未连接')
    // 只有已连接的行有「断开」按钮。
    const disconnectButtons = Array.from(document.querySelectorAll('.hub-view table button')).filter(node => node.textContent === '断开')
    expect(disconnectButtons).toHaveLength(1)
    disconnectButtons[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    const modal = document.querySelector('#modal-root .modal')
    expect(modal).toBeTruthy()
    expect(modal!.textContent).toContain('确认断开渠道「公众号渠道」')
    // 取消：不发起断开请求。
    const cancel = Array.from(document.querySelectorAll('#modal-root button')).find(node => node.textContent === '取消')
    expect(cancel).toBeTruthy()
    cancel!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(requests.some(item => item.url.includes('/capability/disconnect'))).toBe(false)
    expect(document.querySelector('#modal-root .modal')).toBeFalsy()
    // 再次点击并确认：发出断开请求。
    const again = Array.from(document.querySelectorAll('.hub-view table button')).find(node => node.textContent === '断开')
    expect(again).toBeTruthy()
    again!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    const confirm = Array.from(document.querySelectorAll('#modal-root button')).find(node => node.textContent === '断开')
    expect(confirm).toBeTruthy()
    confirm!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    const post = requests.find(item => item.url === '/api/marketing/capability/disconnect')
    expect(post).toBeTruthy()
    expect(post!.method).toBe('POST')
    expect(post!.body).toEqual({ key: 'wechat' })
    const afterRows = Array.from(document.querySelectorAll('.hub-view table tbody tr'))
    expect(afterRows[0]?.textContent).toContain('未连接')
  }, 25_000)
})
