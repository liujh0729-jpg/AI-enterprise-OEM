/**
 * 创作插件画布交互级 e2e（只读产品代码；唯一改动是新建本测试文件）。
 *
 * 覆盖：经外壳打开的创作工作台首页 6 卡片、画布 9 节点添加/渲染、图片/视频/音频
 * 节点的配置层字段与写入口（配置层与节点内联控件共用一次 /configs 全量写入）、
 * compose 节点 720P/1080P 提交 kind=compose、style 节点就地编辑保存、任务页签与
 * 最近失败、AI 剪映自动化表单与 AI图像创作入口，以及全程 pageerror 为空。
 *
 * 不依赖真实媒体 Key / ffmpeg / 剪映：画布项目按任务允许的退路直接写进 scaffold 的
 * 临时 harnessHome（入口 /api/drama/create 在未绑定平台时不可用，见 createNote），
 * 再用项目列表打开；compose 的 POST 用 page.route 截获并断言请求体，不真正跑合成；
 * 任务页签的失败记录用一次无视频的合成（服务端立即报错）产生。
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
const HOME_CARDS = ['AI图像创作', '音视频工具', '影视画布', 'AI 剪映自动化', '3D', 'ComfyUI', '3D 服装设计']
const HOME_ACTIONS = ['open-image-editor', 'open-tools', 'open-canvas', 'open-aipddcut-ai', 'open-pro3d', 'open-comfyui', 'open-garment']

const available = existsSync(DIST_INDEX) && (executablePath !== undefined || existsSync(chromium.executablePath()))

describe.skipIf(!available)('web e2e: 创作画布交互', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let harnessHome = ''
  let probeSequence = 0
  /** /api/drama/create 的真实失败原因：本机未绑定平台时用它解释为何直接写项目目录。 */
  let createNote = ''

  beforeAll(async () => {
    if (!available) return
    harnessHome = await mkdtemp(join(tmpdir(), 'dsh-media-canvas-'))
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
    const probe = await scaffold.hostFetch('/api/drama/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '画布探针（平台绑定探测）' }),
    })
    if (!probe.ok) {
      const data = await probe.json().catch(() => ({})) as { error?: string }
      createNote = data.error ?? `HTTP ${probe.status}`
    }
  }, 180_000)

  afterAll(async () => {
    try { await browser?.close() } catch { /* 卸载失败不影响清理 */ }
    try { await scaffold?.close() } catch { /* 同上 */ }
    if (harnessHome) await rm(harnessHome, { recursive: true, force: true }).catch(() => undefined)
  })

  /**
   * 直接用临时项目目录写 project.json（任务允许的建项目退路）。
   * 入口 /api/drama/create 在本机未绑定平台时会因云资产校验失败，这里不改产品代码，
   * 而是按当前服务解析出的 workspaceDir 落一个合法 v2 项目；`video` 为 true 时补一集
   * 带成片视频的分镜，让 compose 节点的 720P/1080P 按钮可点。
   */
  async function seedProject(options: { title: string; video?: boolean }): Promise<string> {
    const state = await scaffold.hostFetch('/api/drama').then(response => response.json()) as { workspaceDir?: string }
    if (!state.workspaceDir) {
      throw new Error(`服务未返回 workspaceDir，无法写入探针项目${createNote ? `（/api/drama/create：${createNote}）` : ''}`)
    }
    const id = `canvas-probe-${Date.now()}-${probeSequence++}`
    const dir = join(state.workspaceDir, id)
    await mkdir(dir, { recursive: true })
    const now = new Date().toISOString()
    const episodes = options.video
      ? [{
        index: 1,
        title: '画布合成探针',
        summary: '',
        hook: '',
        keyEvents: [],
        story: '探针故事',
        beats: [{
          index: 1,
          title: '分镜 1',
          scene: '室内',
          characters: [],
          action: '',
          dialogue: [],
          narration: '',
          imagePrompt: '',
          videoPrompt: '',
          durationSec: 3,
          videoFile: 'ep001/videos/beat-001.mp4',
        }],
        stages: { story: 'done', script: 'done', media: 'done', compose: 'pending' },
        createdAt: now,
        updatedAt: now,
      }]
      : []
    await writeFile(join(dir, 'project.json'), JSON.stringify({
      version: 2,
      id,
      title: options.title,
      createdAt: now,
      updatedAt: now,
      sourceFile: 'source.md',
      sourceChars: 0,
      style: { aspectRatio: '9:16', targetEpisodes: 12, targetBeats: 18, genre: '', tone: '' },
      stages: {
        ingest: 'pending',
        episodes: 'pending',
        plan: 'pending',
        prompts: 'pending',
        media: 'pending',
        compose: 'pending',
        export: 'pending',
      },
      bible: null,
      chapters: [],
      characters: [],
      scenes: [],
      props: [],
      episodes,
      prompts: {},
      canvasLayoutVersion: 3,
    }, null, 2) + '\n')
    return id
  }

  /** 走外壳建立会话 cookie，再直接打开插件自带的画布页面。 */
  async function openPanel(page: Page): Promise<void> {
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    const origin = new URL(scaffold.authenticatedUrl).origin
    await page.goto(`${origin}/drama`, { waitUntil: 'load' })
    await page.locator('#app').waitFor({ timeout: 30_000 })
    await page.waitForFunction(
      () => typeof (window as unknown as { DramaPanel?: { refresh?: unknown } }).DramaPanel?.refresh === 'function',
      undefined,
      { timeout: 30_000 },
    )
    await page.locator('#app > *').first().waitFor({ timeout: 30_000 })
  }

  /** 首页 → 影视画布（项目列表）→ 打开探针项目，覆盖项目列表入口。 */
  async function openProjectViaList(page: Page, id: string): Promise<void> {
    await page.locator('#app [data-act="open-canvas"]').click()
    const open = page.locator(`#app [data-act="open"][data-id="${id}"]`)
    await open.waitFor({ timeout: 15_000 })
    await open.click()
    await page.locator('#cv-root').waitFor({ timeout: 30_000 })
  }

  async function addNode(page: Page, id: string): Promise<void> {
    await page.locator('#cv-root [data-act="toggle-add"]').first().click()
    await page.locator(`.cv-add [data-act="add-node"][data-node="${id}"]`).click()
  }

  /** 记录指定路径的 POST 请求体，用于断言写入口只发一次全量快照。 */
  function recordPosts(page: Page, pathSuffix: string): Array<Record<string, unknown>> {
    const bodies: Array<Record<string, unknown>> = []
    page.on('request', (request) => {
      if (request.method() !== 'POST') return
      if (!new URL(request.url()).pathname.endsWith(pathSuffix)) return
      bodies.push(request.postDataJSON() as Record<string, unknown>)
    })
    return bodies
  }

  it('经外壳打开创作工作台：首页 7 卡片文案、顺序与入口动作', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    await page.addInitScript(() => { localStorage.setItem('awbotdsh.welcome.seen.v1', '1') })
    try {
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.locator('[class*="frame"]').first().waitFor({ timeout: 30_000 })
      await openSidebarPanel(page, '创作')
      const frame = page.frameLocator('iframe[title="创作工作台"]')
      await frame.getByRole('heading', { name: '影视画布', exact: true }).waitFor({ timeout: 30_000 })
      const titles = await frame.locator('.feature-card h3').allTextContents()
      // 两个板块共 7 张卡片：图像与音视频 6 张，专业服务 1 张（3D 服装设计）。
      expect(titles.slice(0, HOME_CARDS.length)).toEqual(HOME_CARDS)
      const actions = await frame.locator('.feature-card').evaluateAll(cards =>
        cards.map(card => card.querySelector('[data-act]')?.getAttribute('data-act') ?? ''))
      expect(actions.slice(0, HOME_ACTIONS.length)).toEqual(HOME_ACTIONS)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 120_000)

  it('AI图像创作入口从创作面板打开父级内置编辑器', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    await page.addInitScript(() => { localStorage.setItem('awbotdsh.welcome.seen.v1', '1') })
    try {
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.locator('[class*="frame"]').first().waitFor({ timeout: 30_000 })
      await openSidebarPanel(page, '创作')
      const frame = page.frameLocator('iframe[title="创作工作台"]')
      await frame.locator('.feature-card').first().waitFor({ timeout: 30_000 })
      await frame.locator('.feature-card', { has: page.locator('[data-act="open-image-editor"]') })
        .getByRole('button', { name: '打开', exact: true })
        .click()
      // 父级收到 postMessage 后切到 image-editor：内置编辑器顶栏菜单出现。
      await page.locator('[data-editor-menu="true"]').waitFor({ timeout: 30_000 })
      expect(await page.getByTitle('关闭 AI 图像创作', { exact: true }).count()).toBe(1)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 120_000)

  it('空项目可逐个添加并渲染 9 个画布节点', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      const id = await seedProject({ title: '画布节点探针' })
      await openPanel(page)
      await openProjectViaList(page, id)
      expect(await page.locator('.cv-node').count()).toBe(0)
      for (const nodeId of NODE_IDS) await addNode(page, nodeId)
      expect(await page.locator('.cv-node').count()).toBe(9)
      expect(await page.locator('.cv-node .cv-node-head .title').allTextContents()).toEqual(NODE_TITLES)
      const nodes = await page.locator('.cv-node').evaluateAll(rows =>
        rows.map(row => row.getAttribute('data-node') ?? ''))
      expect(nodes).toEqual([...NODE_IDS])
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 150_000)

  it('端口拖拽建立连线并持久化，重载后仍在，点选可删除', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    const edgeSelector = '.cv-edge-hit[data-edge-from="upload"][data-edge-to="video"]'
    try {
      const id = await seedProject({ title: '画布连线探针' })
      await openPanel(page)
      await openProjectViaList(page, id)
      await addNode(page, 'upload')
      await addNode(page, 'video')
      await page.locator('[data-node="upload"] [data-port-out]').waitFor({ timeout: 10_000 })
      await page.locator('[data-node="video"] [data-port-in]').waitFor({ timeout: 10_000 })

      // 端口拖拽：从 upload 输出端口拖到 video 输入端口松开。
      const from = await page.locator('[data-node="upload"] [data-port-out]').boundingBox()
      const to = await page.locator('[data-node="video"] [data-port-in]').boundingBox()
      if (!from || !to) throw new Error('端口不可见，无法拖拽')
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
      await page.mouse.down()
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 })
      await page.mouse.up()
      await expect.poll(() => page.locator(edgeSelector).count(), { timeout: 10_000 }).toBe(1)

      // 落盘：canvas.json 的 edges 带上这条边（位置保存防抖 450ms）。
      const state = await scaffold.hostFetch('/api/drama').then(response => response.json()) as { workspaceDir?: string }
      const canvasFile = join(state.workspaceDir ?? '', id, 'canvas.json')
      const edgesOf = async (): Promise<unknown[]> => {
        const doc = JSON.parse(await readFile(canvasFile, 'utf8')) as { edges?: unknown[] }
        return Array.isArray(doc.edges) ? doc.edges : []
      }
      await expect.poll(edgesOf, { timeout: 10_000 }).toContainEqual(['upload', 'video'])

      // 刷新后重新打开项目，连线仍在（用户改动后以保存的边为准）。
      await page.reload({ waitUntil: 'load' })
      await openPanel(page)
      await openProjectViaList(page, id)
      await expect.poll(() => page.locator(edgeSelector).count(), { timeout: 10_000 }).toBe(1)

      // 点选连线 + Delete 删除；删除后同样落盘。
      // 曲线中点由 SVG 几何计算，避免用包围盒中心点到线外；面板直接挂在 /drama 文档里。
      const edgePoint = await page.locator(edgeSelector).evaluate((hit: SVGPathElement) => {
        const sum = hit.getTotalLength() / 2
        const local = hit.getPointAtLength(sum)
        const matrix = hit.getScreenCTM()
        if (!matrix) return null
        const point = new DOMPoint(local.x, local.y).matrixTransform(matrix)
        return { x: point.x, y: point.y }
      })
      if (!edgePoint) throw new Error('连线不可见，无法点选')
      await page.mouse.click(edgePoint.x, edgePoint.y)
      await page.keyboard.press('Delete')
      await expect.poll(() => page.locator(edgeSelector).count(), { timeout: 10_000 }).toBe(0)
      await expect.poll(async () => (await edgesOf()).some(edge => JSON.stringify(edge) === JSON.stringify(['upload', 'video'])), { timeout: 10_000 }).toBe(false)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 150_000)

  it('图片/视频/音频配置层字段齐全，改动只产生一次全量 /configs 写入', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      const id = await seedProject({ title: '画布配置探针' })
      await openPanel(page)
      await openProjectViaList(page, id)
      const posts = recordPosts(page, '/api/drama/configs')

      // 图片节点：添加即选中（视口中心），4 个字段，比例可选 16:9 / 9:16 / 1:1 / 4:3 / 3:4。
      await addNode(page, 'image')
      await page.locator('#config-layer.is-on[data-node="image"]').waitFor({ timeout: 10_000 })
      expect(await page.locator('#config-layer .dp-field').count()).toBe(4)
      for (const key of ['prompt', 'imageModel', 'ratio', 'size']) {
        expect(await page.locator(`#config-layer [data-key="${key}"]`).count(), `image.${key}`).toBeGreaterThan(0)
      }
      expect(await page.locator('#config-layer .dp-choice[data-key="ratio"]').allTextContents())
        .toEqual(['16:9', '9:16', '1:1', '4:3', '3:4'])
      await page.locator('#config-layer .dp-choice[data-key="ratio"][data-value="9:16"]').click()
      await page.waitForTimeout(700)
      const afterImage = posts.length
      expect(afterImage).toBe(1)

      // 视频节点：6 个字段，分辨率 720P / 1080P。
      await addNode(page, 'video')
      await page.locator('#config-layer.is-on[data-node="video"]').waitFor({ timeout: 10_000 })
      expect(await page.locator('#config-layer .dp-field').count()).toBe(6)
      expect(await page.locator('#config-layer .dp-choice[data-key="resolution"]').allTextContents())
        .toEqual(['720P', '1080P'])
      await page.locator('#config-layer .dp-choice[data-key="resolution"][data-value="1080p"]').click()
      await page.waitForTimeout(700)
      expect(posts.length).toBe(afterImage + 1)

      // 音频节点：2 个字段（音色文本 + TTS 模型），改音色。
      await addNode(page, 'audio')
      await page.locator('#config-layer.is-on[data-node="audio"]').waitFor({ timeout: 10_000 })
      expect(await page.locator('#config-layer .dp-field').count()).toBe(2)
      for (const key of ['ttsModel', 'voice']) {
        expect(await page.locator(`#config-layer [data-key="${key}"]`).count(), `audio.${key}`).toBe(1)
      }
      await page.locator('#config-layer [data-key="voice"]').fill('probe-voice')
      await page.waitForTimeout(700)
      expect(posts.length).toBe(afterImage + 2)

      // 节点内联控件（视频超清）与配置层同一写入口：一次 change 只增一次请求。
      // 已存在的节点再“添加”一次只会把视口对准它，节点本身不出画布。
      await addNode(page, 'video')
      await page.locator('[data-node="video"] [data-node-config="video"][data-key="superResolution"]')
        .selectOption('on')
      await page.waitForTimeout(700)
      expect(posts.length).toBe(afterImage + 3)

      const last = posts.at(-1) as {
        projectId?: string
        configs?: Record<string, Record<string, Record<string, unknown>>>
      }
      expect(last.projectId).toBe(id)
      expect(last.configs?.image?.image?.ratio).toBe('9:16')
      expect(last.configs?.video?.video?.resolution).toBe('1080p')
      expect(last.configs?.video?.video?.superResolution).toBe('on')
      expect(last.configs?.audio?.audio?.voice).toBe('probe-voice')
      // 每次快照都带齐此前节点的值：不存在“只写当前节点”导致的互相覆盖请求。
      const first = posts[0] as { configs?: Record<string, Record<string, Record<string, unknown>>> }
      expect(first.configs?.image?.image?.ratio).toBe('9:16')
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 150_000)

  it('compose 节点点击 720P/1080P 提交 kind=compose 与对应分辨率', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      const id = await seedProject({ title: '画布合成探针', video: true })
      await openPanel(page)
      await openProjectViaList(page, id)
      await addNode(page, 'compose')
      await page.locator('[data-node="compose"] .cv-node-head').click()

      // 截获合成请求：只断言请求体，不真正跑 ffmpeg。
      const bodies: Array<Record<string, unknown>> = []
      await page.route('**/api/drama/media', async (route) => {
        bodies.push(route.request().postDataJSON() as Record<string, unknown>)
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ job: { id: 'compose-probe', type: '合成成片' } }),
        })
      })

      const oneK = page.locator('[data-node="compose"] [data-kind="compose"][data-resolution="1080p"]')
      expect(await oneK.isEnabled()).toBe(true)
      await oneK.click()
      await expect.poll(() => bodies.length, { timeout: 10_000 }).toBe(1)
      expect(bodies[0]?.kind).toBe('compose')
      expect(bodies[0]?.resolution).toBe('1080p')
      expect(bodies[0]?.projectId).toBe(id)

      await page.locator('[data-node="compose"] [data-kind="compose"][data-resolution="720p"]').click()
      await expect.poll(() => bodies.length, { timeout: 10_000 }).toBe(2)
      expect(bodies[1]?.kind).toBe('compose')
      expect(bodies[1]?.resolution).toBe('720p')
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 150_000)

  it('生成任务 SSE 被拒时回退 /status 轮询，终态只处理一次且无 pageerror', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      const id = await seedProject({ title: '画布 SSE 回退探针', video: true })
      await openPanel(page)
      await openProjectViaList(page, id)
      await addNode(page, 'compose')
      await page.locator('[data-node="compose"] .cv-node-head').click()

      let events = 0
      const statusCalls: string[] = []
      // SSE 入口被拒（404）→ 面板应降级到既有 /status 轮询，并在终态后停止。
      await page.route('**/api/creation/v1/jobs/*/events', (route) => {
        events += 1
        return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not found"}' })
      })
      await page.route(/\/api\/drama\/status\?jobId=/, (route) => {
        statusCalls.push(new URL(route.request().url()).searchParams.get('jobId') ?? '')
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ job: { id: 'sse-fallback', type: '合成成片', status: 'failed', detail: '探针合成失败' } }),
        })
      })
      await page.route('**/api/drama/media', route => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ job: { id: 'sse-fallback', type: '合成成片' } }),
      }))

      await page.locator('[data-node="compose"] [data-kind="compose"][data-resolution="1080p"]').click()
      await expect.poll(() => events, { timeout: 15_000 }).toBeGreaterThan(0)
      await expect.poll(() => statusCalls.length, { timeout: 30_000 }).toBeGreaterThan(0)
      expect(statusCalls[0]).toBe('sse-fallback')
      // 终态之后继续等一拍：不应再有新的 /status 请求（终态闸门只放行一次）。
      const settled = statusCalls.length
      await page.waitForTimeout(2500)
      expect(statusCalls.length).toBe(settled)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 150_000)

  it('style 节点就地编辑：展开表单、改类型并保存（POST /style）', async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      const id = await seedProject({ title: '画布风格探针' })
      await openPanel(page)
      await openProjectViaList(page, id)
      await addNode(page, 'style')
      await page.locator('[data-node="style"] .cv-node-head').click()
      await page.locator('[data-node="style"] [data-act="style-toggle"]').click()
      await page.locator('#style-genre').waitFor({ timeout: 10_000 })
      for (const fieldId of ['style-aspect', 'style-episodes', 'style-beats', 'style-genre']) {
        expect(await page.locator(`#${fieldId}`).count(), fieldId).toBe(1)
      }
      expect(await page.locator('#style-aspect').inputValue()).toBe('9:16')

      const posts = recordPosts(page, '/api/drama/style')
      await page.locator('#style-genre').fill('画布探针类型')
      await expect.poll(async () => await page.locator('[data-style-status]').innerText(), { timeout: 10_000 })
        .toBe('有未保存的修改')
      await page.locator('[data-node="style"] [data-act="style-save"]').click()
      await expect.poll(async () => await page.locator('[data-style-status]').innerText(), { timeout: 15_000 })
        .toBe('风格已保存')
      expect(posts).toHaveLength(1)
      expect(posts[0]?.projectId).toBe(id)
      expect(posts[0]?.genre).toBe('画布探针类型')
      expect(posts[0]?.aspectRatio).toBe('9:16')

      const persisted = await scaffold.hostFetch(`/api/drama/project?id=${encodeURIComponent(id)}`)
        .then(response => response.json()) as { detail?: { style?: { genre?: string } } }
      expect(persisted.detail?.style?.genre).toBe('画布探针类型')
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 150_000)

  it('任务页签打开，并展示本项目最近失败的合成任务与原错误', async (context) => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      const id = await seedProject({ title: '画布任务探针' })
      await openPanel(page)
      // 空项目合成：服务端立即失败（还没有视频片段）。不依赖 ffmpeg / 媒体 Key。
      const started = await scaffold.hostFetch('/api/drama/media', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: id, kind: 'compose' }),
      })
      const reply = await started.json() as { job?: { id?: string }; error?: string }
      if (!reply.job?.id) context.skip(`后台任务不可用：${reply.error ?? '未返回 job'}`)
      if (!reply.job?.id) return
      await expect.poll(async () => {
        const state = await scaffold.hostFetch('/api/drama').then(response => response.json()) as {
          jobs?: Array<{ projectId?: string; status?: string; label?: string }>
        }
        return (state.jobs ?? []).find(job => job.projectId === id && /合成成片/.test(job.label ?? ''))?.status ?? 'missing'
      }, { timeout: 30_000 }).toBe('failed')

      await openProjectViaList(page, id)
      await page.locator('#app [data-act="tab"][data-tab="tasks"]').click()
      const failure = page.locator('#app .task-row.is-failed')
      await failure.first().waitFor({ timeout: 15_000 })
      await page.getByRole('heading', { name: '任务', exact: true }).waitFor()
      expect(await page.locator('#app').innerText()).toContain('最近失败 / 已取消')
      const text = await failure.first().innerText()
      expect(text).toContain('合成成片')
      expect(text).toContain('失败')
      expect(text).toContain('还没有视频片段')
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 150_000)

  it('AI 剪映自动化页面表单字段与「生成分镜方案」按钮齐全', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: ZH_BROWSER_LOCALE })
    const tripwire = watchConsole(page)
    try {
      await openPanel(page)
      await page.locator('#app [data-act="open-aipddcut-ai"]').click()
      await page.getByRole('heading', { name: 'AI 剪映自动化', exact: true }).waitFor({ timeout: 10_000 })
      // 默认落在模板库；没有「开始创作」页签，创建入口是「创建模板」。
      expect(await page.locator('.vcai-tab.active').innerText()).toMatch(/^模板库/)
      for (const tab of ['library', 'presets', 'drafts']) {
        expect(await page.locator(`#app [data-act="vc-tab"][data-tab="${tab}"]`).count(), tab).toBe(1)
      }
      expect(await page.locator('#app [data-act="vc-tab"][data-tab="create"]').count()).toBe(0)
      const createTemplate = page.locator('#app [data-act="vc-template-create"]')
      await createTemplate.waitFor({ timeout: 10_000 })
      expect(await page.locator('#vcai-brief').count()).toBe(0)
      await createTemplate.click()
      await page.locator('#vcai-brief').waitFor({ timeout: 10_000 })
      for (const fieldId of ['vcai-brief', 'vcai-media', 'vcai-aspect', 'vcai-style', 'vcai-duration', 'vcai-preview', 'vcai-open']) {
        expect(await page.locator(`#${fieldId}`).count(), fieldId).toBe(1)
      }
      expect(await page.locator('#vcai-aspect option').count()).toBe(7)
      expect(await page.locator('#vcai-style option').count()).toBe(3)
      expect(await page.locator('#vcai-duration').inputValue()).toBe('30')
      const plan = page.locator('#app [data-act="aipddcut-plan"]')
      expect(await plan.count()).toBe(1)
      expect(await plan.innerText()).toBe('生成分镜方案')
      // 方案未生成前不出现「生成草稿」，避免跳过规划直接跑。
      expect(await page.locator('#app [data-act="aipddcut-run"]').count()).toBe(0)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      await page.close()
    }
  }, 120_000)
})
