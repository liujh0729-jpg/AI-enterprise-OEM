import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { openSidebarPanel, ZH_BROWSER_LOCALE } from './support.ts'

const DRAMA = fileURLToPath(new URL('../../../packages/client/awbotdsh-media/package.json', import.meta.url))

it('serves the audio/video panel without the optional AIPDD media plugin', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'drama-panel-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const scaffold = await launchWebScaffold({ extraInstallAnchors: [DRAMA] })
  onTestFinished(async () => {
    await scaffold.close()
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(home, { recursive: true, force: true })
  })
  // ctx.loader 的类型增强只在 tsconfig.host.json 的宿主程序里加载，本文件不在该程序内，tsgolint 解析不到 loader 服务：
  // 这是真正的宿主服务无类型边界，就地收窄，不改断言语义。
  const ctx = scaffold.ctx as unknown as { loader: { create(options: { name: string }): Promise<unknown> } }
  await ctx.loader.create({ name: '@aipdd/dsh-awbotdsh-media' })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: ZH_BROWSER_LOCALE })
  const browserConsole = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await openSidebarPanel(page, '创作')
  const frame = page.frameLocator('iframe[title="创作工作台"]')
  await frame.getByRole('heading', { name: '创作', exact: true }).waitFor()
  await expect.poll(() => frame.getByRole('button', { name: '打开', exact: true }).count(), { timeout: 15_000 }).toBeGreaterThan(0)
  expect(browserConsole.pageErrors).toEqual([])
}, 120_000)
