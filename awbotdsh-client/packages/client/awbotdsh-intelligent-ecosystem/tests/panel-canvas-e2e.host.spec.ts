// @vitest-environment jsdom
// 思维导图 / 流程图画布的浏览器级回归：把面板源码转译成浏览器脚本后 eval，
// 用 stub 的 fetch 顶替 /api/intelligent-work/daily/*，驱动真实的 DOM 事件。
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runScript = (source: string): void => {
  window.eval(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText)
}

async function flush (): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

function json (data: unknown): { ok: boolean; json: () => Promise<unknown> } {
  return { ok: true, json: async () => data }
}

type Call = { url: string; body: Record<string, unknown> | null }

const panelDir = (): string => {
  const dir = [
    resolve(process.cwd(), 'panel'),
    resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel'),
    resolve(process.cwd(), 'awbotdsh-client/packages/client/awbotdsh-intelligent-ecosystem/panel'),
  ].find(candidate => existsSync(join(candidate, 'app.ts')))
  if (!dir) throw new Error('panel directory not found')
  return dir
}

// 后端会返回的 SVG：节点带 data-id / data-x 等几何属性，画布交互依赖它们做命中测试。
// 节点包在 translate(offset) 组里，data-mm-offset-* 让面板把局部坐标换算成 SVG 根坐标。
const MAP_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="460" height="280"><g transform="translate(28 40)" data-mm-offset-x="28" data-mm-offset-y="40"><g data-id="root" data-x="10" data-y="90" data-w="160" data-h="60" class="mm-node"><rect x="10" y="90" width="160" height="60" fill="#2f6fed"/></g><g data-id="child" data-x="230" data-y="50" data-w="140" data-h="50" class="mm-node"><rect x="230" y="50" width="140" height="50" fill="#f2f5fb" stroke="#3d4b63"/></g><g data-id="child2" data-x="230" data-y="150" data-w="140" data-h="50" class="mm-node"><rect x="230" y="150" width="140" height="50" fill="#f2f5fb" stroke="#3d4b63"/></g></g></svg>'
const FLOW_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><g data-flow-node="a" data-x="40" data-y="40" data-w="160" data-h="60" class="fc-node"><rect x="40" y="40" width="160" height="60" fill="#fff" stroke="#3d4b63"/></g><g data-flow-node="b" data-x="300" data-y="200" data-w="160" data-h="60" class="fc-node"><rect x="300" y="200" width="160" height="60" fill="#fff" stroke="#3d4b63"/></g><path d="M 200 100 L 300 230" fill="none" stroke="transparent" stroke-width="12" data-flow-edge-hit="e1"/><path d="M 200 100 L 300 230" fill="none" stroke="#5b6475" stroke-width="1.8" data-flow-edge="e1"/><g data-flow-edge-label="e1" style="cursor:pointer"><rect x="220" y="155" width="60" height="22" rx="11" fill="#fff" stroke="#d8dde6"/><text x="250" y="171" font-size="12" fill="#3d4b63" text-anchor="middle" pointer-events="none">下一步</text></g></svg>'

// 连线标签偏移：后端把它持久化进 edge.labelOffset，再渲染进 SVG 的 data 属性。
let edgeLabelOffset: { x: number; y: number } | null = null
// 连线拐点：后端持久化进 edge.points，选中连线时渲染成 data-flow-waypoint 圆点。
let edgePoints: Array<{ x: number; y: number }> = []

const flowSvgMarkup = (): string => {
  let markup = FLOW_SVG
  if (edgeLabelOffset) {
    const { x, y } = edgeLabelOffset
    markup = markup.replace(
      'data-flow-edge-label="e1"',
      `data-flow-edge-label="e1" data-label-dx="${x}" data-label-dy="${y}" transform="translate(${x} ${y})"`,
    )
  }
  if (edgePoints.length) {
    const dots = edgePoints.map((point, index) => `<circle cx="${point.x}" cy="${point.y}" r="5" fill="#fff" stroke="#2f6fed" data-flow-waypoint="e1" data-waypoint-index="${index}" style="cursor:move"/>`).join('')
    markup = markup.replace('</svg>', `${dots}</svg>`)
  }
  return markup
}


const mapDoc = {
  version: 1, id: 'm1', title: '导图', revision: 1, createdAt: '', updatedAt: '',
  sheets: [{
    id: 's1', title: 'Sheet 1', structure: 'logic-right', theme: 'dawn',
    root: { id: 'root', text: '根', children: [{ id: 'child', text: '子' }, { id: 'child2', text: '子二' }] },
  }],
}

const flowDoc = {
  version: 1, id: 'f1', title: '流程图', revision: 1, width: 1200, height: 800, background: '#ffffff',
  nodes: [
    { id: 'a', shape: 'start', x: 40, y: 40, w: 160, h: 60, text: '开始' },
    { id: 'b', shape: 'process', x: 300, y: 200, w: 160, h: 60, text: '处理' },
  ],
  edges: [{ id: 'e1', from: 'a', to: 'b', router: 'orthogonal', label: '下一步' }], createdAt: '', updatedAt: '',
}

// 当前流程图文档：拖动标签 / 拐点后 edge 字段会跟着更新，模拟后端持久化。
const currentFlowDoc = (): Record<string, unknown> => ({
  ...flowDoc,
  edges: flowDoc.edges.map(edge => ({
    ...edge,
    ...(edgeLabelOffset ? { labelOffset: edgeLabelOffset } : {}),
    ...(edgePoints.length ? { points: edgePoints } : {}),
  })),
})

async function boot (): Promise<Call[]> {
  const dir = panelDir()
  const locales = await readFile(join(dir, 'locales.ts'), 'utf8')
  const daily = await readFile(join(dir, 'daily-views.ts'), 'utf8')
  const app = await readFile(join(dir, 'app.ts'), 'utf8')
  const calls: Call[] = []
  // 应用请求返回文档的最新版本（revision+1），模拟真实后端的乐观并发。
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null
    calls.push({ url, body })
    if (url.includes('/daily/state')) return json({ sources: [], enabledSources: [], account: { connected: false }, counts: {} })
    if (url.includes('/daily/account')) return json({ connected: false })
    if (url.includes('/daily/skills') || url.includes('/daily/knowledge-projects')) return json([])
    if (url.includes('/daily/mindmap/list')) return json([{ id: 'm1', title: '导图', sheetCount: 1, nodeCount: 2, updatedAt: '', hasThumbnail: false }])
    if (url.includes('/daily/mindmap/get')) return json(mapDoc)
    if (url.includes('/daily/mindmap/outline')) return json({ body: '# 根 {#root}\n- 子 {#child}' })
    if (url.includes('/daily/mindmap/svg')) return json({ svg: MAP_SVG })
    if (url.includes('/daily/mindmap/apply')) return json({ ...mapDoc, revision: mapDoc.revision + 1 })
    if (url.includes('/daily/flowchart/list')) return json([{ id: 'f1', title: '流程图', nodeCount: 2, edgeCount: 0, updatedAt: '', hasThumbnail: false }])
    if (url.includes('/daily/flowchart/get')) return json(currentFlowDoc())
    if (url.includes('/daily/flowchart/svg')) return json({ svg: flowSvgMarkup() })
    if (url.includes('/daily/flowchart/apply')) {
      const ops = (body?.ops ?? []) as Array<{ op: string; id?: string; patch?: { labelOffset?: { x: number; y: number }; points?: Array<{ x: number; y: number }> } }>
      for (const op of ops) {
        if (op.op !== 'updateEdge') continue
        if (op.patch?.labelOffset) edgeLabelOffset = op.patch.labelOffset
        if ('points' in (op.patch ?? {})) edgePoints = op.patch?.points ?? []
      }
      return json({ ...currentFlowDoc(), revision: flowDoc.revision + 1 })
    }
    return json({})
  }))
  vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
  vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
  window.history.pushState({}, '', '/intelligent-work/daily')
  runScript(locales)
  runScript(daily)
  runScript(app)
  await flush()
  return calls
}

const clickCard = (title: string): void => {
  const card = [...document.querySelectorAll<HTMLElement>('.feature-card')].find(node => node.querySelector('h3')?.textContent === title)
  if (!card) throw new Error('card missing: ' + title)
  card.querySelector('button')?.click()
}

const clickButton = (label: string): HTMLButtonElement => {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === label)
  if (!button) throw new Error('button missing: ' + label)
  button.click()
  return button
}

const pointer = (el: Element | Document, type: string, x: number, y: number, extra: Record<string, unknown> = {}): void => {
  const event = new Event(type, { bubbles: true }) as Event & Record<string, unknown>
  Object.assign(event, { clientX: x, clientY: y, button: 0, pointerId: 1, shiftKey: false, ...extra })
  el.dispatchEvent(event as Event)
}

beforeEach(() => {
  edgeLabelOffset = null
  edgePoints = []
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  // jsdom 没有布局：画布左上角固定为 (0,0)，让屏幕坐标与画布坐标相差一个已知平移量。
  Element.prototype.getBoundingClientRect = function () { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON () { return {} } } as DOMRect }
  // jsdom 不实现 SVGPoint：面板的坐标换算依赖它，这里给出最小等价实现（无缩放时恒等）。
  const proto = (window as unknown as { SVGSVGElement?: { prototype: Record<string, unknown> } }).SVGSVGElement?.prototype
  if (proto && typeof proto.createSVGPoint !== 'function') {
    proto.createSVGPoint = function () { return { x: 0, y: 0, matrixTransform () { return { x: this.x, y: this.y } } } }
    proto.getScreenCTM = function () { return { inverse () { return {} } } }
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.pushState({}, '', '/intelligent-work')
})

describe('mind map canvas interactions', () => {
  async function openMap (): Promise<Call[]> {
    const calls = await boot()
    await flush()
    clickCard('思维导图')
    await flush()
    clickButton('打开')
    await flush()
    return calls
  }

  it('selects a node, zooms with the wheel and pans in empty space', async () => {
    await openMap()
    let canvas = document.getElementById('mm-canvas')
    if (!canvas) throw new Error('canvas missing')
    let child = canvas.querySelector('[data-id="child"]')
    if (!child) throw new Error('child node missing')
    child.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flush()
    expect(document.body.textContent).toContain('子')
    // 选中会触发整页重渲染：后续操作一律重新取当前 DOM。
    canvas = document.getElementById('mm-canvas') as HTMLElement
    const width = Number.parseFloat((canvas.querySelector('svg') as SVGElement).style.width)
    // jsdom 的 WheelEvent 可能丢掉 deltaY：手动派发一个带该字段的普通事件；只有 Ctrl+滚轮才缩放。
    const wheel = new Event('wheel', { bubbles: true, cancelable: true }) as Event & { deltaY: number; clientX: number; clientY: number; ctrlKey: boolean }
    wheel.deltaY = -100
    wheel.clientX = 120
    wheel.clientY = 90
    wheel.ctrlKey = false
    canvas.dispatchEvent(wheel)
    // 普通滚轮不缩放。
    expect(Number.parseFloat((canvas.querySelector('svg') as SVGElement).style.width)).toBe(width)
    wheel.ctrlKey = true
    canvas.dispatchEvent(wheel)
    expect(Number.parseFloat((canvas.querySelector('svg') as SVGElement).style.width)).toBeGreaterThan(width)

    // 空白处普通拖动 = 平移（Shift/Alt 才是框选）；平移量叠加在当前视口偏移上。
    const beforePan = (document.getElementById('mm-canvas') as HTMLElement).querySelector('svg') as SVGElement
    const startTransform = beforePan.style.transform
    pointer(canvas, 'pointerdown', 5, 5)
    pointer(canvas, 'pointermove', 40, 30)
    const moved = (document.getElementById('mm-canvas') as HTMLElement).querySelector('svg') as SVGElement
    expect(moved.style.transform).not.toBe(startTransform)
    expect(moved.style.transform).toMatch(/translate\(/)
    pointer(canvas, 'pointerup', 40, 30)
  })

  it('double-click renames in place and saves through the apply endpoint', async () => {
    const calls = await openMap()
    const canvas = document.getElementById('mm-canvas')
    if (!canvas) throw new Error('canvas missing')
    const child = canvas.querySelector('[data-id="child"]')
    if (!child) throw new Error('child node missing')
    child.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }))
    await flush()
    const input = document.getElementById('mm-inline-input') as HTMLInputElement | null
    expect(input).toBeTruthy()
    if (!input) return
    input.value = '新名字'
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flush()
    const apply = calls.find(call => call.url.includes('/daily/mindmap/apply'))
    expect(apply?.body).toMatchObject({ ops: [{ op: 'update', id: 'child', patch: { text: '新名字' } }] })
  })

  it('keeps the context menu alive when a menu item is pressed and runs its action', async () => {
    const calls = await openMap()
    const child = document.querySelector('[data-id="child"]')
    if (!child) throw new Error('child node missing')
    child.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 }))
    await flush()
    const menu = document.getElementById('mm-context')
    if (!menu) throw new Error('context menu missing')
    const addChild = [...menu.querySelectorAll('button')].find(button => button.textContent === '添加子节点') as HTMLButtonElement | undefined
    if (!addChild) throw new Error('add child item missing')
    // 真实点击顺序是 pointerdown 先于 click：pointerdown 不能把菜单摘掉，否则 click 永远到不了按钮。
    addChild.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(document.getElementById('mm-context')).toBeTruthy()
    addChild.click()
    await flush()
    expect(document.getElementById('mm-context')).toBeNull()
    const call = calls.filter(item => item.url.includes('/daily/mindmap/apply')).pop()
    const ops = (call?.body?.ops ?? []) as Array<{ op: string; parentId?: string }>
    expect(ops[0]).toMatchObject({ op: 'add', parentId: 'child' })
  })

  it('makes a dragged node a child of the node it is dropped on', async () => {
    const calls = await openMap()
    const box = document.getElementById('mm-canvas') as HTMLElement
    const child = box.querySelector('[data-id="child"]')
    if (!child) throw new Error('child node missing')
    // 根坐标系里：child 在 (258..398, 90..140)，child2 在 (258..398, 190..240)。
    pointer(child, 'pointerdown', 300, 110)
    pointer(box, 'pointermove', 300, 215)
    const targetEl = box.querySelector('[data-id="child2"]')
    expect(targetEl?.hasAttribute('data-drop-target')).toBe(true)
    pointer(box, 'pointerup', 300, 215)
    await flush()
    const call = calls.filter(item => item.url.includes('/daily/mindmap/apply')).pop()
    const ops = (call?.body?.ops ?? []) as Array<{ op: string; id?: string; parentId?: string }>
    expect(ops[0]).toMatchObject({ op: 'move', id: 'child', parentId: 'child2' })
  })

  it('opens the structure picker with preview tiles', async () => {
    await openMap()
    const trigger = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => (node.textContent || '').startsWith('结构：'))
    if (!trigger) throw new Error('structure trigger missing')
    trigger.click()
    await flush()
    const tiles = document.querySelectorAll<HTMLButtonElement>('.option-tile')
    expect(tiles.length).toBe(12)
    expect(document.querySelector('.option-tile svg')).toBeTruthy()
  })

  it('gives every structure tile an SVG preview and marks only the current one pressed', async () => {
    await openMap()
    const trigger = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => (node.textContent || '').startsWith('结构：'))
    if (!trigger) throw new Error('structure trigger missing')
    trigger.click()
    await flush()
    const tiles = [...document.querySelectorAll<HTMLButtonElement>('.option-tile')]
    expect(tiles.length).toBe(12)
    for (const tile of tiles) expect(tile.querySelector('svg')).toBeTruthy()
    const pressed = tiles.filter(tile => tile.getAttribute('aria-pressed') === 'true')
    // 文档结构是 logic-right：只有「逻辑图（右）」这一块是按下态，并带 ✓ 角标。
    expect(pressed.length).toBe(1)
    expect(pressed[0]?.textContent).toContain('逻辑图（右）')
    expect(pressed[0]?.querySelector('.option-check')).toBeTruthy()
    // 每块下方还有节点数示例。
    expect(tiles[0]?.querySelector('.option-hint')?.textContent).toMatch(/\d+/)
  })

  it('keeps the panel theme swatches in sync with the host theme table', async () => {
    const dir = panelDir()
    const daily = await readFile(join(dir, 'daily-views.ts'), 'utf8')
    const themeSource = await readFile(join(dir, '..', 'src', 'daily', 'mindmap', 'theme.ts'), 'utf8')
    // theme.ts 只有 import type（转译后擦除），可以按 CommonJS 求值取出 THEME_SWATCHES。
    const exports: Record<string, unknown> = {}
    const code = ts.transpileModule(themeSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
    new Function('exports', 'module', code)(exports, { exports })
    const host = exports.THEME_SWATCHES as Record<string, { background: string; rootFill: string; nodeFill: string; text: string; palette: string[] }>
    expect(Object.keys(host)).toEqual(['dawn', 'classic', 'forest', 'ocean', 'mono', 'dark'])
    const start = daily.indexOf('var MAP_THEME_SWATCHES = {')
    const end = daily.indexOf('var MAP_THEMES =', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const panelTable = daily.slice(start, end)
    for (const [id, swatch] of Object.entries(host)) {
      const block = panelTable.match(new RegExp(id + ': \\{([\\s\\S]*?)\\n      \\},'))
      expect(block, 'missing panel swatch for ' + id).toBeTruthy()
      const text = block?.[1] ?? ''
      for (const color of [swatch.background, swatch.rootFill, swatch.nodeFill, swatch.text, ...swatch.palette]) {
        expect(text).toContain(color)
      }
    }
  })

  it('closes the theme dialog and requests setTheme for the picked theme', async () => {
    const calls = await openMap()
    const trigger = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => (node.textContent || '').startsWith('主题：'))
    if (!trigger) throw new Error('theme trigger missing')
    trigger.click()
    await flush()
    const tiles = document.querySelectorAll<HTMLButtonElement>('.option-tile')
    expect(tiles.length).toBe(6)
    tiles[1]?.click()
    await flush()
    expect((document.getElementById('modal-root') as HTMLElement).innerHTML).toBe('')
    const call = calls.filter(item => item.url.includes('/daily/mindmap/apply')).pop()
    const ops = (call?.body?.ops ?? []) as Array<{ op: string; theme?: string }>
    expect(ops[0]).toMatchObject({ op: 'setTheme', theme: 'classic' })
  })

  it('applies and clears node style from the inspector', async () => {
    const calls = await openMap()
    const child = document.querySelector('[data-id="child"]')
    if (!child) throw new Error('child node missing')
    child.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flush()
    const bold = document.getElementById('mm-style-bold') as HTMLInputElement | null
    if (!bold) throw new Error('style field missing')
    bold.checked = true
    bold.dispatchEvent(new Event('change'))
    // 自动保存有 900ms 防抖：等待后检查请求。
    await new Promise(resolve => setTimeout(resolve, 1000))
    await flush()
    const applied = calls.filter(call => call.url.includes('/daily/mindmap/apply')).pop()
    const ops = (applied?.body?.ops ?? []) as Array<{ patch?: { style?: Record<string, unknown> } }>
    expect(ops[0]?.patch?.style).toMatchObject({ bold: true })

    const clear = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === '清除样式')
    if (!clear) throw new Error('clear style button missing')
    clear.click()
    await flush()
    const cleared = calls.filter(call => call.url.includes('/daily/mindmap/apply')).pop()
    const clearOps = (cleared?.body?.ops ?? []) as Array<{ patch?: { style?: unknown } }>
    expect(clearOps[0]?.patch?.style).toBeNull()
  })

  it('applies the theme picked from the theme dialog', async () => {
    const calls = await openMap()
    const trigger = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => (node.textContent || '').startsWith('主题：'))
    if (!trigger) throw new Error('theme trigger missing')
    trigger.click()
    await flush()
    const tiles = document.querySelectorAll<HTMLButtonElement>('.option-tile')
    expect(tiles.length).toBeGreaterThan(1)
    tiles[1]?.click()
    await flush()
    const call = calls.filter(item => item.url.includes('/daily/mindmap/apply')).pop()
    const ops = (call?.body?.ops ?? []) as Array<{ op: string; theme?: string }>
    expect(ops[0]?.op).toBe('setTheme')
    expect(ops[0]?.theme).toBeTruthy()
  })

  it('fits the map to the canvas on open and on the fit button', async () => {
    await openMap()
    // 打开后画布已按容器宽度自适应：SVG 被显式设了像素宽度，缩放处于合理范围。
    const canvas = document.getElementById('mm-canvas')
    if (!canvas) throw new Error('canvas missing')
    const svg = canvas.querySelector('svg') as SVGElement
    expect(svg).toBeTruthy()
    expect(svg.style.width).toBeTruthy()
    const opened = Number.parseFloat(svg.style.width)
    expect(Number.isFinite(opened)).toBe(true)
    expect(opened).toBeGreaterThan(0)
    // jsdom 没有布局：容器 clientWidth 恒为 0，自适应计算回退为 1（不除零），
    // 所以 SVG 宽度就等于后端给的自然宽度，且由缩放推出的宽度落在夹取范围内。
    const natural = Number(svg.getAttribute('width'))
    expect(opened).toBe(natural)
    const zoom = opened / natural
    expect(zoom).toBeGreaterThanOrEqual(0.4)
    expect(zoom).toBeLessThanOrEqual(1.5)
    // 「适配」按钮复用同一计算：再点一次结果不变，且不抛错。
    clickButton('适配')
    await flush()
    const again = document.getElementById('mm-canvas')?.querySelector('svg') as SVGElement
    expect(Number.parseFloat(again.style.width)).toBe(opened)
    expect(again.style.transform).toContain('translate(0px,0px)')
  })

  it('remembers the last export format', async () => {    await openMap()
    const exportButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === '导出')
    if (!exportButton) throw new Error('export button missing')
    exportButton.click()
    await flush()
    const select = document.getElementById('mm-export-format') as HTMLSelectElement | null
    if (!select) throw new Error('export select missing')
    select.value = 'pdf'
    select.dispatchEvent(new Event('change'))
    const modalRoot = document.getElementById('modal-root') as HTMLElement
    modalRoot.innerHTML = ''
    exportButton.click()
    await flush()
    const again = document.getElementById('mm-export-format') as HTMLSelectElement | null
    expect(again?.value).toBe('pdf')
  })
})

describe('flowchart canvas interactions', () => {
  async function openFlow (): Promise<Call[]> {
    const calls = await boot()
    await flush()
    clickCard('流程图')
    await flush()
    clickButton('打开')
    await flush()
    return calls
  }

  it('drags a node with snapping and persists the move', async () => {
    const calls = await openFlow()
    const canvas = document.getElementById('fc-canvas')
    if (!canvas) throw new Error('flow canvas missing')
    const node = canvas.querySelector('[data-flow-node="a"]')
    if (!node) throw new Error('flow node missing')
    // 拖到与 b 左边缘接近的位置，触发吸附参考线。
    pointer(node, 'pointerdown', 100, 70)
    pointer(canvas, 'pointermove', 360, 230)
    expect(document.getElementById('fc-canvas')?.querySelector('.fc-guide')).toBeTruthy()
    pointer(canvas, 'pointerup', 360, 230)
    await flush()
    const move = calls.find(call => call.url.includes('/daily/flowchart/apply'))
    const ops = (move?.body?.ops ?? []) as Array<{ op: string }>
    expect(ops[0]?.op).toBe('moveNode')
  })

  it('keeps the canvas when an edge is selected and reconnects its endpoint', async () => {
    const calls = await openFlow()
    const canvas = document.getElementById('fc-canvas')
    if (!canvas) throw new Error('flow canvas missing')
    const hit = canvas.querySelector('[data-flow-edge-hit="e1"]')
    if (!hit) throw new Error('edge hit area missing')
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flush()
    // 选中连线后画布必须还在，且检查器切换到连线。
    const after = document.getElementById('fc-canvas')
    expect(after?.querySelector('svg')).toBeTruthy()
    expect(after?.querySelector('[data-flow-edge="e1"]')).toBeTruthy()
    expect(document.body.textContent).toContain('连线文字')

    // 点标签同样能选中连线（标签在最上层，不能吞点击）。
    const label = after?.querySelector('[data-flow-edge-label="e1"] rect')
    if (!label) throw new Error('edge label missing')
    label.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flush()
    expect(document.body.textContent).toContain('连线文字')

    // 改终点：点「改终点」后点节点 b。
    const reconnect = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === '改终点')
    if (!reconnect) throw new Error('reconnect button missing')
    reconnect.click()
    await flush()
    const target = document.getElementById('fc-canvas')?.querySelector('[data-flow-node="b"]')
    if (!target) throw new Error('target node missing')
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flush()
    const call = calls.filter(item => item.url.includes('/daily/flowchart/apply')).pop()
    const ops = (call?.body?.ops ?? []) as Array<{ op: string; id?: string; patch?: { to?: string } }>
    expect(ops[0]).toMatchObject({ op: 'updateEdge', id: 'e1', patch: { to: 'b' } })
  })

  it('draws an edge by dragging from a port arrow onto another node', async () => {
    const calls = await openFlow()
    // 选中节点 a，四周出现箭头手柄。
    const node = document.getElementById('fc-canvas')?.querySelector('[data-flow-node="a"]')
    if (!node) throw new Error('node a missing')
    node.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flush()
    const handles = document.querySelectorAll('.fc-port-handle')
    expect(handles.length).toBe(4)
    // 松开位置命中节点 b：用 elementFromPoint 的桩模拟。
    const targetB = document.getElementById('fc-canvas')?.querySelector('[data-flow-node="b"]') ?? null
    const original = document.elementFromPoint
    document.elementFromPoint = () => targetB
    try {
      const right = handles[1] as HTMLElement
      pointer(right, 'pointerdown', 200, 100)
      pointer(document, 'pointermove', 360, 230)
      pointer(document, 'pointerup', 360, 230)
    } finally {
      document.elementFromPoint = original
    }
    await flush()
    const call = calls.filter(item => item.url.includes('/daily/flowchart/apply')).pop()
    const ops = (call?.body?.ops ?? []) as Array<{ op: string; edge?: { from: string; to: string; fromPort?: string } }>
    expect(ops[0]?.op).toBe('addEdge')
    expect(ops[0]?.edge).toMatchObject({ from: 'a', to: 'b', fromPort: 'right' })
  })

  it('applies a fill color to the selected node from the style panel', async () => {
    const calls = await openFlow()
    const node = document.getElementById('fc-canvas')?.querySelector('[data-flow-node="a"]')
    if (!node) throw new Error('node a missing')
    node.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flush()
    clickButton('样式')
    await flush()
    const swatch = document.querySelector('.fc-swatch') as HTMLButtonElement | null
    if (!swatch) throw new Error('swatch missing')
    swatch.click()
    await flush()
    const call = calls.filter(item => item.url.includes('/daily/flowchart/apply')).pop()
    const ops = (call?.body?.ops ?? []) as Array<{ op: string; patch?: { fill?: string } }>
    expect(ops[0]?.op).toBe('updateNode')
    expect(ops[0]?.patch?.fill).toBeTruthy()
  })

  it('creates an edge in connect mode by clicking two nodes', async () => {
    const calls = await openFlow()
    clickButton('连线')
    await flush()
    const clickNode = (id: string): void => {
      const el = document.getElementById('fc-canvas')?.querySelector(`[data-flow-node="${id}"]`)
      if (!el) throw new Error('node missing: ' + id)
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    }
    clickNode('a')
    await flush()
    clickNode('b')
    await flush()
    const call = calls.filter(item => item.url.includes('/daily/flowchart/apply')).pop()
    const ops = (call?.body?.ops ?? []) as Array<{ op: string; edge?: { from: string; to: string } }>
    expect(ops[0]?.op).toBe('addEdge')
    expect(ops[0]?.edge).toMatchObject({ from: 'a', to: 'b' })
  })

  it('adds a bend point to the selected edge', async () => {
    const calls = await openFlow()
    const hit = document.getElementById('fc-canvas')?.querySelector('[data-flow-edge-hit="e1"]')
    if (!hit) throw new Error('edge hit area missing')
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flush()
    clickButton('加拐点')
    await flush()
    const call = calls.filter(item => item.url.includes('/daily/flowchart/apply')).pop()
    const ops = (call?.body?.ops ?? []) as Array<{ op: string; patch?: { points?: Array<{ x: number; y: number }> } }>
    expect(ops[0]?.op).toBe('updateEdge')
    expect(ops[0]?.patch?.points?.length).toBe(1)
  })

  it('deletes a bend point on double click and clears points when the last one goes', async () => {
    const calls = await openFlow()
    let hit = document.getElementById('fc-canvas')?.querySelector('[data-flow-edge-hit="e1"]')
    if (!hit) throw new Error('edge hit area missing')
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flush()
    clickButton('加拐点')
    await flush()
    const added = calls.filter(item => item.url.includes('/daily/flowchart/apply')).pop()
    const addedOps = (added?.body?.ops ?? []) as Array<{ patch?: { points?: Array<{ x: number; y: number }> } }>
    expect(addedOps[0]?.patch?.points?.length).toBe(1)
    // 后端已持久化一个拐点，重渲染后画布上出现可双击的操作点。
    const dot = document.getElementById('fc-canvas')?.querySelector('[data-flow-waypoint="e1"]')
    if (!dot) throw new Error('waypoint dot missing')
    dot.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }))
    await flush()
    const removed = calls.filter(item => item.url.includes('/daily/flowchart/apply')).pop()
    const removedOps = (removed?.body?.ops ?? []) as Array<{ op: string; id?: string; patch?: { points?: unknown } }>
    expect(removedOps[0]?.op).toBe('updateEdge')
    expect(removedOps[0]?.id).toBe('e1')
    // 删掉最后一个拐点时请求里的 points 为空（空数组或 undefined），后端归一化后字段消失。
    const points = removedOps[0]?.patch?.points
    expect(points === undefined || (Array.isArray(points) && points.length === 0)).toBe(true)
  })

  it('inserts a bend point where the edge path is double clicked', async () => {
    const calls = await openFlow()
    const hit = document.getElementById('fc-canvas')?.querySelector('[data-flow-edge-hit="e1"]')
    if (!hit) throw new Error('edge hit area missing')
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2, clientX: 250, clientY: 160 }))
    await flush()
    const call = calls.filter(item => item.url.includes('/daily/flowchart/apply')).pop()
    const ops = (call?.body?.ops ?? []) as Array<{ op: string; id?: string; patch?: { points?: Array<{ x: number; y: number }> } }>
    expect(ops[0]?.op).toBe('updateEdge')
    expect(ops[0]?.id).toBe('e1')
    expect(ops[0]?.patch?.points?.length).toBe(1)
  })

  it('shows the bend point count and clears all bend points from the inspector', async () => {
    // 后端已有两个拐点：打开文档时 SVG 与文档都带上它们。
    edgePoints = [{ x: 240, y: 160 }, { x: 260, y: 190 }]
    const calls = await openFlow()
    const hit = document.getElementById('fc-canvas')?.querySelector('[data-flow-edge-hit="e1"]')
    if (!hit) throw new Error('edge hit area missing')
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flush()
    // 打开时后端已返回两个拐点：检查器显示数量。
    expect(document.getElementById('fc-waypoint-count')?.textContent).toContain('2')
    clickButton('清空拐点')
    await flush()
    const call = calls.filter(item => item.url.includes('/daily/flowchart/apply')).pop()
    const ops = (call?.body?.ops ?? []) as Array<{ op: string; patch?: { points?: unknown } }>
    expect(ops[0]?.op).toBe('updateEdge')
    expect(ops[0]?.patch?.points ?? []).toEqual([])
  })

  it('shows the coordinates while a bend point is dragged', async () => {
    edgePoints = [{ x: 240, y: 160 }]
    await openFlow()
    const hit = document.getElementById('fc-canvas')?.querySelector('[data-flow-edge-hit="e1"]')
    if (!hit) throw new Error('edge hit area missing')
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flush()
    const canvas = document.getElementById('fc-canvas') as HTMLElement
    const dot = canvas.querySelector('[data-flow-waypoint="e1"]')
    if (!dot) throw new Error('waypoint dot missing')
    pointer(dot, 'pointerdown', 240, 160)
    pointer(canvas, 'pointermove', 270, 190)
    const hint = canvas.querySelector('.fc-waypoint-hint')
    expect(hint?.textContent).toContain('270')
    expect(hint?.textContent).toContain('190')
    pointer(canvas, 'pointerup', 270, 190)
    await flush()
    expect(canvas.querySelector('.fc-waypoint-hint')).toBeNull()
  })

  it('reconnects an edge endpoint by dragging its handle onto a node', async () => {
    const calls = await openFlow()
    const hit = document.getElementById('fc-canvas')?.querySelector('[data-flow-edge-hit="e1"]')
    if (!hit) throw new Error('edge hit area missing')
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flush()
    const handles = document.querySelectorAll('.fc-endpoint-handle')
    expect(handles.length).toBe(2)
    const targetB = document.getElementById('fc-canvas')?.querySelector('[data-flow-node="b"]') ?? null
    const original = document.elementFromPoint
    document.elementFromPoint = () => targetB
    try {
      pointer(handles[0] as HTMLElement, 'pointerdown', 100, 100)
      pointer(document, 'pointermove', 300, 200)
      pointer(document, 'pointerup', 300, 200)
    } finally {
      document.elementFromPoint = original
    }
    await flush()
    const call = calls.filter(item => item.url.includes('/daily/flowchart/apply')).pop()
    const ops = (call?.body?.ops ?? []) as Array<{ op: string; id?: string; patch?: { from?: string } }>
    expect(ops[0]).toMatchObject({ op: 'updateEdge', id: 'e1', patch: { from: 'b' } })
  })

  it('opens the template library with template cards', async () => {
    await boot()
    clickCard('流程图')
    await flush()
    clickButton('模板库')
    await flush()
    const cards = [...document.querySelectorAll<HTMLElement>('.feature-card')].map(card => card.querySelector('h3')?.textContent)
    expect(cards).toEqual(expect.arrayContaining(['基础流程', '审批流程', '泳道流程', '顺序步骤', '系统交互', '空白画布']))
  })

  it('opens the shortcuts help from the toolbar', async () => {
    await openFlow()
    clickButton('快捷键')
    await flush()
    const text = document.getElementById('modal-root')?.textContent || ''
    expect(text).toContain('撤销')
    expect(text).toContain('Ctrl+Z')
  })

  it('highlights matching nodes while searching', async () => {
    await openFlow()
    const input = [...document.querySelectorAll<HTMLInputElement>('input.mm-search')].pop()
    if (!input) throw new Error('search input missing')
    input.value = '处理'
    input.dispatchEvent(new Event('input'))
    await flush()
    expect(document.getElementById('fc-search-count')?.textContent).toContain('1')
    const matched = [...document.querySelectorAll('[data-flow-node]')].filter(el => {
      const shape = el.querySelector('rect, path, circle, ellipse')
      return shape?.getAttribute('stroke') === '#f2a900'
    })
    expect(matched).toHaveLength(1)
    expect(matched[0]?.getAttribute('data-flow-node')).toBe('b')
  })

  it('multi-selects with shift and groups the selection', async () => {
    const calls = await openFlow()
    const canvas = document.getElementById('fc-canvas')
    if (!canvas) throw new Error('flow canvas missing')
    const a = canvas.querySelector('[data-flow-node="a"]')
    const b = canvas.querySelector('[data-flow-node="b"]')
    if (!a || !b) throw new Error('flow nodes missing')
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    await flush()
    b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, shiftKey: true }))
    await flush()
    expect(document.body.textContent).toContain('处理')
    clickButton('编组')
    await flush()
    const call = calls.find(item => item.url.includes('/daily/flowchart/apply'))
    const ops = (call?.body?.ops ?? []) as Array<{ op: string; ids?: string[] }>
    expect(ops[0]?.op).toBe('groupNodes')
    expect(ops[0]?.ids).toEqual(expect.arrayContaining(['a', 'b']))
  })

  it('drags an edge label and persists its offset', async () => {
    const calls = await openFlow()
    const canvas = document.getElementById('fc-canvas')
    if (!canvas) throw new Error('flow canvas missing')
    const label = canvas.querySelector('[data-flow-edge-label="e1"]')
    if (!label) throw new Error('edge label missing')
    pointer(label, 'pointerdown', 250, 166)
    pointer(canvas, 'pointermove', 290, 180)
    // 拖动中标签就地平移，不发请求。
    expect(label.getAttribute('data-label-dx')).toBe('40')
    expect(label.getAttribute('data-label-dy')).toBe('14')
    pointer(canvas, 'pointerup', 290, 180)
    await flush()
    const call = calls.filter(item => item.url.includes('/daily/flowchart/apply')).pop()
    const ops = (call?.body?.ops ?? []) as Array<{ op: string; id?: string; patch?: { labelOffset?: { x: number; y: number } } }>
    expect(ops[0]?.op).toBe('updateEdge')
    expect(ops[0]?.id).toBe('e1')
    expect(ops[0]?.patch?.labelOffset).toEqual({ x: 40, y: 14 })
    // 重新渲染后标签位置反映偏移。
    const again = document.getElementById('fc-canvas')?.querySelector('[data-flow-edge-label="e1"]')
    expect(again?.getAttribute('data-label-dx')).toBe('40')
    expect(again?.getAttribute('data-label-dy')).toBe('14')
  })

  it('opens a node context menu, deletes from it and selects all from blank space', async () => {
    const calls = await openFlow()
    const canvas = document.getElementById('fc-canvas')
    if (!canvas) throw new Error('flow canvas missing')
    const node = canvas.querySelector('[data-flow-node="a"]')
    if (!node) throw new Error('flow node missing')
    node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 90, clientY: 70 }))
    await flush()
    const menu = document.getElementById('fc-context')
    expect(menu).toBeTruthy()
    const labels = [...(menu?.querySelectorAll('.mm-ctx-item') ?? [])].map(item => item.textContent)
    expect(labels).toContain('删除')
    const remove = [...(menu?.querySelectorAll<HTMLButtonElement>('.mm-ctx-item') ?? [])].find(item => item.textContent === '删除')
    remove?.click()
    await flush()
    // 菜单点完即关闭。
    expect(document.getElementById('fc-context')).toBeNull()
    const removeCall = calls.filter(call => call.url.includes('/daily/flowchart/apply')).pop()
    const ops = (removeCall?.body?.ops ?? []) as Array<{ op: string; id?: string }>
    expect(ops[0]).toMatchObject({ op: 'removeNode', id: 'a' })

    // 空白处右键：出现「全选」，点完节点全部进多选。
    const blankCanvas = document.getElementById('fc-canvas')
    if (!blankCanvas) throw new Error('flow canvas missing after delete')
    blankCanvas.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 380 }))
    await flush()
    const blankMenu = document.getElementById('fc-context')
    const all = [...(blankMenu?.querySelectorAll<HTMLButtonElement>('.mm-ctx-item') ?? [])].find(item => item.textContent === '全选')
    expect(all).toBeTruthy()
    all?.click()
    await flush()
    // 多选后检查器展示最后一个被选节点的文本（处理），且编组按钮对多选生效。
    expect(document.body.textContent).toContain('处理')
    clickButton('编组')
    await flush()
    const groupCall = calls.filter(call => call.url.includes('/daily/flowchart/apply')).pop()
    const groupOps = (groupCall?.body?.ops ?? []) as Array<{ op: string; ids?: string[] }>
    expect(groupOps[0]?.op).toBe('groupNodes')
    expect(groupOps[0]?.ids).toEqual(expect.arrayContaining(['a', 'b']))
  })

  it('copies a node and pastes it from the blank-space menu', async () => {
    const calls = await openFlow()
    const node = document.getElementById('fc-canvas')?.querySelector('[data-flow-node="a"]')
    if (!node) throw new Error('flow node missing')
    node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 90, clientY: 70 }))
    await flush()
    const copy = [...(document.getElementById('fc-context')?.querySelectorAll<HTMLButtonElement>('.mm-ctx-item') ?? [])].find(item => item.textContent === '复制')
    copy?.click()
    await flush()
    const canvas = document.getElementById('fc-canvas')
    if (!canvas) throw new Error('flow canvas missing')
    canvas.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 380 }))
    await flush()
    const paste = [...(document.getElementById('fc-context')?.querySelectorAll<HTMLButtonElement>('.mm-ctx-item') ?? [])].find(item => item.textContent === '粘贴节点')
    paste?.click()
    await flush()
    const call = calls.filter(item => item.url.includes('/daily/flowchart/apply')).pop()
    const ops = (call?.body?.ops ?? []) as Array<{ op: string; node?: { id?: string; x: number; y: number; text: string } }>
    expect(ops[0]?.op).toBe('addNode')
    // 偏移 28,28 且带上新 id，不覆盖原节点。
    expect(ops[0]?.node?.x).toBe(68)
    expect(ops[0]?.node?.y).toBe(68)
    expect(ops[0]?.node?.id).toBeTruthy()
    expect(ops[0]?.node?.id).not.toBe('a')
  })

  it('closes the context menu on Escape', async () => {
    await openFlow()
    const node = document.getElementById('fc-canvas')?.querySelector('[data-flow-node="a"]')
    if (!node) throw new Error('flow node missing')
    node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 90, clientY: 70 }))
    await flush()
    expect(document.getElementById('fc-context')).toBeTruthy()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.getElementById('fc-context')).toBeNull()
  })

  it('opens an edge context menu with reconnect, bend point and delete', async () => {
    await openFlow()
    const hit = document.getElementById('fc-canvas')?.querySelector('[data-flow-edge-hit="e1"]')
    if (!hit) throw new Error('edge hit area missing')
    hit.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 220, clientY: 160 }))
    await flush()
    const labels = [...(document.getElementById('fc-context')?.querySelectorAll('.mm-ctx-item') ?? [])].map(item => item.textContent)
    expect(labels).toEqual(expect.arrayContaining(['改起点', '改终点', '加拐点', '样式', '删除']))
  })

  it('edits the edge label text on double click', async () => {
    const calls = await openFlow()
    const canvas = document.getElementById('fc-canvas')
    if (!canvas) throw new Error('flow canvas missing')
    const label = canvas.querySelector('[data-flow-edge-label="e1"]')
    if (!label) throw new Error('edge label missing')
    label.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }))
    await flush()
    const input = document.getElementById('fc-inline-input') as HTMLInputElement | null
    expect(input).toBeTruthy()
    if (!input) return
    input.value = '新标签'
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flush()
    const call = calls.filter(item => item.url.includes('/daily/flowchart/apply')).pop()
    const ops = (call?.body?.ops ?? []) as Array<{ op: string; id?: string; patch?: { label?: string } }>
    expect(ops[0]).toMatchObject({ op: 'updateEdge', id: 'e1', patch: { label: '新标签' } })
  })
})
