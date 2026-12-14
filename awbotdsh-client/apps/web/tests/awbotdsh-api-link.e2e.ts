import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, onTestFinished } from 'vitest'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { saveFailureShot, ZH_BROWSER_LOCALE } from './support.ts'

describe('web e2e: AWBotDSH api-link plugin', () => {
  let scaffold: WebScaffold

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      developerTools: false,
      profile: {
        packages: [
          { dir: fileURLToPath(new URL('../../../packages/client/awbotdsh-api-link/', import.meta.url)), enabled: true },
          { dir: fileURLToPath(new URL('../../../packages/client/awbotdsh-media/', import.meta.url)), enabled: true },
        ],
      },
    })
  }, 120_000)

  afterAll(async () => {
    await scaffold?.close()
  })

  it('reads state, connects models into llm-pi-ai, then disconnects', async () => {
    const stateRes = await scaffold.hostFetch('/api/platform/link/env/ollama')
    expect(stateRes.status).toBe(200)
    const state = await stateRes.json() as { installed?: boolean; baseUrl?: string; connected?: string[] }
    expect(typeof state.installed).toBe('boolean')
    expect(state.baseUrl).toBe('http://127.0.0.1:11434/v1')

    const connectRes = await scaffold.hostFetch('/api/platform/link/env/ollama/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ models: ['qwen2.5:7b', 'bad name'] }),
    })
    expect(connectRes.status).toBe(200)
    const connected = await connectRes.json() as { ok?: boolean; state?: { connected?: string[] } }
    expect(connected.ok).toBe(true)
    expect(connected.state?.connected).toEqual(['qwen2.5:7b'])

    const settings = scaffold.ctx.settings?.describe().find(row => row.ns === 'llm-pi-ai')
    const serialized = JSON.stringify(settings?.value ?? settings)
    expect(serialized).toContain('ollama-local')
    expect(serialized).toContain('http://127.0.0.1:11434/v1')

    const disconnectRes = await scaffold.hostFetch('/api/platform/link/env/ollama/disconnect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    expect(disconnectRes.status).toBe(200)
    const after = scaffold.ctx.settings?.describe().find(row => row.ns === 'llm-pi-ai')
    expect(JSON.stringify(after?.value ?? after)).not.toContain('ollama-local')
  }, 120_000)

  it('writes media API settings into the merged entry namespace', async () => {
    const statusRes = await scaffold.hostFetch('/api/platform/media-api/status')
    expect(statusRes.status).toBe(200)
    // status 报的是通道偏好 preference（旧名 billing 已随接口能力改名），设置写入仍用 billing 键。
    const status = await statusRes.json() as { preference?: string; enabled?: boolean }
    expect(['auto', 'points', 'awcoin']).toContain(status.preference)

    const saveRes = await scaffold.hostFetch('/api/platform/media-api/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'billing', value: 'points' }),
    })
    expect(saveRes.status).toBe(200)
    const saved = await saveRes.json() as { billing?: string }
    expect(saved.billing).toBe('points')

    const entry = scaffold.ctx.settings?.describe().find(row => row.ns === 'awbotdsh-api-link')
    expect(JSON.stringify(entry?.value ?? entry)).toContain('"billing":"points"')

    const badRes = await scaffold.hostFetch('/api/platform/media-api/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'channel', value: 'points' }),
    })
    expect(badRes.status).toBe(400)
  }, 60_000)

  it('manages the Volcengine MediaKit key from drama settings', async () => {
    const saveRes = await scaffold.hostFetch('/api/drama/saveMediaKit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'volc_test_12345678' }),
    })
    expect(saveRes.status).toBe(200)
    const saved = await saveRes.json() as { mediakit?: { configured?: boolean; masked?: string } }
    expect(saved.mediakit?.configured).toBe(true)
    expect(saved.mediakit?.masked).toBeTruthy()
    expect(JSON.stringify(saved)).not.toContain('volc_test_12345678')

    const stateRes = await scaffold.hostFetch('/api/drama/state')
    expect(stateRes.status).toBe(200)
    const state = await stateRes.json() as { mediakit?: { configured?: boolean } }
    expect(state.mediakit?.configured).toBe(true)

    const clearRes = await scaffold.hostFetch('/api/drama/clearMediaKit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    expect(clearRes.status).toBe(200)
    const cleared = await clearRes.json() as { mediakit?: { configured?: boolean } }
    expect(cleared.mediakit?.configured).toBe(false)
  }, 60_000)

  // 回归：设置里的「设备绑定」入口不依赖 DeepSeek 登录。
  // 账号页只承载 settings.account.top 的设备绑定卡片，分区随 account/watch 访问权注册，
  // 因此未登录 DeepSeek 的新装也能从设置进入并看到绑定状态。
  it('shows the device-binding card in Settings → Account before any DeepSeek sign-in, without page errors', async () => {
    const browser = await chromium.launch()
    onTestFinished(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    // 首次引导已看过的回访状态：它只是遮住设置入口，与本用例的可见性断言无关。
    await page.addInitScript(() => { localStorage.setItem('awbotdsh.welcome.seen.v1', '1') })
    const consoleTripwire = watchConsole(page)
    onTestFailed(() => saveFailureShot(page, 'web-e2e-api-link-device-binding'))
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    // 左下角是 api-link 的平台账户行（priority -1 覆盖内核账号菜单）。
    await page.getByRole('button', { name: '平台账户', exact: true }).click()
    await page.getByRole('menuitem', { name: '设置', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '设置', exact: true })
    await dialog.getByRole('button', { name: '账号与余额', exact: true }).click()
    const section = dialog.getByRole('region', { name: '账号与余额', exact: true })
    await section.waitFor()
    // 卡片标题可见，并给出明确状态（未配对时「尚未绑定」，已配对时「当前：…」）。
    await expect.poll(() => section.innerText(), { timeout: 30_000 }).toContain('设备绑定')
    await expect.poll(() => section.innerText(), { timeout: 30_000 }).toMatch(/尚未绑定|当前：/)
    expect(await section.innerText()).not.toContain('已登录 DeepSeek')
    expect(consoleTripwire.pageErrors).toEqual([])
  }, 120_000)
})
