import { cp, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { launchWebScaffold, type WebScaffold } from './scaffold.ts'
import { openSidebarPanel } from './support.ts'

const EXTENSIONS = [
  'ai-image', 'audio-studio', 'beat-context', 'image-edit', 'note', 'post-pack',
  'results', 'shot-split', 'shot', 'storyboard-grid', 'video-breakdown', 'white-model', 'smart-edit', 'research',
]

let scaffold: WebScaffold
let browser: Browser
let home = ''

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'dsh-extension-nodes-'))
  await cp(join(homedir(), '.dsh', 'awbotdsh-media', 'projects'), join(home, 'awbotdsh-media', 'projects'), { recursive: true }).catch(() => undefined)
  scaffold = await launchWebScaffold({
    harnessHome: home,
    developerTools: false,
    profile: {
      packages: [
        { dir: fileURLToPath(new URL('../../../packages/client/awbotdsh-api-link/', import.meta.url)), enabled: true },
        { dir: fileURLToPath(new URL('../../../packages/client/awbotdsh-media/', import.meta.url)), enabled: true },
      ],
    },
  })
  browser = await chromium.launch()
}, 120_000)

afterAll(async () => {
  try { await browser?.close() } finally {
    await scaffold?.close()
    if (home) await rm(home, { recursive: true, force: true }).catch(() => undefined)
  }
})

it('loads every manifest node and renders its body/config', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.addInitScript(() => { localStorage.setItem('awbotdsh.welcome.seen.v1', '1') })
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await openSidebarPanel(page, '创作')
    const frame = page.frameLocator('iframe[title="创作工作台"]')
    await frame.getByRole('heading', { name: '影视画布', exact: true }).waitFor({ timeout: 30_000 })
    await frame.locator('[data-act="open-canvas"]').click()
    await frame.locator('[data-act="open"]').first().click()
    await frame.locator('#cv-root').waitFor({ timeout: 30_000 })

    const dramaFrame = page.frames().find(candidate => candidate.url().includes('/drama'))
    if (!dramaFrame) throw new Error('drama frame not found')
    await dramaFrame.waitForFunction(
      () => (window as unknown as { DramaPanel: { NODE_DEFS: unknown[] } }).DramaPanel.NODE_DEFS.length >= 23,
      undefined,
      { timeout: 15_000 },
    )

    const meta = await dramaFrame.evaluate(() => {
      const DP = (window as unknown as { DramaPanel: {
        NODE_DEFS: Array<{ id: string }>
        NODE_EXTENSIONS: Record<string, unknown>
        state: { positions: Record<string, unknown>; selectedNode: string; detail: unknown }
        render(): void
        renderConfig(detail: unknown): void
      } }).DramaPanel
      DP.state.positions = {}
      DP.NODE_DEFS.forEach((def) => { DP.state.positions[def.id] = { x: 60, y: 60 } })
      DP.render()
      const fields: Record<string, number> = {}
      for (const id of ['ai-image', 'image-edit', 'shot']) {
        DP.state.selectedNode = id
        DP.renderConfig(DP.state.detail)
        fields[id] = document.querySelectorAll('#config-layer .dp-field').length
      }
      return {
        defs: DP.NODE_DEFS.map(def => def.id),
        extensions: Object.keys(DP.NODE_EXTENSIONS),
        fields,
      }
    })

    expect(meta.defs).toHaveLength(23)
    expect(meta.extensions.sort()).toEqual([...EXTENSIONS].sort())
    expect(meta.fields['ai-image']).toBeGreaterThan(0)
    expect(meta.fields['image-edit']).toBeGreaterThan(0)
    expect(meta.fields.shot).toBeGreaterThan(0)
    await page.waitForTimeout(800)
    expect(await frame.locator('.cv-node').count()).toBe(23)
    await frame.locator('#cv-root [data-act="toggle-add"]').first().click()
    expect(await frame.locator('.cv-add-item').count()).toBe(23)
    expect(errors).toEqual([])
  } finally {
    await page.close()
  }
}, 180_000)
