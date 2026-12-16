import { fileURLToPath } from 'node:url'
import { FiberState } from '@deepseek-ai/cordis'
// 类型增强：ctx.aipddMedia 由 api-link 入口声明；本测试按目录加载插件，不经过任何导入链。
import type {} from '@aipdd/dsh-awbotdsh-api-link'
import type {} from '@deepseek-ai/dsh-tools'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { ZH_BROWSER_LOCALE } from './support.ts'

// 本机已集成的 Chromium 内核在仓库外；指定路径时复用它，不复制进源码仓库。
const executablePath = process.env.DSH_PLAYWRIGHT_EXECUTABLE_PATH

const DRAMA_TOOLS = [
  'drama_check', 'drama_projects', 'drama_ingest', 'drama_episodes', 'drama_script',
  'drama_media', 'drama_run', 'drama_models', 'drama_cancel',
]

// window.DramaPanel 只在浏览器里存在，是本测试真正的无类型边界：按 evaluate 回调实际读写的字段就地收窄，不改断言语义。
interface DramaReference { url?: string }
interface DramaPanelState {
  currentId?: string
  view?: string
  configs?: { video?: { video?: { references?: DramaReference[] } } }
}
interface DramaPanelGlobal {
  state: DramaPanelState
  refresh(): Promise<void>
}

describe('web e2e: AWBotDSH drama integration', () => {
  let scaffold: WebScaffold
  let browser: Browser

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      developerTools: false,
      profile: {
        packages: [
          {
            dir: fileURLToPath(new URL('../../../packages/client/awbotdsh-api-link/', import.meta.url)),
            enabled: true,
          },
          {
            dir: fileURLToPath(new URL('../../../packages/client/awbotdsh-media/', import.meta.url)),
            enabled: true,
          },
        ],
      },
    })
    browser = await chromium.launch(executablePath === undefined ? {} : { executablePath })
  }, 120_000)

  afterAll(async () => {
    try { await browser?.close() } finally { await scaffold?.close() }
  })

  it('activates the Host plugin and exposes drama tools to the real Agent registry', () => {
    const entry = [...scaffold.ctx.loader.entries()].find(candidate => candidate.options.id === 'awbotdsh-media')
    expect(entry, [...scaffold.ctx.loader.entries()].map(candidate => candidate.options.id).join(', ')).toBeDefined()
    expect(entry?.fiber?.state).toBe(FiberState.ACTIVE)
    expect(scaffold.ctx.aipddMedia.api.AIPDD_KEY_REF).toBe('AIPDD_API_KEY')
    const agent = scaffold.ctx.agents.list()[0]!
    expect(scaffold.ctx.tools.getAll(agent).map(tool => tool.name)).toEqual(expect.arrayContaining(DRAMA_TOOLS))
  })

  it.each([
    { locale: 'zh', browserLocale: ZH_BROWSER_LOCALE, sidebar: '创作', settings: '设置', appSettings: '应用基础设置', title: '创作', panelTitle: '创作工作台', heading: '影视画布' },
    { locale: 'en', browserLocale: 'en-US', sidebar: 'Create', settings: 'Settings', appSettings: 'App basic settings', title: 'Create', panelTitle: 'Create workspace', heading: 'Canvas' },
  ] as const)('renders the workspace and settings frame in $locale', async ({ locale, browserLocale, sidebar, settings, appSettings, panelTitle, heading }) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: browserLocale })
    await page.addInitScript(() => { localStorage.setItem('awbotdsh.welcome.seen.v1', '1') })
    const tripwire = watchConsole(page)
    try {
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
      await page.getByRole('button', { name: sidebar, exact: true }).click()
      const workspace = page.frameLocator(`iframe[title="${panelTitle}"]`)
      await workspace.getByRole('heading', { name: heading, exact: true }).waitFor({ timeout: 30_000 })
      await expectFrameLocale(workspace, locale)

      // api-link 把左下角账户行换成「平台账户」菜单，设置入口文案随之改变。
      const accountTrigger = page.getByRole('button', {
        name: locale === 'zh' ? '平台账户' : 'Platform account', exact: true, includeHidden: true,
      })
      await accountTrigger.waitFor({ state: 'attached', timeout: 30_000 })
      await accountTrigger.click()
      await page.getByRole('menuitem', { name: settings, exact: true }).click()
      const dialog = page.getByRole('dialog', { name: settings, exact: true })
      await dialog.getByRole('button', { name: appSettings, exact: true }).click()
      await dialog.locator('[data-app-id="awbotdsh-media"]').click()
      const frame = page.frameLocator(`iframe[title="${locale === 'zh' ? '创作设置' : 'Create settings'}"]`)
      await frame.getByRole('heading', { name: locale === 'zh' ? '影视生产设置' : 'Film production settings', exact: true }).waitFor({ timeout: 30_000 })
      // 模型分类设置：10 类 tab 全部在，且不预选默认（空目录时列表为空而不是空白页）。
      await frame.locator('.settings-nav button[data-section="models"]').click()
      await frame.locator('.model-tabs').waitFor()
      const modelTabs = frame.locator('.model-tabs button')
      await expect.poll(() => modelTabs.count()).toBe(10)
      expect((await modelTabs.allInnerTexts()).map(label => label.replace(' ✓', ''))).toEqual(
        locale === 'zh'
          ? ['图片', '视频', '音频', '音乐', '文本', '视觉理解', '分镜修复', '向量（Embedding）', '超清', '其它']
          : ['Image', 'Video', 'Audio', 'Music', 'Text', 'Vision', 'Plan repair', 'Embedding', 'Super resolution', 'Other'],
      )
      await frame.locator('.model-list .hint, .model-list .empty, .model-list .model-row').first().waitFor()
      expect(await frame.locator('.model-tabs button.active').innerText()).toBe(locale === 'zh' ? '图片' : 'Image')
      // 设置改成左目录 + 右内容后，数字资产需要从目录切过去；对象存储表单已从资产区移除。
      await frame.locator('.settings-nav button', { hasText: locale === 'zh' ? '数字资产' : 'Digital assets' }).click()
      await frame.locator('#set-asset-ipv6').waitFor()
      await expectFrameLocale(frame, locale)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 90_000)

  it('shows node parameters when a canvas node is clicked', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      const origin = new URL(scaffold.authenticatedUrl).origin
      await page.goto(`${origin}/drama`, { waitUntil: 'load' })
      await page.locator('#app').waitFor({ timeout: 30_000 })
      await page.waitForFunction(
        () => typeof (window as unknown as { DramaPanel?: { refresh?: unknown } }).DramaPanel?.refresh === 'function',
        undefined,
        { timeout: 30_000 },
      )
      await page.evaluate(async () => {
        const DP = (window as unknown as { DramaPanel: DramaPanelGlobal }).DramaPanel
        const created = await fetch('/api/drama/create', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'canvas config probe' }),
        }).then(response => response.json()) as { project?: { id?: string }; error?: string }
        if (!created.project?.id) throw new Error(`create failed: ${String(created.error)}`)
        DP.state.currentId = created.project.id
        DP.state.view = 'project'
        await DP.refresh()
      })
      await page.locator('#cv-root').waitFor({ timeout: 30_000 })
      // 新项目打开是空画布，先从「添加节点」把视频节点放进来再点它。
      expect(await page.locator('.cv-node').count()).toBe(0)
      await page.locator('#cv-root [data-act="toggle-add"]').first().click()
      await page.locator('.cv-add [data-act="add-node"][data-node="video"]').click()
      await page.locator('[data-node="video"] .cv-node-head').click()
      await page.locator('#config-layer.is-on').waitFor({ timeout: 5_000 })
      // 视频节点的参数就是这 6 项（顺序即面板展示顺序），不多不少。
      const fieldKeys = await page.locator('#config-layer .dp-field').evaluateAll(fields =>
        fields.map(field => Array.from(field.classList).filter(name => name.startsWith('dp-field-')).join(' ')),
      )
      expect(fieldKeys).toEqual([
        'dp-field-prompt',
        'dp-field-videoModel',
        'dp-field-resolution',
        'dp-field-superResolution',
        'dp-field-ratio',
        'dp-field-durationSec',
      ])
      expect(await page.locator('#config-layer .dp-prompt-input').count()).toBe(1)
      const placement = await page.evaluate(() => {
        const node = document.querySelector('[data-node="video"]')!.getBoundingClientRect()
        const panel = document.querySelector('#config-layer')!.getBoundingClientRect()
        return {
          below: panel.top >= node.bottom,
          centered: Math.abs((panel.left + panel.width / 2) - (node.left + node.width / 2)) < 1,
          inWorld: Boolean(document.querySelector('#cv-world')?.contains(document.querySelector('#config-layer'))),
        }
      })
      expect(placement).toEqual({ below: true, centered: true, inWorld: true })
      await page.evaluate(async (publicBaseUrl) => {
        await fetch('/api/drama/asset-channel', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ assetChannel: 'local', assetPublicBaseUrl: publicBaseUrl }),
        })
      }, origin)
      await page.locator('#config-layer [data-asset-library]').click()
      const library = page.getByRole('dialog', { name: '资产库', exact: true })
      await library.waitFor({ timeout: 10_000 })
      page.once('dialog', dialog => void dialog.accept('参考'))
      await library.getByRole('button', { name: '新建文件夹', exact: true }).click()
      await library.getByText('参考', { exact: true }).first().waitFor()
      await library.locator('.dp-asset-file').setInputFiles({
        name: 'ref.png',
        mimeType: 'image/png',
        buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
      })
      await library.getByText('ref.png', { exact: true }).waitFor({ timeout: 15_000 })
      await library.getByText('ref.png', { exact: true }).click()
      await library.getByRole('button', { name: '用作参考', exact: true }).click()
      await page.locator('#config-layer .dp-ref-chip').waitFor()
      const referenceState = await page.evaluate(() => {
        const DP = (window as unknown as { DramaPanel: DramaPanelGlobal }).DramaPanel
        return { references: DP.state.configs?.video?.video?.references ?? [] }
      })
      expect(referenceState.references).toHaveLength(1)
      const publicUrl = String(referenceState.references[0]?.url)
      expect(publicUrl).toMatch(/^http:\/\/.+\/drama-asset\//)
      const fetched = await page.request.get(publicUrl)
      expect(fetched.status()).toBe(200)
      expect(fetched.headers()['content-type']).toContain('image/png')
      const sync = await page.evaluate(async () => {
        const response = await fetch('/api/drama/asset-sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: (window as unknown as { DramaPanel: DramaPanelGlobal }).DramaPanel.state.currentId }) })
        return await response.json() as { error?: string }
      })
      expect(sync.error).toBeUndefined()
      await page.locator('#config-layer [data-asset-library]').click()
      await page.getByRole('dialog', { name: '资产库', exact: true }).getByRole('button', { name: '关闭', exact: true }).click()
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 90_000)

  it('removes drama tools on disposal without removing the AIPDD media service', async () => {
    const entry = [...scaffold.ctx.loader.entries()].find(candidate => candidate.options.id === 'awbotdsh-media')
    expect(entry?.fiber).toBeDefined()
    await entry?.fiber?.dispose()

    const agent = scaffold.ctx.agents.list()[0]!
    const names = scaffold.ctx.tools.getAll(agent).map(tool => tool.name)
    for (const name of DRAMA_TOOLS) expect(names).not.toContain(name)
    expect(scaffold.ctx.aipddMedia.api.AIPDD_KEY_REF).toBe('AIPDD_API_KEY')
  })
})

async function expectFrameLocale(frame: ReturnType<Page['frameLocator']>, locale: string): Promise<void> {
  await frame.locator('html').waitFor()
  await expect.poll(() => frame.locator('html').getAttribute('lang')).toBe(locale === 'zh' ? 'zh-CN' : locale)
}
