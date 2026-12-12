/**
 * 智慧分析「共享大数据」入网按钮的端到端回归。
 *
 * 面板的写入动作必须走 POST：不带 body 时旧实现退化成 GET，
 * `POST /api/intelligent-work/bigdata/join` 是唯一入口，GET 会 404，界面看起来“点了没反应”。
 * 这里真实点一次入网，并核对宿主状态里的 enabled 已置位。
 * 没有 IPv6 的环境会在点按钮前跳过（入网前置条件不满足）。
 */
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'

describe('web e2e: AWBotDSH insight shared big data', () => {
  let scaffold: WebScaffold
  let browser: Browser

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      developerTools: false,
      profile: {
        packages: [
          { dir: fileURLToPath(new URL('../../../packages/client/awbotdsh-api-link/', import.meta.url)), enabled: true },
          { dir: fileURLToPath(new URL('../../../packages/client/awbotdsh-intelligent-work/', import.meta.url)), enabled: true },
        ],
      },
    })
    browser = await chromium.launch()
  }, 120_000)

  afterAll(async () => {
    try { await browser?.close() } finally { await scaffold?.close() }
  })

  it('joins from the big-data panel with a POST', async () => {
    const gateResponse = await scaffold.hostFetch('/api/platform/link/env/ipv6-gate')
    const gate = await gateResponse.json().catch(() => null) as { ready?: boolean } | null
    if (gate?.ready === false) {
      console.log('skip: IPv6 is not ready on this host; join is gated')
      return
    }
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN' })
    const tripwire = watchConsole(page)
    try {
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      const origin = new URL(scaffold.authenticatedUrl).origin
      await page.goto(`${origin}/intelligent-work`, { waitUntil: 'load' })
      const card = page.locator('.feature-card', { hasText: 'BIG DATA' })
      await card.waitFor({ timeout: 30_000 })
      await card.getByRole('button').click()
      const join = page.getByRole('button', { name: '入网并开始运营', exact: true })
      await join.waitFor({ timeout: 30_000 })
      await expect.poll(() => join.isEnabled(), { timeout: 10_000 }).toBe(true)
      await join.click()
      await expect.poll(async () => {
        const state = await scaffold.hostFetch('/api/intelligent-work/bigdata/state').then(response => response.json()) as { enabled?: boolean }
        return state.enabled === true
      }, { timeout: 20_000 }).toBe(true)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 120_000)
})
