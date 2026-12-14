import { fileURLToPath } from 'node:url'
import { FiberState } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tools'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { ZH_BROWSER_LOCALE } from './support.ts'

const READY = {
  result: {
    ok: true,
    dependency: { state: 'ready' },
    player: { name: '守界人', realm: '未名洞府', spirit: 3, stones: 0 },
    day: { day: 12, season: '春', phase: '晨', weather: '灵潮', omen: '宜探索', actionsUsed: 1, recap: '今日洞府安静。' },
    characters: [{ id: 'char_qingluo', name: '青萝', mood: '平静' }],
    activeExpedition: null,
    ai: { calls: 2, tokens: 320 },
  },
}

const BLOCKED = {
  result: {
    ok: false,
    dependency: {
      state: 'blocked',
      problem: { code: 'ECOSYSTEM_REQUIRED', message: '秘境奇遇依赖智慧生态：请先安装并启用 awbotdsh-intelligent-ecosystem', missing: ['awbotdshP2P'], minVersion: 1 },
    },
  },
}

async function mockStatus(page: Page, body: unknown): Promise<void> {
  await page.route('**/api/awbotdsh/secret-realm', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body),
  }))
}

async function closeScaffold(scaffold: WebScaffold): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await scaffold.close()
      return
    } catch (error) {
      if (attempt === 3) throw error
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
}

describe('web e2e: AWBotDSH secret realm', () => {
  let scaffold: WebScaffold
  let browser: Browser

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      developerTools: false,
      profile: {
        packages: [
          {
            dir: fileURLToPath(new URL('./fixtures/secret-realm-ecosystem/', import.meta.url)),
            enabled: true,
          },
          {
            dir: fileURLToPath(new URL('../../../packages/client/awbotdsh-secret-realm/', import.meta.url)),
            enabled: true,
          },
        ],
      },
    })
    browser = await chromium.launch()
  }, 120_000)

  afterAll(async () => {
    try {
      const world = scaffold?.ctx.get('awbotdshWorld') as { shutdown?: () => Promise<void> } | undefined
      await world?.shutdown?.().catch(() => undefined)
      const realm = scaffold?.ctx.get('awbotdshSecretRealm') as { dispose?: () => void } | undefined
      realm?.dispose?.()
      await browser?.close()
    } finally {
      if (scaffold) await closeScaffold(scaffold)
    }
  })

  it('activates the plugin and exposes realm tools', () => {
    const entry = [...scaffold.ctx.loader.entries()].find(candidate => candidate.options.id === 'awbotdsh-secret-realm')
    expect(entry, [...scaffold.ctx.loader.entries()].map(candidate => candidate.options.id).join(', ')).toBeDefined()
    expect(entry?.fiber?.state).toBe(FiberState.ACTIVE)
    const agent = scaffold.ctx.agents.list()[0]!
    expect(scaffold.ctx.tools.getAll(agent).map(tool => tool.name)).toEqual(expect.arrayContaining([
      'awbotdsh_realm_status', 'awbotdsh_realm_next_day', 'awbotdsh_realm_start_expedition', 'awbotdsh_realm_choose',
    ]))
  })

  it('renders the realm panel with ready state', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      await mockStatus(page, READY)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      await page.getByRole('button', { name: '秘境奇遇', exact: true }).click()
      await page.getByRole('heading', { name: '秘境奇遇', exact: true }).waitFor({ timeout: 30_000 })
      await page.getByRole('heading', { name: '守界人', exact: true }).waitFor()
      await page.locator('span').filter({ hasText: '青萝' }).first().waitFor()
      await page.getByText(/灵力：2 次 \/ 320 tokens/u).waitFor()
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 90_000)

  it('switches between home, expedition, social, co-op, and settings tabs', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      await mockStatus(page, READY)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      await page.getByRole('button', { name: '秘境奇遇', exact: true }).click()
      await page.getByRole('tab', { name: '洞府', exact: true }).waitFor()
      for (const [tab, heading] of [['秘境', '秘境'], ['江湖', '江湖往来'], ['组队', '组队秘境'], ['设置', '数据迁移']] as const) {
        await page.getByRole('tab', { name: tab, exact: true }).click()
        await page.getByRole('heading', { name: heading, exact: true }).waitFor()
      }
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 90_000)

  it('shows the blocked state without the ecosystem contract', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      await mockStatus(page, BLOCKED)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      await page.getByRole('button', { name: '秘境奇遇', exact: true }).click()
      await page.getByText('秘境奇遇需要智慧生态才能运转。', { exact: true }).waitFor({ timeout: 30_000 })
      await page.getByText(/缺少：awbotdshP2P/u).waitFor()
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 90_000)
})
