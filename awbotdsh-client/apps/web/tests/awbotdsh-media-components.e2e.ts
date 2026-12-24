/**
 * 创作插件逐组件验收 e2e（只读产品代码，不改 panel/** 与 src/**）。
 *
 * 覆盖：首页 6 卡片、AI图像创作入口（iframe → 父级编辑器）、AI 剪映自动化（默认模板库 →
 * 创建模板 → 制作表单）与无文本模型时的失败提示、画布 9 节点渲染与图片/视频/音频配置层字段、设置 10 类
 * 模型分类与继承提示/恢复继承、环境监测页的 ffmpeg/ffprobe/剪映/CapCut/ComfyUI/
 * Blender 检测项与官方下载入口。
 *
 * 不依赖真实 ffmpeg / 剪映 / Blender / 媒体 Key：环境报告用 page.route 固定样例，
 * 其余断言只走 scaffold 的临时 harnessHome 与本机内置面板。测试结束清理临时目录。
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { openSidebarPanel, ZH_BROWSER_LOCALE } from './support.ts'

// 本机已集成的 Chromium 内核在仓库外；指定路径时复用它，不复制进源码仓库。
const executablePath = process.env.DSH_PLAYWRIGHT_EXECUTABLE_PATH

const MEDIA_DIR = fileURLToPath(new URL('../../../packages/client/awbotdsh-media/', import.meta.url))
const API_LINK_DIR = fileURLToPath(new URL('../../../packages/client/awbotdsh-api-link/', import.meta.url))
const DIST_INDEX = fileURLToPath(new URL('../dist/index.html', import.meta.url))

const NODE_IDS = ['upload', 'style', 'screenplay', 'script', 'storyboard', 'image', 'video', 'audio', 'compose'] as const
const NODE_TITLES = ['小说/素材', '风格', '分集故事', '分镜脚本', '分镜板', '图片', '视频', '配音', '合成']
const MODEL_TABS = ['图片', '视频', '音频', '音乐', '文本', '视觉理解', '分镜修复', '向量（Embedding）', '超清', '其它']

const HOME_CARDS = ['AI图像创作', '音视频工具', '影视画布', 'AI 剪映自动化', '3D', 'ComfyUI', '3D 服装设计']

interface PanelState {
  currentId: string
  view: string
  positions: Record<string, { x: number; y: number }>
  settings: Record<string, unknown>
}
interface PanelGlobal {
  state: PanelState
  refresh(): Promise<void>
}

/** 环境监测报告样例：所有检测项都由 route 固定，不触发本机真实探测。 */
const ENV_REPORT = {
  checkedAt: '2026-12-14T00:00:00.000Z',
  overall: 'warn',
  summary: { ok: 2, warn: 1, missing: 3, unsupported: 0, info: 1 },
  items: [
    { id: 'ffmpeg', group: 'runtime', status: 'ok', required: true, version: '7.1', path: 'ffmpeg', detail: { zh: 'FFmpeg 7.1', en: 'FFmpeg 7.1' }, upgradeable: 'ffmpeg' },
    { id: 'ffprobe', group: 'runtime', status: 'missing', required: true, detail: { zh: '未找到 FFprobe', en: 'FFprobe was not found' }, hint: { zh: 'FFprobe 与 FFmpeg 同包提供', en: 'FFprobe ships with FFmpeg' }, installable: 'ffmpeg' },
    { id: 'aipddcut', group: 'aipddcut', status: 'ok', required: true, detail: { zh: 'AIPDDCut 本地草稿引擎已内置', en: 'The AIPDDCut local draft engine is bundled' } },
    { id: 'aipddcut-editor', group: 'aipddcut', status: 'info', required: false, detail: { zh: '未检测到剪映 / CapCut 草稿目录', en: 'No Jianying / CapCut draft directory was detected' } },
    { id: 'aipddcut-editor-app', group: 'aipddcut', status: 'missing', required: false, detail: { zh: '未检测到剪映专业版 / CapCut 客户端', en: 'The Jianying / CapCut app was not found' }, downloadUrl: 'https://www.capcut.cn/' },
    { id: 'comfyui', group: 'render', status: 'missing', required: false, detail: { zh: 'ComfyUI 服务未运行', en: 'The ComfyUI service is not running' }, downloadUrl: 'https://github.com/Comfy-Org/ComfyUI/releases' },
    { id: 'blender', group: 'render', status: 'missing', required: false, detail: { zh: '未检测到 Blender（白模 / 3D 预演需要）', en: 'Blender was not found (blockout / 3D preview needs it)' }, downloadUrl: 'https://www.blender.org/download/' },
  ],
}

const available = existsSync(DIST_INDEX) && (executablePath !== undefined || existsSync(chromium.executablePath()))

describe.skipIf(!available)('web e2e: 创作插件逐组件验收', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let harnessHome = ''

  beforeAll(async () => {
    if (!available) return
    harnessHome = await mkdtemp(join(tmpdir(), 'dsh-media-accept-'))
    scaffold = await launchWebScaffold({
      developerTools: false,
      harnessHome,
      profile: {
        packages: [
          { dir: MEDIA_DIR, enabled: true },
          { dir: API_LINK_DIR, enabled: true },
        ],
      },
    })
    browser = await chromium.launch(executablePath === undefined ? {} : { executablePath })
  }, 180_000)

  afterAll(async () => {
    try { await browser?.close() } catch { /* 卸载失败不影响清理 */ }
    try { await scaffold?.close() } catch { /* 同上 */ }
    if (harnessHome) await rm(harnessHome, { recursive: true, force: true }).catch(() => undefined)
  })

  /** 建立会话 cookie，再直接打开插件自带的 iframe 页面。 */
  async function openPanel(page: Page, path: string): Promise<void> {
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    const origin = new URL(scaffold.authenticatedUrl).origin
    await page.goto(`${origin}${path}`, { waitUntil: 'load' })
    await page.locator('#app').waitFor({ timeout: 30_000 })
    await page.waitForFunction(
      () => typeof (window as unknown as { DramaPanel?: { refresh?: unknown } }).DramaPanel?.refresh === 'function',
      undefined,
      { timeout: 30_000 },
    )
    await page.locator('#app > *').first().waitFor({ timeout: 30_000 })
  }

  /**
   * 直接在临时 harnessHome 里落一个空项目：`/api/drama/create` 现在要求先配置
   * 云数字资产（平台绑定或对象存储），这条验收只验证画布渲染，不能也不需要联网。
   */
  async function seedEmptyProject(): Promise<void> {
    const now = new Date().toISOString()
    const dir = join(harnessHome, 'awbotdsh-media', 'projects', 'acceptance-canvas')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'project.json'), JSON.stringify({
      version: 2,
      id: 'acceptance-canvas',
      title: '组件验收画布',
      createdAt: now,
      updatedAt: now,
      sourceFile: 'source.md',
      sourceChars: 0,
      style: { aspectRatio: '9:16', targetEpisodes: 12, targetBeats: 18, genre: '', tone: '' },
      stages: {},
      bible: null,
      chapters: [],
      characters: [],
      scenes: [],
      props: [],
      episodes: [],
      prompts: {},
      canvasLayoutVersion: 3,
      whiteModels: [],
    }, null, 2), 'utf8')
  }

  /** 写一个独立项目供导演台验收，避免与画布验收用的空项目互相影响。 */
  async function seedStageProject(): Promise<void> {
    const now = new Date().toISOString()
    const dir = join(harnessHome, 'awbotdsh-media', 'projects', 'stage-e2e')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'project.json'), JSON.stringify({
      version: 2,
      id: 'stage-e2e',
      title: '导演台验收',
      createdAt: now,
      updatedAt: now,
      sourceFile: 'source.md',
      sourceChars: 0,
      style: { aspectRatio: '9:16', targetEpisodes: 12, targetBeats: 18, genre: '', tone: '' },
      stages: {},
      bible: null,
      chapters: [],
      characters: [],
      scenes: [],
      props: [],
      episodes: [],
      prompts: {},
      canvasLayoutVersion: 3,
      whiteModels: [],
    }, null, 2), 'utf8')
  }

  /** 打开项目并等画布渲染（新项目是空画布，节点需要手动添加）。 */
  async function openSeededProject(page: Page): Promise<void> {
    await page.evaluate(async () => {
      const DP = (window as unknown as { DramaPanel: PanelGlobal }).DramaPanel
      DP.state.currentId = 'acceptance-canvas'
      DP.state.view = 'project'
      await DP.refresh()
    })
    await page.locator('#cv-root').waitFor({ timeout: 30_000 })
  }

  /** 通过画布工具栏的「添加节点」真正落一个节点。 */
  async function addNode(page: Page, id: string): Promise<void> {
    await page.locator('#cv-root [data-act="toggle-add"]').first().click()
    await page.locator(`.cv-add [data-act="add-node"][data-node="${id}"]`).click()
  }

  /** 跳过 api-link 首次使用的全屏引导，否则它会盖住侧栏与账户行。 */
  async function skipWelcome(page: Page): Promise<void> {
    await page.addInitScript(() => { localStorage.setItem('awbotdsh.welcome.seen.v1', '1') })
  }

  /** 打开内核设置弹窗。api-link 会把左下角账户行换成「平台账户」菜单，入口文案随之改变。 */
  async function openPlatformSettings(page: Page): Promise<void> {
    const trigger = page.getByRole('button', { name: '平台账户', exact: true, includeHidden: true })
    await trigger.waitFor({ state: 'attached', timeout: 30_000 })
    await trigger.click()
    await page.getByRole('menuitem', { name: '设置', exact: true }).click()
  }

  it('首页展示图像与音视频、专业服务两个板块的 7 个入口卡片', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      await openPanel(page, '/drama')
      // 两个板块：图像与音视频 6 张，专业服务 1 张（3D 服装设计）。
      expect(await page.locator('#app .feature-card').count()).toBe(HOME_CARDS.length)
      const titles = await page.locator('#app .feature-card h3').allTextContents()
      expect(titles).toEqual(HOME_CARDS)
      // 图像创作工具卡片已并入编辑器的「AI图像工具」，首页只保留 5 个图像相关之外/合并后的入口。
      expect(await page.locator('#app [data-act="open-image-tools"]').count()).toBe(0)
      for (const action of ['open-tools', 'open-canvas', 'open-aipddcut-ai', 'open-image-editor', 'open-pro3d', 'open-comfyui']) {
        expect(await page.locator(`#app [data-act="${action}"]`).count()).toBe(1)
      }
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 90_000)

  it('ComfyUI 卡片：按钮为启动/设置，点击启动自动拉起并在浏览器中加载页面', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    let started = false
    try {
      await page.route('**/dsh-comfyui/api', async (route) => {
        const request = route.request()
        if (request.method() === 'POST') {
          const body = (request.postDataJSON() ?? {}) as { op?: string }
          if (body.op === 'localState') {
            await route.fulfill({ json: { comfyui: null } })
            return
          }
          if (body.op === 'launcherStart') {
            await new Promise(resolve => setTimeout(resolve, 800))
            started = true
            await route.fulfill({ json: { phase: 'starting', connected: false } })
            return
          }
          await route.fulfill({ json: { phase: 'starting', connected: false } })
          return
        }
        await route.fulfill({
          json: {
            url: 'http://127.0.0.1:8188',
            token: 'tk',
            protocol: 'MCP',
            launcher: {
              phase: started ? 'ready' : 'starting',
              connected: started,
              supported: true,
              selected: { path: 'C:\\AI\\ComfyUI', kind: 'comfyui' },
              targets: [],
            },
            installer: { phase: 'idle' },
            mcp: { enabled: true },
          },
        })
      })
      const context = page.context()
      await context.route('http://127.0.0.1:8188/**', route => route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><h1>ComfyUI fixture</h1>',
      }))
      await skipWelcome(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.locator('[class*="frame"]').first().waitFor({ timeout: 30_000 })
      await openSidebarPanel(page, '创作')
      const frame = page.frameLocator('iframe[title="创作工作台"]')
      await frame.locator('.feature-card').first().waitFor({ timeout: 30_000 })
      const card = frame.locator('.feature-card:has([data-act="open-comfyui"])')
      // 已配置好：按钮为「启动」和「设置」，启动可用。
      expect(await card.locator('[data-act="open-compute-settings"]').textContent()).toBe('设置')
      const start = card.locator('[data-act="open-comfyui"]')
      expect(await start.textContent()).toBe('启动')
      await expect.poll(() => start.isEnabled(), { timeout: 10_000 }).toBe(true)

      const popupPromise = context.waitForEvent('page', { timeout: 30_000 })
      await start.click()
      // 本机未运行：按钮显示启动中，就绪后在浏览器中加载 ComfyUI。
      await frame.getByRole('button', { name: '正在启动 ComfyUI…', exact: true }).waitFor({ timeout: 10_000 })
      const popup = await popupPromise
      await popup.waitForLoadState('domcontentloaded')
      expect(popup.url()).toBe('http://127.0.0.1:8188/')
      await popup.getByRole('heading', { name: 'ComfyUI fixture' }).waitFor({ timeout: 15_000 })
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 120_000)

  it('ComfyUI 未安装或未设置时启动按钮置灰不可用，设置仍可点', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      await page.route('**/dsh-comfyui/api', async (route) => {
        const request = route.request()
        if (request.method() === 'POST') {
          const body = (request.postDataJSON() ?? {}) as { op?: string }
          if (body.op === 'localState') {
            await route.fulfill({ json: { comfyui: { installed: false, online: false } } })
            return
          }
        }
        await route.fulfill({
          json: {
            url: 'http://127.0.0.1:8188',
            token: 'tk',
            protocol: 'MCP',
            launcher: { phase: 'idle', connected: false, supported: true, selected: null, targets: [] },
            installer: { phase: 'idle' },
            mcp: { enabled: true },
          },
        })
      })
      await skipWelcome(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.locator('[class*="frame"]').first().waitFor({ timeout: 30_000 })
      await openSidebarPanel(page, '创作')
      const frame = page.frameLocator('iframe[title="创作工作台"]')
      await frame.locator('.feature-card').first().waitFor({ timeout: 30_000 })
      const card = frame.locator('.feature-card:has([data-act="open-comfyui"])')
      const start = card.locator('[data-act="open-comfyui"]')
      expect(await start.textContent()).toBe('启动')
      await expect.poll(() => start.isDisabled(), { timeout: 10_000 }).toBe(true)
      expect(await start.getAttribute('title')).toContain('尚未安装或设置')
      const settings = card.locator('[data-act="open-compute-settings"]')
      expect(await settings.textContent()).toBe('设置')
      expect(await settings.isEnabled()).toBe(true)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 120_000)

  it('从首页 AI图像创作卡片进入父级内置编辑器', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      await skipWelcome(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.locator('[class*="frame"]').first().waitFor({ timeout: 30_000 })
      // 侧栏「创作」贴着固定页脚，用键盘激活以避免被浮层挡住命中测试。
      await openSidebarPanel(page, '创作')
      const frame = page.frameLocator('iframe[title="创作工作台"]')
      await frame.locator('.feature-card').first().waitFor({ timeout: 30_000 })
      await frame.locator('.feature-card:has([data-act="open-image-editor"])')
        .getByRole('button', { name: '打开', exact: true })
        .click()
      // 父级切到 image-editor 后，内置编辑器的顶栏与菜单应当出现。
      await page.locator('[data-editor-menu="true"]').waitFor({ timeout: 30_000 })
      expect(await page.getByTitle('关闭 AI 图像创作', { exact: true }).count()).toBe(1)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 90_000)

  it('3D：画布平铺、四块面板透明浮层，可旋转缩放并选中对象', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      await seedStageProject()
      await skipWelcome(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.locator('[class*="frame"]').first().waitFor({ timeout: 30_000 })
      await openSidebarPanel(page, '创作')
      const frame = page.frameLocator('iframe[title="创作工作台"]')
      await frame.locator('.feature-card').first().waitFor({ timeout: 30_000 })
      await frame.locator('.feature-card:has([data-act="open-pro3d"])')
        .getByRole('button', { name: '打开', exact: true })
        .click()
      await frame.getByRole('button', { name: '打开 3D 编辑器', exact: true }).waitFor({ timeout: 15_000 })
      // 白模与预演页签和导入区已移除。
      expect(await frame.getByText('白模与预演', { exact: true }).count()).toBe(0)
      expect(await frame.locator('[data-act="pro3d-import"]').count()).toBe(0)
      const select = frame.locator('[data-pro3d-project]')
      if (await select.count() > 0) await select.selectOption('stage-e2e')
      await frame.getByRole('button', { name: '打开 3D 编辑器', exact: true }).click()

      await page.getByRole('button', { name: '新建 3D', exact: true }).waitFor({ timeout: 30_000 })
      await page.getByRole('button', { name: '新建 3D', exact: true }).click()
      await page.getByRole('button', { name: '导入模型', exact: true }).waitFor({ timeout: 30_000 })
      await page.locator('[class*="stage-workspace"]').waitFor({ timeout: 15_000 })

      const layout = await page.evaluate(() => {
        const pick = (token: string): HTMLElement => {
          const found = [...document.querySelectorAll<HTMLElement>('div,aside')].find(el => String(el.className).includes(token))
          if (!found) throw new Error('missing ' + token)
          return found
        }
        const rect = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } }
        const info = (token: string) => {
          const el = pick(token)
          const style = getComputedStyle(el)
          return { ...rect(el), position: style.position, zIndex: Number(style.zIndex) || 0 }
        }
        return {
          workspace: rect(pick('stage-workspace')),
          viewport: info('stage-viewport'),
          side: info('stage-side'),
          toolbar: info('stage-toolbar'),
          inspector: info('stage-inspector'),
          dock: info('stage-timeline-dock'),
        }
      })
      // 画布平铺铺满工作区。
      expect(Math.abs(layout.viewport.x - layout.workspace.x)).toBeLessThanOrEqual(2)
      expect(Math.abs(layout.viewport.y - layout.workspace.y)).toBeLessThanOrEqual(2)
      expect(Math.abs(layout.viewport.width - layout.workspace.width)).toBeLessThanOrEqual(2)
      expect(Math.abs(layout.viewport.height - layout.workspace.height)).toBeLessThanOrEqual(2)
      // 资源、工具条、属性与时间轴都是浮动在画布内部的绝对定位浮层。
      for (const panel of [layout.side, layout.toolbar, layout.inspector, layout.dock]) {
        expect(panel.position).toBe('absolute')
        expect(panel.zIndex).toBeGreaterThan(0)
        expect(panel.x).toBeGreaterThanOrEqual(layout.workspace.x - 1)
        expect(panel.y).toBeGreaterThanOrEqual(layout.workspace.y - 1)
        expect(panel.x + panel.width).toBeLessThanOrEqual(layout.workspace.x + layout.workspace.width + 1)
        expect(panel.y + panel.height).toBeLessThanOrEqual(layout.workspace.y + layout.workspace.height + 1)
      }

      // 加一个物体，拖动视口旋转、滚轮缩放后画面应发生变化。
      await page.getByRole('button', { name: '+ 物体', exact: true }).click()
      const viewport = page.locator('[class*="stage-viewport"]')
      await viewport.locator('canvas').waitFor({ timeout: 15_000 })
      await page.waitForTimeout(400)
      const before = await viewport.screenshot()
      const box = await viewport.boundingBox()
      if (!box) throw new Error('viewport has no box')
      await viewport.locator('canvas').hover()
      await page.mouse.wheel(0, 500)
      await page.waitForTimeout(400)
      const zoomed = await viewport.screenshot()
      expect(Buffer.compare(before, zoomed)).not.toBe(0)
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.55)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width * 0.68, box.y + box.height * 0.45, { steps: 8 })
      await page.mouse.up()
      await page.waitForTimeout(250)
      const rotated = await viewport.screenshot()
      expect(Buffer.compare(zoomed, rotated)).not.toBe(0)

      // 选中对象：点击资源列表里的物体，属性面板改为该对象属性。
      await page.locator('[class*="stage-actor-name"]').first().click()
      const nameInput = page.locator('[class*="stage-inspector"] input[type="text"]').first()
      await nameInput.waitFor({ timeout: 5_000 })
      expect(await nameInput.inputValue()).toBe('物体')
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 120_000)

  it('AI图像创作编辑器：标题/开始文案、右侧 AI图像工具 5 个能力、无模型提示与返回', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      await skipWelcome(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.locator('[class*="frame"]').first().waitFor({ timeout: 30_000 })
      await openSidebarPanel(page, '创作')
      const frame = page.frameLocator('iframe[title="创作工作台"]')
      await frame.locator('.feature-card').first().waitFor({ timeout: 30_000 })
      // 首页只有「AI图像创作」；旧的「图像创作工具」卡片已并入编辑器。
      expect(await frame.getByText('图像创作工具', { exact: true }).count()).toBe(0)

      await frame.locator('.feature-card:has([data-act="open-image-editor"])')
        .getByRole('button', { name: '打开', exact: true })
        .click()
      // 编辑器顶栏标题与空文档开始文案。
      const editorHead = page.locator('header').filter({ has: page.locator('[data-editor-menu="true"]') })
      await editorHead.waitFor({ timeout: 30_000 })
      expect(await editorHead.getByText('AI图像创作', { exact: true }).count()).toBe(1)
      await page.getByRole('heading', { name: '开始 AI 图像创作', exact: true }).waitFor()
      expect(await page.getByText(/AI图像工具都在这里完成/).count()).toBe(1)

      // 右侧工具区：「AI图像工具」5 个能力入口可见。
      const tools = page.getByRole('region', { name: 'AI图像工具', exact: true })
      await tools.waitFor({ timeout: 10_000 })
      expect(await tools.getByRole('tab').allTextContents())
        .toEqual(['文生图', '图生图', '去水印', '修复 / 放大', '智能消除'])
      for (const id of ['image-generate', 'image-edit', 'image-watermark', 'image-restore', 'image-smart-erase']) {
        expect(await tools.locator(`[data-ai-tool="${id}"]`).isVisible(), id).toBe(true)
      }
      // 无模型时给出明确提示，且提示就落在工具区。
      const notice = tools.getByRole('status')
      await notice.waitFor()
      expect(await notice.innerText()).toContain('未选择图像模型')
      expect(tripwire.pageErrors).toEqual([])

      // 关闭返回创作工作台：首页仍在，工作台没有被编辑器破坏。
      await page.getByTitle('关闭 AI 图像创作', { exact: true }).click()
      await frame.getByRole('heading', { name: '影视画布', exact: true }).waitFor({ timeout: 15_000 })
      expect(await frame.locator('.feature-card').count()).toBe(HOME_CARDS.length)
      expect(await page.locator('[data-editor-menu="true"]:visible').count()).toBe(0)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 120_000)

  it('AI 剪映自动化表单完整，缺少文本模型时给出失败提示而不是崩溃', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      await openPanel(page, '/drama')
      await page.locator('#app [data-act="open-aipddcut-ai"]').click()
      await page.getByRole('heading', { name: 'AI 剪映自动化', exact: true }).waitFor({ timeout: 10_000 })
      // 默认落在模板库：创建模板主按钮与 全部 / 精选 / 我的 筛选可见。
      const createTemplate = page.locator('#app [data-act="vc-template-create"]')
      await createTemplate.waitFor({ timeout: 10_000 })
      expect(await createTemplate.innerText()).toContain('创建模板')
      expect(await page.locator('#app [data-act="vc-library-filter"]').allTextContents())
        .toEqual(['全部', '精选', '我的'])
      expect(await page.locator('#app [data-act="vc-tab"][data-tab="create"]').count()).toBe(0)
      // 编辑表单属于深度制作，默认模板库里不出现，点「创建模板」后才渲染。
      expect(await page.locator('#vcai-brief').count()).toBe(0)
      await createTemplate.click()
      await page.locator('#vcai-brief').waitFor({ timeout: 10_000 })
      for (const id of ['vcai-brief', 'vcai-media', 'vcai-aspect', 'vcai-style', 'vcai-duration', 'vcai-preview', 'vcai-open']) {
        expect(await page.locator(`#${id}`).count()).toBe(1)
      }
      expect(await page.locator('#vcai-aspect option').count()).toBe(7)
      expect(await page.locator('#vcai-style option').count()).toBe(3)
      expect(await page.locator('#vcai-duration').inputValue()).toBe('30')
      expect(await page.locator('#app [data-act="aipddcut-plan"]').count()).toBe(1)
      // 方案未生成前不出现「生成草稿」。
      expect(await page.locator('#app [data-act="aipddcut-run"]').count()).toBe(0)
      expect((await page.locator('.episode-wrap').first().innerText()).length).toBeGreaterThan(0)
      // 先填主题（面板会先校验必填），再验证无文本模型时的失败提示可见。
      await page.locator('#vcai-brief').fill('用 30 秒介绍这款保温杯的三大卖点')
      await page.locator('#app [data-act="aipddcut-plan"]').click()
      const failure = page.locator('.episode-wrap .message.error')
      await failure.waitFor({ timeout: 45_000 })
      expect(await failure.innerText()).toMatch(/文本模型|模型/)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 120_000)

  it('画布渲染 9 个节点，图片/视频/音频配置层字段齐全', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      await seedEmptyProject()
      await openPanel(page, '/drama')
      await openSeededProject(page)
      expect(await page.locator('.cv-node').count()).toBe(0)
      for (const id of NODE_IDS) await addNode(page, id)
      expect(await page.locator('.cv-node').count()).toBe(9)
      const titles = await page.locator('.cv-node .cv-node-head .title').allTextContents()
      expect(titles).toEqual(NODE_TITLES)

      // 添加 9 个节点后视图停在最后一个节点上；先适配全图再点目标节点。
      await page.locator('#cv-root [data-act="fit"]').first().click()
      await page.locator('[data-node="image"] .cv-node-head').click()
      await page.locator('#config-layer.is-on').waitFor({ timeout: 10_000 })
      expect(await page.locator('#config-layer .dp-field').count()).toBe(4)
      // 文本/模型/数字字段各一个元素；选项字段的每个选项都是一个带 data-key 的按钮。
      for (const [key, expected] of [['prompt', 1], ['imageModel', 1], ['ratio', 5], ['size', 1]]) {
        expect(await page.locator(`#config-layer [data-key="${key}"]`).count(), String(key)).toBe(expected)
      }
      expect(await page.locator('#config-layer .dp-choice[data-key="ratio"]').allTextContents())
        .toEqual(['16:9', '9:16', '1:1', '4:3', '3:4'])

      await page.locator('[data-node="video"] .cv-node-head').click()
      await page.locator('#config-layer[data-node="video"]').waitFor({ timeout: 10_000 })
      expect(await page.locator('#config-layer .dp-field').count()).toBe(6)
      for (const [key, expected] of [['prompt', 1], ['videoModel', 1], ['resolution', 2], ['superResolution', 2], ['ratio', 5], ['durationSec', 1]]) {
        expect(await page.locator(`#config-layer [data-key="${key}"]`).count(), String(key)).toBe(expected)
      }
      expect(await page.locator('#config-layer .dp-choice[data-key="resolution"]').allTextContents()).toEqual(['720P', '1080P'])
      expect(await page.locator('#config-layer .dp-choice[data-key="superResolution"]').count()).toBe(2)
      // 模型来源提示：未设置创作默认、全局也没有时，明确要求用户先选择模型。
      const source = await page.locator('#config-layer .dp-field-videoModel .dp-field-source').innerText()
      expect(source).toMatch(/未选择/)

      await page.locator('[data-node="audio"] .cv-node-head').click()
      await page.locator('#config-layer[data-node="audio"]').waitFor({ timeout: 10_000 })
      expect(await page.locator('#config-layer .dp-field').count()).toBe(2)
      expect(await page.locator('#config-layer [data-key="ttsModel"]').count()).toBe(1)
      expect(await page.locator('#config-layer [data-key="voice"]').count()).toBe(1)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 120_000)

  it('设置列出 10 类模型分类、继承提示与恢复继承，且没有系统默认', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      await openPanel(page, '/drama/settings')
      await page.locator('.settings-shell').waitFor({ timeout: 30_000 })
      // 左目录只有创作、模型、数字资产：目录并入创作，对象存储表单已从资产区移除。
      const sections = page.locator('.settings-nav button[data-act="settings-section"]')
      expect(await sections.count()).toBe(3)
      expect(await sections.allTextContents()).toEqual(['创作', '模型', '数字资产'])
      await page.locator('.settings-nav button[data-section="models"]').click()
      await page.locator('.model-tabs').waitFor({ timeout: 10_000 })
      // 模型页按分类列出目录模型；未设默认时明确说明继承关系。
      expect(await page.locator('.model-tabs button').allTextContents()).toEqual(MODEL_TABS)
      // 图片分类未设置时：全局也没有默认 → 明确继承提示，而不是伪造默认。
      let inherit = page.locator('.model-inherit .hint')
      await inherit.waitFor({ timeout: 10_000 })
      expect(await inherit.innerText()).toContain('全局也没有该分类默认')
      expect(await page.locator('.model-list .model-row.is-default').count()).toBe(0)
      expect((await page.locator('#app').innerText())).not.toContain('系统默认')

      // 「其它」分类不提供全局默认，也不出现「设为默认」。
      await page.locator('.model-tabs button[data-tab="other"]').click()
      await inherit.waitFor()
      expect(await inherit.innerText()).toContain('全局不提供该分类默认')
      expect(await page.locator('.model-list button[data-act="set-default-model"]').count()).toBe(0)

      // 写入创作默认 → 显示「创作默认（不继承全局）」与「恢复继承全局」。
      await page.evaluate(async () => {
        await fetch('/api/drama/settings', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ imageModel: 'probe-image' }),
        })
      })
      await page.reload({ waitUntil: 'load' })
      await page.locator('.settings-shell').waitFor({ timeout: 30_000 })
      await page.locator('.settings-nav button[data-section="models"]').click()
      inherit = page.locator('.model-inherit .hint')
      await expect.poll(async () => await inherit.innerText(), { timeout: 15_000 }).toContain('创作默认：probe-image')
      const restore = page.locator('[data-act="restore-inherit-model"][data-category="image"]')
      expect(await restore.count()).toBe(1)
      await restore.click()
      await expect.poll(async () => await inherit.innerText(), { timeout: 15_000 }).toContain('全局也没有该分类默认')
      const cleared = await page.evaluate(async () => {
        const state = await fetch('/api/drama/state').then(response => response.json()) as { settings?: { imageModel?: string } }
        return state.settings?.imageModel ?? ''
      })
      expect(cleared).toBe('')
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 120_000)

  it('环境监测页打开后显示 ffmpeg/ffprobe、剪映/CapCut、ComfyUI、Blender 检测项与下载入口', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      await skipWelcome(page)
      // 固定报告：不让测试依赖本机真实 ffmpeg/剪映/Blender。
      await page.route('**/api/platform/link/env/state', route => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(ENV_REPORT),
      }))
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.locator('[class*="frame"]').first().waitFor({ timeout: 30_000 })
      await openPlatformSettings(page)
      const dialog = page.getByRole('dialog', { name: '设置', exact: true })
      await dialog.getByRole('button', { name: '环境监测', exact: true }).click()
      const root = page.locator('[data-awbotdsh-link-env]')
      await root.waitFor({ timeout: 30_000 })
      await root.getByRole('heading', { name: '环境监测', exact: true }).waitFor()
      for (const tab of ['环境检查', '端口管理']) {
        expect(await root.getByRole('tab', { name: tab, exact: true }).count()).toBe(1)
      }
      // 报告默认按功能聚合；固定样例没有功能矩阵，切到「全部检测项」查看逐项检测结果。
      await root.getByRole('tab', { name: '全部检测项', exact: true }).click()
      for (const id of ['ffmpeg', 'ffprobe', 'aipddcut-editor', 'aipddcut-editor-app', 'comfyui', 'blender']) {
        expect(await root.locator(`[data-env-item="${id}"]`).count(), id).toBe(1)
      }
      expect(await root.locator('[data-env-item="ffmpeg"]').getAttribute('data-env-status')).toBe('ok')
      expect(await root.locator('[data-env-item="ffprobe"]').getAttribute('data-env-status')).toBe('missing')
      // 缺失的第三方软件只给官方下载，不代替安装。
      for (const id of ['aipddcut-editor-app', 'comfyui', 'blender']) {
        expect(await root.locator(`[data-env-item="${id}"]`).getByRole('button', { name: '官方下载', exact: true }).count(), id).toBe(1)
      }
      expect(await root.locator('[data-env-item="ffprobe"]').getByRole('button', { name: '一键安装', exact: true }).count()).toBe(1)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 120_000)
})
