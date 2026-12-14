// 回归：api-link 插件在真实 Web scaffold 里要渲染出「我的任务 / My tasks」侧栏入口，点击后打开任务面板。
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

it('shows the My Tasks sidebar entry from the api-link plugin', async () => {
  const scaffold = await launchWebScaffold({
    developerTools: false,
    profile: {
      packages: [
        { dir: fileURLToPath(new URL('../../../packages/client/awbotdsh-api-link/', import.meta.url)), enabled: true },
      ],
    },
  })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  // 首次引导遮罩铺满整屏并拦截指针事件，它只遮住侧栏入口，与本用例的可见性与点击无关。
  await page.addInitScript(() => { localStorage.setItem('awbotdsh.welcome.seen.v1', '1') })
  await page.goto(scaffold.authenticatedUrl)
  const entry = page.getByRole('button', { name: 'My tasks', exact: true })
  await entry.first().waitFor({ state: 'visible', timeout: 30_000 })
  expect(await entry.count()).toBeGreaterThan(0)
  await entry.first().click()
  // 点击侧栏入口后打开的是 main 槽位的任务面板，标题与入口同名。
  const heading = page.getByRole('heading', { name: 'My tasks', exact: true })
  await heading.first().waitFor({ state: 'visible', timeout: 15_000 })
  expect(await heading.first().isVisible()).toBe(true)
}, 180_000)
