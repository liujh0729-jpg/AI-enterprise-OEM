/** 1.8.4 regression: Settings → Account & balance must render the bound-platform card, never a blank page. */
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold } from './scaffold.ts'
import { ZH_BROWSER_LOCALE } from './support.ts'

it('renders the bound-platform card in Settings → 账号与余额 instead of a blank section', async () => {
  const scaffold = await launchWebScaffold({
    developerTools: false,
    profile: {
      packages: [{
        dir: fileURLToPath(new URL('../../../packages/client/awbotdsh-api-link/', import.meta.url)),
        enabled: true,
      }],
    },
  })
  onTestFinished(() => scaffold.close())
  // The desktop introduction reads this namespace; a finished introduction must not cover the workspace.
  await scaffold.ctx.settings.mutate('ui-settings-account', [
    { op: 'set', path: ['step'], value: 'done' },
    { op: 'set', path: ['completion'], value: 'completed' },
  ])
  // No Platform identity is stubbed: this keyless world stores no DeepSeek grant, so the account
  // stream reports `signed-out` and neither the profile/balance reads nor the notification poll run.
  // The section must render from the access grant alone, which is exactly what this page relies on.
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: ZH_BROWSER_LOCALE })
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  page.on('pageerror', (error) => { pageErrors.push(String(error)) })
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  // The OEM welcome onboarding owns the viewport on a blank session; its seen flag is a browser-local preference.
  await page.addInitScript(() => { localStorage.setItem('awbotdsh.welcome.seen.v1', '1') })
  await page.addInitScript(() => { Object.defineProperty(globalThis, 'dshDesktop', { value: { protocolVersion: 1 } }) })
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })

  // The account row replaces the built-in launcher: open settings through its menu.
  await page.getByRole('button', { name: '平台账户', exact: true }).click()
  await page.getByRole('menuitem', { name: '设置', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '设置', exact: true })
  await dialog.waitFor()
  await dialog.getByRole('button', { name: '账号与余额', exact: true }).click()
  const section = dialog.getByRole('region', { name: '账号与余额', exact: true })
  await section.waitFor()

  // The device-binding card and the phone card come from the api-link plugin's
  // `settings.account.top` contribution; an empty slot paints the blank page.
  await expect.poll(() => section.innerText(), { timeout: 15_000 }).toContain('设备绑定')
  const text = await section.innerText()
  expect(text.trim()).not.toBe('')
  expect(text).toContain('手机与主机')
  // The section's own empty state means no contributor rendered, which is the blank page under test.
  await expect.poll(() => section.locator('[data-account-empty]').count()).toBe(0)
  expect(pageErrors).toEqual([])
  expect(consoleErrors.filter(message => !/Failed to load resource|401|500/u.test(message))).toEqual([])
})
