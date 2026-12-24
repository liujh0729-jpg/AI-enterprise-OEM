// @vitest-environment jsdom
/**
 * 「AI 编程」页签的宿主侧回归：页签类型登记随注入生效；右栏没有会话上屏时
 * 先按工程目录启动会话再重试打开页签，而不是静默失败。
 */
import { createElement } from 'react'
import { cleanup, render } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'

interface Registered {
  name: string
  id?: string
  key?: string
  inject?: () => { connectFrame: (frame: HTMLIFrameElement) => () => void }
  /** 注册的组件（slots.register 的第二个参数）。 */
  component?: (props: Record<string, unknown>) => unknown
}

interface MountOptions {
  /** 当前会话 id；缺省没有会话。 */
  sessionId?: string
  /** 工作区列表快照里的条目。 */
  workspaces?: ReadonlyArray<{ workspaceId: string; path: string }>
  /** workspaces.create 的返回值。 */
  createdWorkspaceId?: string
  /** 提供 openWorkspace；缺省提供，false 时只留 startSession。 */
  openWorkspace?: boolean
  /** sidebarRight.openTab 在第几次调用开始成功（从 1 计数）。 */
  openTabSucceedsAt?: number
  /** sidebarRight.openTab 是否直接成功。 */
  openTabSucceeds?: boolean
  /** 会话列表快照：byId 里每个会话的 cwd / displayTitle。 */
  sessions?: Record<string, { cwd?: string; displayTitle?: string }>
}

interface Mounted {
  ctx: Context
  registrations: Registered[]
  sidebarRightTabsRegister: ReturnType<typeof vi.fn>
  openTab: ReturnType<typeof vi.fn>
  selectPanel: ReturnType<typeof vi.fn>
  startSession: ReturnType<typeof vi.fn>
  openWorkspace: ReturnType<typeof vi.fn>
  workspacesCreate: ReturnType<typeof vi.fn>
  connect: (frame: HTMLIFrameElement) => () => void
  /** 切换当前活动会话并通知订阅者，模拟左栏会话 / 工作区变化。 */
  setSessionId: (sessionId: string) => void
}

async function mount(options: MountOptions = {}): Promise<Mounted> {
  const ctx = new Context()
  const registrations: Registered[] = []
  const selectPanel = vi.fn()
  const startSession = vi.fn()
  const openWorkspace = vi.fn(async () => undefined)
  const workspacesCreate = vi.fn(async () => ({ workspaceId: options.createdWorkspaceId ?? 'ws-new' }))
  const sidebarRightTabsRegister = vi.fn(() => () => {})
  let openTabCalls = 0
  const openTab = vi.fn(() => {
    openTabCalls += 1
    if (options.openTabSucceeds === true) return
    if (openTabCalls >= (options.openTabSucceedsAt ?? Number.POSITIVE_INFINITY)) return
    throw new Error('sidebarRight: no session surface is mounted')
  })
  let currentSessionId = options.sessionId ?? ''
  const sessionListeners = new Set<() => void>()
  const sessionSource = {
    getSnapshot: () => ({ key: currentSessionId, props: { sessionId: currentSessionId } }),
    subscribe: (listener: () => void) => {
      sessionListeners.add(listener)
      return () => { sessionListeners.delete(listener) }
    },
  }
  const setSessionId = (sessionId: string): void => {
    currentSessionId = sessionId
    for (const listener of [...sessionListeners]) listener()
  }

  ctx.provide('locale', {
    register: vi.fn(),
    bind: () => (key: string) => key,
    subscribe: () => () => {},
    getLocale: () => ({ active: 'zh' }),
  } as never)
  ctx.provide('slots', {
    inject: (_name: string, setup: () => unknown) => { setup(); return () => {} },
    register: (spec: Registered, component?: Registered['component']) => {
      registrations.push({ ...spec, component })
      return () => {}
    },
  } as never)
  ctx.provide('uiSession', { adapter: { current: sessionSource } } as never)
  ctx.provide('sessions', { list: { getSnapshot: () => ({ byId: options.sessions ?? {} }), subscribe: () => () => {} } } as never)
  ctx.provide('layout', { selectPanel } as never)
  ctx.provide('uiWorkspace', (options.openWorkspace === false
    ? { startSession }
    : { startSession, openWorkspace }) as never)
  ctx.provide('workspaces', {
    list: { getSnapshot: () => ({ items: options.workspaces ?? [] }) },
    create: workspacesCreate,
  } as never)
  ctx.provide('aiSurface', {
    registerPage: () => () => {},
    button: () => ({
      active: () => false,
      enabled: true,
      open: () => {},
      close: () => {},
      t: (key: string) => key,
    }),
    tabs: { getSnapshot: () => [], subscribe: () => () => {} },
  } as never)
  ctx.provide('sidebarRight', { openTab, openResource: vi.fn() } as never)
  ctx.provide('sidebarRightTabs', { register: sidebarRightTabsRegister } as never)

  await ctx.plugin({ inject: [...inject], apply }).await()

  const connect = (frame: HTMLIFrameElement): (() => void) => {
    const spec = registrations.find(item => item.name === 'main' && item.key === 'awbotdsh-intelligent-work')
    if (!spec?.inject) throw new Error('main slot inject missing')
    return spec.inject().connectFrame(frame)
  }

  return {
    ctx,
    registrations,
    sidebarRightTabsRegister,
    openTab,
    selectPanel,
    startSession,
    openWorkspace,
    workspacesCreate,
    connect,
    setSessionId,
  }
}

function mainFrame(): HTMLIFrameElement {
  const frame = document.createElement('iframe')
  document.body.appendChild(frame)
  return frame
}

function postFrom(frame: HTMLIFrameElement, data: unknown): void {
  window.dispatchEvent(new MessageEvent('message', {
    data,
    origin: window.location.origin,
    source: frame.contentWindow,
  }))
}

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('ai coding tab opener', () => {
  it('declares the right-sidebar services it reads and registers the tab type', async () => {
    expect(inject).toContain('sidebarRight')
    expect(inject).toContain('sidebarRightTabs')
    const mounted = await mount({ openTabSucceeds: true })
    expect(mounted.sidebarRightTabsRegister).toHaveBeenCalledWith(expect.objectContaining({
      id: 'awbotdsh-intelligent-work-ai-coding',
      kind: 'awbotdsh-ai-coding',
      priority: 'builtin',
    }))
  })

  it('opens the AI coding tab directly when a session surface is mounted', async () => {
    const mounted = await mount({ openTabSucceeds: true, sessionId: 'session-1' })
    const frame = mainFrame()
    const dispose = mounted.connect(frame)

    postFrom(frame, { type: 'awbotdsh-intelligent-work:open-ai-coding', path: 'D:/code/shop' })
    await Promise.resolve()

    expect(mounted.openTab).toHaveBeenCalledTimes(1)
    expect(mounted.openTab).toHaveBeenCalledWith('awbotdsh-ai-coding')
    expect(mounted.startSession).not.toHaveBeenCalled()
    expect(mounted.openWorkspace).not.toHaveBeenCalled()
    dispose()
    frame.remove()
  })

  it('starts a session in the project workspace and retries until the right sidebar opens', async () => {
    vi.useFakeTimers()
    const mounted = await mount({
      sessionId: '',
      workspaces: [{ workspaceId: 'ws-1', path: 'D:/code/shop' }],
      openTabSucceedsAt: 3,
    })
    const frame = mainFrame()
    const dispose = mounted.connect(frame)

    postFrom(frame, { type: 'awbotdsh-intelligent-work:open-ai-coding', path: 'D:/code/shop' })
    await vi.advanceTimersByTimeAsync(0)

    // 首次 openTab 抛错后按工程目录复用已有工作区并打开会话，不重复建工作区。
    expect(mounted.openTab).toHaveBeenCalledTimes(1)
    expect(mounted.workspacesCreate).not.toHaveBeenCalled()
    expect(mounted.openWorkspace).toHaveBeenCalledWith('ws-1')
    expect(mounted.startSession).not.toHaveBeenCalled()

    // 第一次重试仍失败，第二次重试成功。
    await vi.advanceTimersByTimeAsync(300)
    expect(mounted.openTab).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(300)
    expect(mounted.openTab).toHaveBeenCalledTimes(3)
    dispose()
    frame.remove()
  })

  it('creates the workspace for a new project path and falls back to startSession without openWorkspace', async () => {
    vi.useFakeTimers()
    const mounted = await mount({
      sessionId: '',
      workspaces: [],
      createdWorkspaceId: 'ws-new',
      openWorkspace: false,
      openTabSucceedsAt: 2,
    })
    const frame = mainFrame()
    const dispose = mounted.connect(frame)

    postFrom(frame, { type: 'awbotdsh-intelligent-work:open-ai-coding', path: 'D:/code/new-shop' })
    await vi.advanceTimersByTimeAsync(0)

    expect(mounted.workspacesCreate).toHaveBeenCalledWith({ path: 'D:/code/new-shop' })
    expect(mounted.startSession).toHaveBeenCalledWith('ws-new')

    await vi.advanceTimersByTimeAsync(300)
    expect(mounted.openTab).toHaveBeenCalledTimes(2)
    dispose()
    frame.remove()
  })

  it('returns to the conversation when a session exists behind a global panel', async () => {
    vi.useFakeTimers()
    const mounted = await mount({ sessionId: 'session-1', openTabSucceedsAt: 2 })
    const frame = mainFrame()
    const dispose = mounted.connect(frame)

    postFrom(frame, { type: 'awbotdsh-intelligent-work:open-ai-coding', path: '' })
    await vi.advanceTimersByTimeAsync(0)

    expect(mounted.selectPanel).toHaveBeenCalledWith(null)
    expect(mounted.startSession).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(300)
    expect(mounted.openTab).toHaveBeenCalledTimes(2)
    dispose()
    frame.remove()
  })

  it('starts the most recent session when no project is bound', async () => {
    vi.useFakeTimers()
    const mounted = await mount({ sessionId: '', openTabSucceedsAt: 2 })
    const frame = mainFrame()
    const dispose = mounted.connect(frame)

    postFrom(frame, { type: 'awbotdsh-intelligent-work:open-ai-coding', path: '' })
    await vi.advanceTimersByTimeAsync(0)

    expect(mounted.startSession).toHaveBeenCalledWith(undefined)
    expect(mounted.workspacesCreate).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(300)
    expect(mounted.openTab).toHaveBeenCalledTimes(2)
    dispose()
    frame.remove()
  })

  it('broadcasts agent-context to every connected frame when the active session changes', async () => {
    const mounted = await mount({
      sessionId: 'session-1',
      workspaces: [{ workspaceId: 'ws-1', path: 'D:/code/shop' }],
      sessions: {
        'session-1': { cwd: 'D:/code/shop', displayTitle: 'shop' },
        'session-2': { cwd: 'D:/code/blog', displayTitle: 'blog' },
      },
    })
    const projectFrame = mainFrame()
    const workspaceFrame = mainFrame()
    const postedProject: unknown[] = []
    const postedWorkspace: unknown[] = []
    projectFrame.contentWindow!.postMessage = ((message: unknown) => { postedProject.push(message) }) as never
    workspaceFrame.contentWindow!.postMessage = ((message: unknown) => { postedWorkspace.push(message) }) as never
    const disposeProject = mounted.connect(projectFrame)
    const disposeWorkspace = mounted.connect(workspaceFrame)
    // 帧加载后按协议向宿主请求会话：宿主回 session + agent-context。
    postFrom(projectFrame, { type: 'awbotdsh-intelligent-work:need-session' })
    postFrom(workspaceFrame, { type: 'awbotdsh-intelligent-work:need-session' })

    // 两个帧都应收到初始的 agent-context（当前会话 = session-1）。
    const contextOf = (posted: unknown[]): Array<Record<string, unknown>> =>
      posted.filter(item => (item as { type?: string }).type === 'awbotdsh-intelligent-work:agent-context') as Array<Record<string, unknown>>
    expect(contextOf(postedProject).at(-1)).toMatchObject({
      type: 'awbotdsh-intelligent-work:agent-context',
      workspacePath: 'D:/code/shop',
      workspaceId: 'ws-1',
      sessionId: 'session-1',
    })
    expect(contextOf(postedWorkspace).at(-1)).toMatchObject({ workspacePath: 'D:/code/shop', sessionId: 'session-1' })

    // 左栏切到另一个会话：宿主把新工作区广播给所有已连接帧（中栏、右栏同步）。
    const beforeProject = contextOf(postedProject).length
    const beforeWorkspace = contextOf(postedWorkspace).length
    mounted.setSessionId('session-2')
    expect(contextOf(postedProject).length).toBe(beforeProject + 1)
    expect(contextOf(postedWorkspace).length).toBe(beforeWorkspace + 1)
    expect(contextOf(postedProject).at(-1)).toMatchObject({ workspacePath: 'D:/code/blog', sessionId: 'session-2' })
    expect(contextOf(postedWorkspace).at(-1)).toMatchObject({ workspacePath: 'D:/code/blog', sessionId: 'session-2' })

    // 帧断开后不再收到广播。
    disposeProject()
    const beforeDisposed = contextOf(postedProject).length
    mounted.setSessionId('session-1')
    expect(contextOf(postedProject).length).toBe(beforeDisposed)
    expect(contextOf(postedWorkspace).at(-1)).toMatchObject({ workspacePath: 'D:/code/shop', sessionId: 'session-1' })
    disposeWorkspace()
    projectFrame.remove()
    workspaceFrame.remove()
  })

  it('re-broadcasts agent-context to all frames after ensure-workspace completes', async () => {
    const mounted = await mount({
      sessionId: 'session-1',
      workspaces: [{ workspaceId: 'ws-1', path: 'D:/code/shop' }],
      sessions: { 'session-1': { cwd: 'D:/code/shop', displayTitle: 'shop' } },
    })
    const projectFrame = mainFrame()
    const workspaceFrame = mainFrame()
    const postedProject: unknown[] = []
    const postedWorkspace: unknown[] = []
    projectFrame.contentWindow!.postMessage = ((message: unknown) => { postedProject.push(message) }) as never
    workspaceFrame.contentWindow!.postMessage = ((message: unknown) => { postedWorkspace.push(message) }) as never
    const disposeProject = mounted.connect(projectFrame)
    const disposeWorkspace = mounted.connect(workspaceFrame)
    const countContext = (posted: unknown[]): number =>
      posted.filter(item => (item as { type?: string }).type === 'awbotdsh-intelligent-work:agent-context').length
    const beforeProject = countContext(postedProject)
    const beforeWorkspace = countContext(postedWorkspace)

    postFrom(projectFrame, {
      type: 'awbotdsh-intelligent-work:ensure-workspace',
      path: 'D:/code/shop',
      openSession: true,
    })
    await Promise.resolve()
    await Promise.resolve()

    expect(mounted.openWorkspace).toHaveBeenCalledWith('ws-1')
    // 本帧在 ensure-workspace 完成后立即收到 agent-context，其他已连接帧由广播同步更新。
    expect(countContext(postedProject)).toBeGreaterThan(beforeProject)
    expect(countContext(postedWorkspace)).toBeGreaterThan(beforeWorkspace)
    disposeProject()
    disposeWorkspace()
    projectFrame.remove()
    workspaceFrame.remove()
  })

  it('connects the workbench iframes to the host protocol so both receive agent-context', async () => {
    const mounted = await mount({
      sessionId: 'session-1',
      workspaces: [{ workspaceId: 'ws-1', path: 'D:/code/shop' }],
      sessions: { 'session-1': { cwd: 'D:/code/shop', displayTitle: 'shop' } },
    })
    const tab = mounted.registrations.find(item => item.name === 'sidebar.right.pane.tab' && item.key === 'awbotdsh-intelligent-work-ai-coding')
    if (!tab?.component) throw new Error('AI coding tab component missing')
    const view = render(createElement(tab.component, {
      t: (key: string) => key,
      renderFactorySlot: () => null,
      sessionId: 'session-1',
      inputActions: { captureInsertion: () => ({}), insertText: () => true },
    }))
    const frames = [...view.container.querySelectorAll('iframe')]
    expect(frames.map(frame => frame.getAttribute('src'))).toEqual([
      '/intelligent-work/daily?view=project',
      '/intelligent-work/daily?view=workspace',
    ])
    const posted = frames.map(() => [] as unknown[])
    frames.forEach((frame, index) => {
      frame.contentWindow!.postMessage = ((message: unknown) => { posted[index].push(message) }) as never
    })
    // iframe 挂载后宿主已接入协议：两个帧都响应 need-session，收到 session + agent-context。
    frames.forEach((frame) => {
      window.dispatchEvent(new MessageEvent('message', {
        data: { type: 'awbotdsh-intelligent-work:need-session' },
        origin: window.location.origin,
        source: frame.contentWindow,
      }))
    })
    for (const list of posted) {
      expect(list).toContainEqual(expect.objectContaining({ type: 'awbotdsh-intelligent-work:session', sessionId: 'session-1' }))
      expect(list).toContainEqual(expect.objectContaining({
        type: 'awbotdsh-intelligent-work:agent-context',
        workspacePath: 'D:/code/shop',
        workspaceId: 'ws-1',
        sessionId: 'session-1',
      }))
    }
    view.unmount()
  })
})
