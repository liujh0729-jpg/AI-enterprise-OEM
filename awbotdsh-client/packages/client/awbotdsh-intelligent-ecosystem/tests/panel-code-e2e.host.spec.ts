// @vitest-environment jsdom
// 编程卡片的浏览器级回归：走与 panel.host.spec.ts 相同的夹具——把面板源码转译成浏览器脚本再 eval，
// 用 stub 的 fetch 顶替 /api/intelligent-work/daily/*，全程不连真实 Chrome / adb / 微信 / 网络。
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 面板源码是 TS 但不含模块语句：转译成浏览器脚本后再 eval。 */
const runScript = (source: string): void => {
  // 面板源不含 import/export，ESNext 与已弃用的 ModuleKind.None 产出完全一致。
  window.eval(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText)
}

async function flush (): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

function json (data: unknown): { ok: boolean; json: () => Promise<unknown> } {
  return { ok: true, json: async () => data }
}

type PanelCall = { url: string; method: string; body: Record<string, unknown> | null }

type FetchHandler = (url: string, call: PanelCall) => unknown

const panelDir = (): string => {
  const dir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
    .find(candidate => existsSync(join(candidate, 'app.ts')))
  if (!dir) throw new Error('panel directory not found for the coding panel suite')
  return dir
}

const buttonByText = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === text)

const requireButton = (text: string): HTMLButtonElement => {
  const button = buttonByText(text)
  if (!button) throw new Error(`button missing: ${text}`)
  return button
}

const toolTitles = (): Array<string | null | undefined> =>
  [...document.querySelectorAll<HTMLElement>('.feature-card')].map(node => node.querySelector('h3')?.textContent)

/** 从日常工作卡片工作台进入一张工具卡。 */
const openTool = (name: string): void => {
  const card = [...document.querySelectorAll<HTMLElement>('.feature-card')]
    .find(node => node.querySelector('h3')?.textContent === name)
  if (!card) throw new Error(`tool card missing: ${name}`)
  const action = card.querySelector('button')
  if (!action) throw new Error(`tool card action missing: ${name}`)
  action.click()
}

/**
 * 在 /intelligent-work/daily 落地，按 locales → daily-views → app 的顺序加载面板脚本。
 * fetch 全部由 handler 决定；未命中的请求回空对象，保证没有任何真实网络出口。
 */
async function bootDailyPanel (handler: FetchHandler, location = '/intelligent-work/daily'): Promise<PanelCall[]> {
  const dir = panelDir()
  const locales = await readFile(join(dir, 'locales.ts'), 'utf8')
  const daily = await readFile(join(dir, 'daily-views.ts'), 'utf8')
  const app = await readFile(join(dir, 'app.ts'), 'utf8')
  const calls: PanelCall[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    // 面板只会用字符串或 URL 调 fetch；显式分支，避免 Request 一类对象走默认 toString。
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
    const call: PanelCall = {
      url,
      method: init?.method || 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null,
    }
    calls.push(call)
    const answer = handler(url, call)
    return json(answer === undefined ? {} : answer)
  }))
  // 宿主下发的语言 / 会话消息由用例自己 dispatch；面板自身的 postMessage 只记调用，不真的投递。
  vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
  // 面板的 30s 轮询不属于本用例的观察对象，固定为空定时器，避免后台取数影响断言。
  vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
  window.history.pushState({}, '', location)
  runScript(locales)
  runScript(daily)
  runScript(app)
  await flush()
  return calls
}

/** 模拟宿主通过 iframe 下发消息；面板只接受同源且 source 为 parent 的消息。 */
const sendHostMessage = (data: unknown): void => {
  window.dispatchEvent(new MessageEvent('message', {
    data,
    origin: window.location.origin,
    source: window as unknown as MessageEventSource,
  }))
}

/** 模拟宿主通过 iframe 下发语言。 */
const setLocale = (locale: 'zh' | 'en'): void => {
  sendHostMessage({ type: 'awbotdsh-intelligent-work:locale', locale })
}

/** 一条可运行的 web 工程：build 属于已知脚本，npm run lint 属于需要二次确认的自定义命令。 */
const project = {
  id: 1,
  name: 'demo',
  path: 'D:/code/shop',
  kind: 'web',
  packageManager: 'npm',
  scripts: { build: 'npm run build' },
  customCommands: [],
}

const codeState = (patch: { projects?: unknown[]; runs?: unknown[]; env?: unknown[] } = {}): unknown => ({
  projects: patch.projects || [],
  runs: patch.runs || [],
  env: patch.env || [],
  capabilities: { shell: true, env: true },
})

/** 日常工作壳层（账号 / 数据源）与编程域无关的接口一律回空，避免真实数据影响断言。 */
const shellAnswer = (url: string): unknown => {
  if (url.includes('/daily/state')) return { sources: [], enabledSources: [], account: { connected: false }, counts: {} }
  if (url.includes('/daily/account')) return { connected: false }
  if (url.includes('/daily/skills') || url.includes('/daily/knowledge-projects')) return []
  return undefined
}

/** 进入编程卡片并选中工程，返回面板记录的请求。 */
async function openCodePanel (handler: FetchHandler): Promise<PanelCall[]> {
  const calls = await bootDailyPanel(handler)
  openTool('编程')
  await flush()
  const select = buttonByText('查看')
  if (!select) throw new Error('coding project select button missing')
  select.click()
  await flush()
  return calls
}

/** 点击工程主标签（工作区 / 运行 / AI 助手 / 逆向工程 等）。 */
const openCodeTab = async (label: string): Promise<void> => {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('.code-main-tab')]
    .find(node => node.textContent === label)
  if (!tab) throw new Error(`coding tab missing: ${label}`)
  tab.click()
  await flush()
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  vi.stubGlobal('fetch', vi.fn(async () => json({})))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.pushState({}, '', '/intelligent-work')
})

describe('coding card browser regression', () => {
  it('enters the coding card from daily work and binds a local project', async () => {
    let opened = false
    const calls = await bootDailyPanel((url) => {
      if (url.includes('/daily/code/state')) return codeState({ projects: opened ? [project] : [] })
      if (url.includes('/daily/code/templates')) return []
      if (url.includes('/daily/code/artifacts')) return []
      if (url.includes('/daily/code/scripts')) return [{ name: 'build', command: 'npm run build' }]
      if (url.includes('/daily/code/git')) return { repo: false, error: '' }
      if (url.includes('/daily/code/project/open')) {
        opened = true
        return project
      }
      return shellAnswer(url)
    })

    // 工作台卡片「编程」→ 编程工作台；此时还没有任何绑定的工程。
    expect(document.body.textContent).toContain('日常工作')
    expect(toolTitles()).toContain('编程')
    openTool('编程')
    await flush()
    expect(document.body.textContent).toContain('编程工作台')
    expect(document.body.textContent).toContain('打开已有工程')
    expect(document.body.textContent).toContain('还没有绑定工程')
    expect(document.body.textContent).toContain('编程工具链（环境监测）')

    // 填工程目录 → 绑定工程：POST 带绝对路径，成功后进入工程面板。
    const pathInput = document.getElementById('code-path') as HTMLInputElement | null
    if (!pathInput) throw new Error('project path input missing')
    pathInput.value = 'D:/code/shop'
    pathInput.dispatchEvent(new Event('change'))
    requireButton('绑定工程').click()
    await flush()

    const openCall = calls.find(call => call.url.includes('/daily/code/project/open'))
    expect(openCall?.method).toBe('POST')
    expect(openCall?.body).toMatchObject({ path: 'D:/code/shop' })
    expect(document.getElementById('toast-root')?.textContent).toContain('工程已绑定')

    // 绑定后进入工程页签，默认落在「工作区」。
    expect(document.body.textContent).toContain('全部工程')
    expect(document.body.textContent).toContain('demo')
    expect(document.body.textContent).toContain('D:/code/shop')
    expect(document.body.textContent).toContain('当前 Agent 会话工作区（只读）')

    // 运行页签：脚本与命令、运行记录两块，空运行有可读空态。
    await openCodeTab('运行')
    expect(document.body.textContent).toContain('运行记录')
    expect(document.body.textContent).toContain('还没有运行记录')

    // 产物页签：空产物有可读空态。
    await openCodeTab('产物与打包')
    expect(document.body.textContent).toContain('还没有构建产物')
  })

  it('confirms a custom command before running and cancels without a request', async () => {
    const calls = await openCodePanel((url) => {
      if (url.includes('/daily/code/state')) return codeState({ projects: [project] })
      if (url.includes('/daily/code/artifacts')) return []
      if (url.includes('/daily/code/scripts')) return [{ name: 'build', command: 'npm run build' }]
      if (url.includes('/daily/code/git')) return { repo: false, error: '' }
      if (url.includes('/daily/code/run/start')) return { id: 7 }
      return shellAnswer(url)
    })
    await openCodeTab('运行')

    const command = document.getElementById('code-command') as HTMLInputElement | null
    if (!command) throw new Error('custom command input missing')
    command.value = 'npm run lint'
    command.dispatchEvent(new Event('change'))

    // 取消二次确认：弹出自定义确认框，点「取消」后不发运行请求。
    requireButton('运行命令').click()
    await flush()
    expect(document.getElementById('modal-root')?.textContent).toContain('自定义命令')
    const cancel = [...document.querySelectorAll<HTMLButtonElement>('#modal-root button')].find(node => node.textContent === '取消')
    if (!cancel) throw new Error('confirm cancel button missing')
    cancel.click()
    await flush()
    expect(command.value).toBe('npm run lint')
    expect(calls.some(call => call.url.includes('/daily/code/run/start'))).toBe(false)

    // 确认后：body 必须带 confirm: true 与 timeoutMinutes（默认 120）。
    requireButton('运行命令').click()
    await flush()
    const ok = [...document.querySelectorAll<HTMLButtonElement>('#modal-root button')].find(node => node.textContent === '运行')
    if (!ok) throw new Error('confirm run button missing')
    ok.click()
    await flush()
    const runCall = calls.find(call => call.url.includes('/daily/code/run/start'))
    expect(runCall?.method).toBe('POST')
    expect(runCall?.body).toMatchObject({ projectId: 1, kind: 'custom', command: 'npm run lint', confirm: true, timeoutMinutes: 120 })
  })

  it('bounds the run timeout input and refuses out-of-range values with a readable hint', async () => {
    const calls = await openCodePanel((url) => {
      if (url.includes('/daily/code/state')) return codeState({ projects: [project] })
      if (url.includes('/daily/code/artifacts')) return []
      if (url.includes('/daily/code/scripts')) return [{ name: 'build', command: 'npm run build' }]
      if (url.includes('/daily/code/git')) return { repo: false, error: '' }
      if (url.includes('/daily/code/run/start')) return { id: 7 }
      return shellAnswer(url)
    })
    await openCodeTab('运行')

    // 默认 120，边界 1..480。
    expect(document.body.textContent).toContain('单次最长运行')
    expect(document.body.textContent).toContain('1-480')
    const timeout = document.getElementById('code-timeout') as HTMLInputElement | null
    if (!timeout) throw new Error('code timeout input missing')
    expect(timeout.value).toBe('120')
    expect(timeout.min).toBe('1')
    expect(timeout.max).toBe('480')

    const command = document.getElementById('code-command') as HTMLInputElement | null
    if (!command) throw new Error('custom command input missing')
    command.value = 'npm run lint'
    command.dispatchEvent(new Event('change'))

    // 999 越界：只给提示，不弹二次确认，也不发运行请求。
    timeout.value = '999'
    timeout.dispatchEvent(new Event('change'))
    requireButton('运行命令').click()
    await flush()
    expect(calls.some(call => call.url.includes('/daily/code/run/start'))).toBe(false)
    expect(document.getElementById('modal-root')?.children.length ?? 0).toBe(0)
    expect(document.getElementById('toast-root')?.textContent).toContain('1-480')

    // 上边界 480 可以用，且请求体带的是这个值。
    timeout.value = '480'
    timeout.dispatchEvent(new Event('change'))
    requireButton('运行命令').click()
    await flush()
    const ok = [...document.querySelectorAll<HTMLButtonElement>('#modal-root button')].find(node => node.textContent === '运行')
    if (!ok) throw new Error('confirm run button missing')
    ok.click()
    await flush()
    const runCall = calls.find(call => call.url.includes('/daily/code/run/start'))
    expect(runCall?.body).toMatchObject({ projectId: 1, kind: 'custom', command: 'npm run lint', confirm: true, timeoutMinutes: 480 })
  })

  it('attaches UI/UX design guidance when copying a coding task and previews it', async () => {
    const writeText = vi.fn(async (_prompt: string) => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const guidance = '## UI/UX Pro Max 设计规范\n:root { --color-primary: #1E40AF; }'
    const calls = await openCodePanel((url) => {
      if (url.includes('/daily/code/state')) return codeState({ projects: [project] })
      if (url.includes('/daily/code/artifacts')) return []
      if (url.includes('/daily/code/scripts')) return [{ name: 'build', command: 'npm run build' }]
      if (url.includes('/daily/code/git')) return { repo: false, error: '' }
      if (url.includes('/daily/ui-ux/guidance')) return { query: 'demo', guidance }
      return shellAnswer(url)
    })
    await openCodeTab('AI 助手')

    const detail = document.getElementById('code-task-detail') as HTMLInputElement | null
    if (!detail) throw new Error('code task detail input missing')
    detail.value = '做一个商品列表页'
    detail.dispatchEvent(new Event('change'))
    const preset = document.getElementById('code-task-preset') as HTMLSelectElement | null
    if (!preset) throw new Error('code task preset select missing')
    preset.value = 'ui'
    preset.dispatchEvent(new Event('change'))

    requireButton('复制任务').click()
    await flush()
    const uxCall = calls.find(call => call.url.includes('/daily/ui-ux/guidance'))
    expect(uxCall).toBeTruthy()
    const decodedUrl = decodeURIComponent(uxCall?.url || '').replace(/\+/g, ' ')
    expect(decodedUrl).toContain('query=demo 做一个商品列表页')
    expect(decodedUrl).toContain('stack=html-tailwind')
    expect(writeText).toHaveBeenCalledTimes(1)
    const prompt = writeText.mock.calls[0]?.[0] ?? ''
    expect(prompt).toContain('做一个商品列表页')
    expect(prompt).toContain('UI/UX Pro Max 设计规范')
    expect(prompt).toContain('--color-primary: #1E40AF')
    expect(prompt).toContain('daily_ui_ux')

    requireButton('预览设计规范').click()
    await flush()
    expect(document.getElementById('modal-root')?.textContent).toContain('UI/UX Pro Max 设计规范')
    expect(document.querySelector('#modal-root .code-ux-preview')).toBeTruthy()
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
  })

  it('attaches ub-mode and UX/IxD coding principles when copying a task, can turn them off, and previews them', async () => {
    const writeText = vi.fn(async (_prompt: string) => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const principles = {
      ubMode: '# ub-mode：编程原则\n- First Make it Work\n- Then Make it Right\n- Follow Practice',
      uxIxd: '# UX & IxD 设计原则\n- P1 以用户为中心\n- I3 反馈四级',
      ubModeSkill: 'ub-mode',
      uxIxdSkill: 'ux-ixd-design',
    }
    const calls = await openCodePanel((url) => {
      if (url.includes('/daily/code/state')) return codeState({ projects: [project] })
      if (url.includes('/daily/code/artifacts')) return []
      if (url.includes('/daily/code/scripts')) return [{ name: 'build', command: 'npm run build' }]
      if (url.includes('/daily/code/git')) return { repo: false, error: '' }
      if (url.includes('/daily/ui-ux/guidance')) return { query: 'demo', guidance: '## UI/UX Pro Max 设计规范' }
      if (url.includes('/daily/code/principles')) return principles
      return shellAnswer(url)
    })
    await openCodeTab('AI 助手')

    // 默认勾选「附带编程原则」：复制任务时请求 code/principles 并把两段原则附在后面。
    const toggle = document.getElementById('code-use-principles') as HTMLInputElement | null
    if (!toggle) throw new Error('coding principles checkbox missing')
    expect(toggle.checked).toBe(true)
    requireButton('复制任务').click()
    await flush()
    expect(calls.some(call => call.url.includes('/daily/code/principles'))).toBe(true)
    const prompt = writeText.mock.calls[0]?.[0] ?? ''
    expect(prompt).toContain('First Make it Work')
    expect(prompt).toContain('P1 以用户为中心')

    // 关闭开关后复制任务不再附带原则。
    toggle.checked = false
    toggle.dispatchEvent(new Event('change'))
    const before = writeText.mock.calls.length
    requireButton('复制任务').click()
    await flush()
    expect(writeText.mock.calls.length).toBe(before + 1)
    expect(writeText.mock.calls[before]?.[0] ?? '').not.toContain('First Make it Work')

    // 预览编程原则：弹窗展示两段原则。
    requireButton('预览编程原则').click()
    await flush()
    expect(document.getElementById('modal-root')?.textContent).toContain('First Make it Work')
    expect(document.getElementById('modal-root')?.textContent).toContain('P1 以用户为中心')
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
  })

  it('shows reverse engineering MCP status and copies a REA task prompt', async () => {
    const writeText = vi.fn(async (_prompt: string) => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const reverseState = {
      serverName: 'rea',
      managerAvailable: true,
      registered: true,
      external: false,
      configured: true,
      ready: true,
      statusState: 'connected',
      toolCount: 6,
      detail: '',
      message: '',
      command: 'npx.cmd',
      args: ['-y', 'rea-agents@7.1.0', 'mcp'],
      launchSource: 'npx',
      toolLoading: 'on-demand',
      startupTimeoutMs: 30000,
      toolCallTimeoutMs: 600000,
    }
    const calls = await openCodePanel((url) => {
      if (url.includes('/daily/code/state')) return codeState({ projects: [project] })
      if (url.includes('/daily/code/artifacts')) return []
      if (url.includes('/daily/code/scripts')) return [{ name: 'build', command: 'npm run build' }]
      if (url.includes('/daily/code/git')) return { repo: false, error: '' }
      if (url.includes('/daily/code/reverse/state')) return reverseState
      if (url.includes('/daily/code/reverse/prompt')) return { prompt: 'REVERSE_TASK_PROMPT', state: reverseState }
      if (url.includes('/daily/code/reverse/probe')) return { ok: true, state: reverseState }
      return shellAnswer(url)
    })

    requireButton('逆向工程').click()
    await flush()
    expect(document.body.textContent).toContain('逆向工程 MCP（REA）')
    expect(document.body.textContent).toContain('已连接')
    expect(document.body.textContent).toContain('按需加载工具')
    expect(document.body.textContent).toContain('6 个工具')
    expect(document.body.textContent).toContain('npx.cmd -y rea-agents@7.1.0 mcp')

    const question = document.getElementById('code-reverse-question') as HTMLInputElement | null
    if (!question) throw new Error('reverse question input missing')
    question.value = '登录流程怎么实现？'
    question.dispatchEvent(new Event('change'))
    const mode = document.getElementById('code-reverse-mode') as HTMLSelectElement | null
    if (!mode) throw new Error('reverse mode select missing')
    mode.value = 'android'
    mode.dispatchEvent(new Event('change'))

    requireButton('生成并复制逆向任务').click()
    await flush()
    const promptCall = calls.find(call => call.url.includes('/daily/code/reverse/prompt'))
    expect(promptCall?.method).toBe('POST')
    expect(promptCall?.body).toMatchObject({
      projectId: 1,
      targetPath: 'D:/code/shop',
      question: '登录流程怎么实现？',
      mode: 'android',
    })
    expect(writeText).toHaveBeenCalledWith('REVERSE_TASK_PROMPT')
    expect(document.body.textContent).toContain('REVERSE_TASK_PROMPT')

    requireButton('测试连接').click()
    await flush()
    const probeCall = calls.find(call => call.url.includes('/daily/code/reverse/probe'))
    expect(probeCall?.method).toBe('POST')
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
  })

  it('renders the timeout run status as a label instead of a bare locale key', async () => {
    const runs = [
      { id: 9, projectId: 1, kind: 'build', command: 'npm run build', status: 'timeout', exitCode: null, port: 0 },
      { id: 8, projectId: 1, kind: 'test', command: 'npm test', status: 'completed', exitCode: 0, port: 0 },
    ]
    await openCodePanel((url) => {
      if (url.includes('/daily/code/state')) return codeState({ projects: [project], runs })
      if (url.includes('/daily/code/artifacts')) return []
      if (url.includes('/daily/code/scripts')) return [{ name: 'build', command: 'npm run build' }]
      if (url.includes('/daily/code/git')) return { repo: false, error: '' }
      return shellAnswer(url)
    })
    await openCodeTab('运行')

    // 运行记录行的状态 pill：timeout → 「超时」，completed → 「完成」，都不是裸 key。
    const runRows = [...document.querySelectorAll<HTMLElement>('.code-list-row')]
      .filter(row => /^#\d+/.test(row.querySelector('strong')?.textContent || ''))
    expect(runRows.length).toBe(2)
    const statusLabels = runRows.map(row => row.querySelector('.pill')?.textContent)
    expect(statusLabels).toEqual(['超时', '完成'])
    expect(document.body.textContent).not.toContain('daily.codeRunStatus')
    expect(document.body.textContent).not.toContain('codeRunStatusTimeout')
    // 非运行中的记录不给「停止」，但都能打开日志。
    expect(runRows.some(row => row.textContent?.includes('停止'))).toBe(false)
    expect(runRows.every(row => row.textContent?.includes('日志'))).toBe(true)
  })

  it('renders the Superpowers workflow panel, plans and skill library', async () => {
    const skill = {
      id: 'test-driven-development', name: '测试驱动开发', nameEn: 'Test-Driven Development',
      summary: '先写失败测试，再写最小实现。', summaryEn: 'Write a failing test first.',
      phase: 'build', triggers: ['新功能'], content: '铁律：没有先看到失败的测试，不写生产代码。',
    }
    const plan = {
      id: 1, projectId: 1, title: '登录功能', goal: '实现登录并验证',
      executionMode: 'inline', status: 'active', createdAt: '', updatedAt: '',
      constraints: ['不引入新依赖'], reviewFocus: ['空密码'],
      tasks: [{ id: 'task-1', title: '先写测试', status: 'pending', testCommand: 'npm test', files: ['tests/login.test.ts'] }],
    }
    const calls = await openCodePanel((url) => {
      if (url.includes('/daily/code/state')) return codeState({ projects: [project] })
      if (url.includes('/daily/code/artifacts')) return []
      if (url.includes('/daily/code/scripts')) return [{ name: 'build', command: 'npm run build' }]
      if (url.includes('/daily/code/git')) return { repo: false, error: '' }
      if (url.includes('/daily/code/superpowers/plans')) return { projectId: 1, skills: [skill], plans: [plan] }
      if (url.includes('/daily/code/superpowers/skills')) return [skill]
      return shellAnswer(url)
    })
    await openCodeTab('AI 助手')

    expect(calls.some(call => call.url.includes('/daily/code/superpowers/plans'))).toBe(true)
    expect(document.body.textContent).toContain('Superpowers 研发流程')
    expect(document.body.textContent).toContain('登录功能')
    expect(document.body.textContent).toContain('先写测试')
    expect(document.body.textContent).toContain('完成 0/1')
    expect(document.getElementById('code-task-skill')).toBeTruthy()
    expect(document.getElementById('code-task-plan')).toBeTruthy()
    expect(document.getElementById('code-task-plan')?.textContent).toContain('登录功能')

    requireButton('技能库').click()
    await flush()
    expect(document.getElementById('modal-root')?.textContent).toContain('测试驱动开发')
    expect(document.querySelector('#modal-root .code-skill-content')?.textContent).toContain('失败的测试')
  })

  it('switches the coding card labels between Chinese and English', async () => {
    await bootDailyPanel((url) => {
      if (url.includes('/daily/code/state')) return codeState()
      if (url.includes('/daily/code/templates')) return []
      return shellAnswer(url)
    })

    openTool('编程')
    await flush()
    expect(document.documentElement.lang).toBe('zh-CN')
    expect(document.body.textContent).toContain('编程工作台')
    expect(document.body.textContent).toContain('打开已有工程')
    expect(document.body.textContent).toContain('还没有绑定工程')
    expect(document.body.textContent).toContain('编程工具链（环境监测）')

    setLocale('en')
    await flush()
    expect(document.documentElement.lang).toBe('en')
    expect(document.body.textContent).toContain('Coding workbench')
    expect(document.body.textContent).toContain('Open an existing project')
    expect(document.body.textContent).toContain('No project is bound yet')
    expect(document.body.textContent).toContain('Coding toolchain (environment monitor)')
    expect(document.body.textContent).not.toContain('编程工作台')

    // 回到工作台，卡片标题跟着语言走。
    requireButton('← Back to home').click()
    await flush()
    expect(toolTitles()).toContain('Coding')
    expect(toolTitles()).not.toContain('编程')

    setLocale('zh')
    await flush()
    expect(document.documentElement.lang).toBe('zh-CN')
    expect(toolTitles()).toContain('编程')
    expect(toolTitles()).not.toContain('Coding')
  })

  it('posts the bound project path when the AI coding button is clicked', async () => {
    const posted: unknown[] = []
    const hostParent = { postMessage: (message: unknown) => { posted.push(message) } }
    const originalParent = window.parent
    Object.defineProperty(window, 'parent', { value: hostParent, configurable: true })
    try {
      await openCodePanel((url) => {
        if (url.includes('/daily/code/state')) return codeState({ projects: [project] })
        if (url.includes('/daily/code/artifacts')) return []
        if (url.includes('/daily/code/scripts')) return [{ name: 'build', command: 'npm run build' }]
        if (url.includes('/daily/code/git')) return { repo: false, error: '' }
        return shellAnswer(url)
      })
      const cta = document.querySelector<HTMLButtonElement>('.code-ai-cta')
      if (!cta) throw new Error('AI coding button missing')
      cta.click()
      await flush()
      expect(posted).toContainEqual({ type: 'awbotdsh-intelligent-work:open-ai-coding', path: 'D:/code/shop' })
    } finally {
      Object.defineProperty(window, 'parent', { value: originalParent, configurable: true })
    }
  })

  it('posts an empty path when the AI coding button is clicked without a bound project', async () => {
    const posted: unknown[] = []
    const hostParent = { postMessage: (message: unknown) => { posted.push(message) } }
    const originalParent = window.parent
    Object.defineProperty(window, 'parent', { value: hostParent, configurable: true })
    try {
      await bootDailyPanel((url) => {
        if (url.includes('/daily/code/state')) return codeState()
        if (url.includes('/daily/code/templates')) return []
        return shellAnswer(url)
      })
      openTool('编程')
      await flush()
      const cta = document.querySelector<HTMLButtonElement>('.code-ai-cta')
      if (!cta) throw new Error('AI coding button missing')
      cta.click()
      await flush()
      expect(posted).toContainEqual({ type: 'awbotdsh-intelligent-work:open-ai-coding', path: '' })
    } finally {
      Object.defineProperty(window, 'parent', { value: originalParent, configurable: true })
    }
  })

  it('does not post the AI coding message when the panel is not hosted', async () => {
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
    await bootDailyPanel((url) => {
      if (url.includes('/daily/code/state')) return codeState()
      if (url.includes('/daily/code/templates')) return []
      return shellAnswer(url)
    })
    openTool('编程')
    await flush()
    const cta = document.querySelector<HTMLButtonElement>('.code-ai-cta')
    if (!cta) throw new Error('AI coding button missing')
    cta.click()
    await flush()
    expect(post.mock.calls.some(([message]) => Boolean(message && (message as { type?: string }).type === 'awbotdsh-intelligent-work:open-ai-coding'))).toBe(false)
  })

  it('adopts the matching project in the middle column when agent-context arrives', async () => {
    const calls = await bootDailyPanel((url) => {
      if (url.includes('/daily/code/state')) return codeState({ projects: [project] })
      if (url.includes('/daily/code/templates')) return []
      if (url.includes('/daily/code/artifacts')) return []
      if (url.includes('/daily/code/scripts')) return [{ name: 'build', command: 'npm run build' }]
      if (url.includes('/daily/code/git')) return { repo: false, error: '' }
      if (url.includes('/daily/workspace/list')) return { path: project.path, entries: [{ name: 'README.md', type: 'file', size: 12 }] }
      return shellAnswer(url)
    }, '/intelligent-work/daily?view=project')
    // 初始没有选中工程：中栏显示工程中心（hub），不是工程详情。
    expect(document.querySelector('.code-hub-layout')).toBeTruthy()
    expect(document.querySelector('.code-topbar')).toBeNull()

    // 宿主推送 Agent 工作区 = 已绑定工程目录：中栏自动进入该工程。
    sendHostMessage({
      type: 'awbotdsh-intelligent-work:agent-context',
      workspacePath: project.path,
      workspaceId: 'ws-1',
      sessionId: 'session-1',
      sessionTitle: 'demo',
    })
    await flush()
    expect(document.querySelector('.code-hub-layout')).toBeNull()
    expect(document.querySelector('.code-topbar')?.textContent).toContain(project.name)
    expect(document.body.textContent).toContain(project.path)
    // 且会按工程目录加载工作区文件树。
    const listCall = calls.find(call => call.url.includes('/daily/workspace/list'))
    expect(listCall?.body).toMatchObject({ path: project.path })
  })

  it('posts ensure-workspace when selecting a project from the hub', async () => {
    const posted: unknown[] = []
    const hostParent = { postMessage: (message: unknown) => { posted.push(message) } }
    const originalParent = window.parent
    Object.defineProperty(window, 'parent', { value: hostParent, configurable: true })
    try {
      await bootDailyPanel((url) => {
        if (url.includes('/daily/code/state')) return codeState({ projects: [project] })
        if (url.includes('/daily/code/templates')) return []
        if (url.includes('/daily/code/artifacts')) return []
        if (url.includes('/daily/code/scripts')) return [{ name: 'build', command: 'npm run build' }]
        if (url.includes('/daily/code/git')) return { repo: false, error: '' }
        if (url.includes('/daily/workspace/list')) return { path: project.path, entries: [] }
        return shellAnswer(url)
      }, '/intelligent-work/daily?view=project')
      const select = [...document.querySelectorAll<HTMLButtonElement>('.code-project-row button')]
        .find(button => button.textContent === '查看')
      if (!select) throw new Error('project select button missing')
      select.click()
      await flush()
      expect(posted).toContainEqual({
        type: 'awbotdsh-intelligent-work:ensure-workspace',
        path: project.path,
        openSession: true,
      })
    } finally {
      Object.defineProperty(window, 'parent', { value: originalParent, configurable: true })
    }
  })

  it('loads the matched project file tree in the right column workspace view', async () => {
    const calls = await bootDailyPanel((url) => {
      if (url.includes('/daily/code/state')) return codeState({ projects: [project] })
      if (url.includes('/daily/code/artifacts')) return []
      if (url.includes('/daily/code/scripts')) return [{ name: 'build', command: 'npm run build' }]
      if (url.includes('/daily/code/git')) return { repo: false, error: '' }
      if (url.includes('/daily/workspace/list')) return { path: project.path, entries: [{ name: 'src', type: 'directory' }] }
      return shellAnswer(url)
    }, '/intelligent-work/daily?view=workspace')
    // 一开始没有工程：工作区显示空态，不渲染文件行。
    expect(document.querySelector('.code-workspace')).toBeTruthy()
    expect(document.querySelector('.code-ws-empty')).toBeTruthy()
    expect(document.querySelectorAll('.code-session-row').length).toBe(0)

    sendHostMessage({
      type: 'awbotdsh-intelligent-work:agent-context',
      workspacePath: project.path,
      workspaceId: 'ws-1',
      sessionId: 'session-1',
      sessionTitle: 'demo',
    })
    await flush()
    expect(document.querySelector('.code-ws-empty')).toBeNull()
    expect(document.querySelector('.code-workspace .code-path')?.textContent).toBe(project.path)
    expect([...document.querySelectorAll('.code-session-row')].map(node => node.textContent?.trim())).toEqual(['▸ src'])
    expect(calls.some(call => call.url.includes('/daily/workspace/list') && call.body?.path === project.path)).toBe(true)
  })

  it('opens the API test tab, loads a case, runs it and shows each step and assertion', async () => {
    const writeText = vi.fn(async (_prompt: string) => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const caseText = JSON.stringify({
      config: { name: '商品接口', base_url: 'http://127.0.0.1:3000' },
      teststeps: [{ name: 'GET 商品列表', request: { method: 'GET', url: '/items' } }],
    })
    const runRecord = {
      id: 7,
      projectId: 1,
      name: '商品接口',
      success: true,
      startedAt: '2026-01-01T00:00:00.000Z',
      endedAt: '2026-01-01T00:00:01.000Z',
      elapsed_ms: 120,
      source: 'file',
      file: 'demo.json',
      summary: {
        success: true, name: '商品接口', start_time: 1, elapsed_ms: 120, passed: 1, total: 1, errors: 0,
        details: [{
          name: 'GET 商品列表', step_type: 'request', success: true, elapsed_ms: 35, start_time: 1,
          request: { method: 'GET', url: 'http://127.0.0.1:3000/items', headers: {} },
          response: { status_code: 200, headers: {}, cookies: {}, body: { items: [] }, elapsed_ms: 35, content_size: 12 },
          validators: [{
            check: 'status_code', comparator: 'equals', expect_value: 200, actual_value: 200,
            check_value: 200, check_result: true, msg: '状态码 200',
          }],
          export_vars: { items: [] },
        }],
        variables: {},
      },
    }
    let savedText = ''
    const calls = await openCodePanel((url, call) => {
      if (url.includes('/daily/code/state')) return codeState({ projects: [project] })
      if (url.includes('/daily/code/artifacts')) return []
      if (url.includes('/daily/code/scripts')) return [{ name: 'build', command: 'npm run build' }]
      if (url.includes('/daily/code/git')) return { repo: false, error: '' }
      if (url.includes('/daily/code/apitest/list')) return [{ path: 'demo.json', name: 'demo.json', size: 120, updatedAt: '2026-01-01T00:00:00.000Z' }]
      if (url.includes('/daily/code/apitest/runs')) return [runRecord]
      if (url.includes('/daily/code/apitest/read')) return { path: 'demo.json', text: savedText }
      if (url.includes('/daily/code/apitest/save')) { savedText = String(call.body?.text ?? ''); return { path: String(call.body?.path ?? ''), name: '商品接口' } }
      if (url.includes('/daily/code/apitest/run')) return runRecord
      if (url.includes('/daily/code/apitest/template')) return { format: 'json', text: '{"config":{"name":"模板"},"teststeps":[]}' }
      if (url.includes('/daily/code/apitest/clear-runs')) return { cleared: 1 }
      return shellAnswer(url)
    })

    await openCodeTab('API 测试')
    expect(document.querySelector('.code-apitest')).toBeTruthy()
    expect(document.querySelector('.code-apitest-file')?.textContent).toContain('demo.json')
    expect(calls.some(call => call.url.includes('/daily/code/apitest/list'))).toBe(true)

    // 打开用例文件：读取文本填入编辑器。
    const openButton = document.querySelector<HTMLButtonElement>('.code-apitest-open')
    if (!openButton) throw new Error('api test open button missing')
    openButton.click()
    await flush()
    expect(calls.some(call => call.url.includes('/daily/code/apitest/read'))).toBe(true)
    const editor = document.getElementById('code-apitest-text') as HTMLTextAreaElement | null
    if (!editor) throw new Error('api test editor missing')
    expect(editor.value).toBe(savedText)
    expect(savedText).toBe('')

    // 保存并运行：保存编辑器文本，再运行该路径。
    savedText = caseText
    editor.value = caseText
    editor.dispatchEvent(new Event('input'))
    requireButton('保存并运行').click()
    const isRunPost = (call: PanelCall): boolean => call.method === 'POST' && call.url.endsWith('/daily/code/apitest/run')
    for (let attempt = 0; attempt < 40 && !calls.some(isRunPost); attempt += 1) {
      await flush()
    }
    await flush()
    const saveCall = calls.find(call => call.url.endsWith('/daily/code/apitest/save'))
    expect(saveCall?.body).toMatchObject({ projectId: 1, path: 'demo.json', text: caseText })
    const runCall = calls.find(isRunPost)
    expect(runCall?.body).toMatchObject({ projectId: 1, path: 'demo.json' })

    // 结果区展示每步状态、状态码、断言明细与提取变量。
    const result = document.querySelector('.code-apitest-result')
    expect(result).toBeTruthy()
    expect(result?.textContent).toContain('GET 商品列表')
    expect(result?.textContent).toContain('状态码 200')
    expect(result?.textContent).toContain('✓ status_code equals 200')
    expect(result?.textContent).toContain('提取变量')

    // 新建用例：模板文本进入编辑器，文件名避开已有 demo.json。
    requireButton('新建用例').click()
    await flush()
    expect((document.getElementById('code-apitest-text') as HTMLTextAreaElement).value).toContain('模板')
    expect((document.getElementById('code-apitest-path') as HTMLInputElement).value).toBe('demo-2.json')

    // 运行记录：展示历史并可查看详情、清空。
    const history = document.querySelector('.code-apitest-run')
    expect(history?.textContent).toContain('#7')
    requireButton('清空记录').click()
    await flush()
    expect(calls.some(call => call.url.includes('/daily/code/apitest/clear-runs'))).toBe(true)
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
  })
})
