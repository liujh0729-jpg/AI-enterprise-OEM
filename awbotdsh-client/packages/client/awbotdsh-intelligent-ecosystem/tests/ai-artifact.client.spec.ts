// @vitest-environment jsdom
/**
 * 产物工作台 -> 宿主的消息处理：加到对话、打开预览、带选区/指令的 AI 编辑、
 * 以及 Agent 改完文档后通知右栏功能页刷新。
 */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.ts'

interface Registered {
  name: string
  id?: string
  key?: string
  inject?: () => { connectFrame: (frame: HTMLIFrameElement) => () => void }
  component?: (props: Record<string, unknown>) => unknown
}

interface MountOptions {
  /** 当前活动会话 id；缺省为 session-1。 */
  sessionKey?: string
  /** 是否提供会话对象层（sessions.binding）。 */
  sessions?: boolean
  /** 是否提供 conversation 输入服务；缺省提供。 */
  conversation?: boolean
}

interface Mounted {
  ctx: Context
  registrations: Registered[]
  opened: string[]
  selectPanel: ReturnType<typeof vi.fn>
  openResource: ReturnType<typeof vi.fn>
  startSession: ReturnType<typeof vi.fn>
  requestDraftInitialization: ReturnType<typeof vi.fn>
  bindingSession: ReturnType<typeof vi.fn>
  connect: (key: string, frame: HTMLIFrameElement) => () => void
  aiSideFrame: (src: string) => { frame: HTMLIFrameElement; posted: unknown[]; connect: () => () => void }
}

async function mount(options: MountOptions = {}): Promise<Mounted> {
  const ctx = new Context()
  const registrations: Registered[] = []
  const opened: string[] = []
  const selectPanel = vi.fn()
  const openResource = vi.fn()
  const startSession = vi.fn()
  const requestDraftInitialization = vi.fn(() => 'applied')
  const bindingSession = vi.fn((id: string) => ({ id }))
  const sessionSource = { getSnapshot: () => ({ key: options.sessionKey ?? 'session-1' }), subscribe: () => () => {} }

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
  // 真实 UiSession 只通过 adapter.current 暴露当前会话绑定（current 是私有字段）。
  ctx.provide('uiSession', { adapter: { current: sessionSource } } as never)
  ctx.provide('layout', { selectPanel } as never)
  ctx.provide('uiWorkspace', { startSession } as never)
  if (options.sessions !== false) {
    ctx.provide('sessions', { binding: bindingSession } as never)
  }
  if (options.conversation !== false) {
    ctx.provide('conversation', { input: { requestDraftInitialization } } as never)
  }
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
    openPage: (kind: string) => { opened.push(kind) },
  } as never)
  ctx.provide('sidebarRight', { openResource } as never)
  ctx.provide('sidebarRightTabs', { register: () => () => {} } as never)
  ctx.provide('documentPreviews', { register: () => () => {} } as never)

  await ctx.plugin({ inject: ['slots', 'locale', 'uiSession', 'layout', 'aiSurface'], apply }).await()

  const connect = (key: string, frame: HTMLIFrameElement): (() => void) => {
    const spec = registrations.find(item => item.name === 'main' && item.key === key)
    if (!spec?.inject) throw new Error(`main slot inject missing: ${key}`)
    return spec.inject().connectFrame(frame)
  }

  const aiSideFrame = (src: string): { frame: HTMLIFrameElement; posted: unknown[]; connect: () => () => void } => {
    const frame = document.createElement('iframe')
    frame.setAttribute('src', src)
    document.body.appendChild(frame)
    const posted: unknown[] = []
    frame.contentWindow!.postMessage = ((message: unknown) => { posted.push(message) }) as never
    return { frame, posted, connect: () => connect('awbotdsh-intelligent-work', frame) }
  }

  return {
    ctx, registrations, opened, selectPanel, openResource, startSession,
    requestDraftInitialization, bindingSession, connect, aiSideFrame,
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

interface ElementLike {
  type: unknown
  props: Record<string, unknown>
}

/** 把返回的 React 元素树里的函数组件就地展开成宿主元素树（本套件只读文案与节点类型）。 */
function resolveComponents(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(resolveComponents)
  if (node === null || typeof node !== 'object') return node
  const element = node as ElementLike
  if (!('type' in element) || !('props' in element)) return node
  if (typeof element.type === 'function') {
    return resolveComponents((element.type as (props: Record<string, unknown>) => unknown)(element.props))
  }
  return element
}

/** 汇总元素树里的全部文本。 */
function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object') {
    const element = node as ElementLike
    if ('props' in element) return textOf(element.props.children)
  }
  return ''
}

/** 找出元素树里满足条件的节点。 */
function elementsOf(node: unknown, predicate: (element: ElementLike) => boolean): ElementLike[] {
  const found: ElementLike[] = []
  const walk = (value: unknown): void => {
    if (value === null || value === undefined) return
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
      return
    }
    if (typeof value !== 'object') return
    const element = value as ElementLike
    if ('type' in element && 'props' in element) {
      if (predicate(element)) found.push(element)
      walk(element.props.children)
    }
  }
  walk(node)
  return found
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('artifact workbench host bridge', () => {
  it('appends an artifact reference to the conversation draft with append mode', async () => {
    const mounted = await mount()
    const frame = mainFrame()
    const dispose = mounted.connect('awbotdsh-intelligent-work', frame)

    postFrom(frame, {
      type: 'awbotdsh-intelligent-work:add-artifact-to-chat',
      kind: 'word',
      id: 12,
      title: '季度报告',
    })

    expect(mounted.bindingSession).toHaveBeenCalledWith('session-1')
    expect(mounted.requestDraftInitialization).toHaveBeenCalledWith(
      { id: 'session-1' },
      { prompt: '@artifact:word:12 《季度报告》\n', whenDraftExists: 'append' },
    )
    expect(mounted.startSession).not.toHaveBeenCalled()
    dispose()
    frame.remove()
  })

  it('appends artifact preview text as a fenced text block when text is provided', async () => {
    const mounted = await mount()
    const frame = mainFrame()
    const dispose = mounted.connect('awbotdsh-intelligent-work', frame)

    postFrom(frame, {
      type: 'awbotdsh-intelligent-work:add-artifact-to-chat',
      kind: 'word',
      id: 12,
      title: '季度报告',
      text: '第一段\n第二段',
    })

    expect(mounted.requestDraftInitialization).toHaveBeenCalledWith(
      { id: 'session-1' },
      { prompt: '```text\n第一段\n第二段\n```\n', whenDraftExists: 'append' },
    )
    dispose()
    frame.remove()
  })

  it('opens the AI surface, posts open-document-in-side and prefills the edit prompt', async () => {
    const mounted = await mount()
    const panel = mainFrame()
    const disposePanel = mounted.connect('awbotdsh-intelligent-work', panel)
    const side = mounted.aiSideFrame('/intelligent-work/daily?view=word&aiSurface=side')
    const disposeSide = side.connect()
    side.posted.length = 0
    postFrom(side.frame, { type: 'awbotdsh-intelligent-work:ready' })
    side.posted.length = 0

    postFrom(panel, {
      type: 'awbotdsh-intelligent-work:ask-ai-edit',
      kind: 'daily-word',
      title: '季度报告',
      what: 'word',
      id: 12,
      instruction: '把结论写得更简洁',
      selection: '本季度增长显著',
    })

    expect(mounted.opened).toEqual(['daily-word'])
    expect(side.posted).toContainEqual({
      type: 'awbotdsh-intelligent-work:open-document-in-side',
      what: 'word',
      id: 12,
    })
    expect(mounted.requestDraftInitialization).toHaveBeenCalledWith(
      { id: 'session-1' },
      {
        prompt: '请帮我修改 AI Word「季度报告」。\n【选中的内容】本季度增长显著\n【修改要求】把结论写得更简洁\n【文档 id】12（可用 daily_word_project_create / daily_word_apply 读写）',
        whenDraftExists: 'append',
      },
    )

    disposeSide()
    disposePanel()
    side.frame.remove()
    panel.remove()
  })

  it('opens the right sidebar preview for the current session file', async () => {
    const mounted = await mount()
    const frame = mainFrame()
    const dispose = mounted.connect('awbotdsh-intelligent-work', frame)

    postFrom(frame, {
      type: 'awbotdsh-intelligent-work:open-preview',
      path: 'ai-docs/x.docx',
      sessionId: 'session-1',
    })

    expect(mounted.openResource).toHaveBeenCalledTimes(1)
    expect(mounted.openResource).toHaveBeenCalledWith('dsh-resource://file/session/session-1/ai-docs/x.docx')
    dispose()
    frame.remove()
  })

  it('prefers the sessionId carried by open-preview over the current session', async () => {
    // 当前活动会话是 session-1，但产物是从 session-9 导出的：预览地址必须指向 session-9。
    const mounted = await mount({ sessionKey: 'session-1' })
    const frame = mainFrame()
    const dispose = mounted.connect('awbotdsh-intelligent-work', frame)

    postFrom(frame, {
      type: 'awbotdsh-intelligent-work:open-preview',
      path: 'ai-docs/x.docx',
      sessionId: 'session-9',
    })

    expect(mounted.openResource).toHaveBeenCalledTimes(1)
    expect(mounted.openResource).toHaveBeenCalledWith('dsh-resource://file/session/session-9/ai-docs/x.docx')
    dispose()
    frame.remove()
  })

  it('posts refresh-document to every ready AI side frame only', async () => {
    const mounted = await mount()
    const panel = mainFrame()
    const disposePanel = mounted.connect('awbotdsh-intelligent-work', panel)
    const wordSide = mounted.aiSideFrame('/intelligent-work/daily?view=word&aiSurface=side')
    const disposeWord = wordSide.connect()
    const pptSide = mounted.aiSideFrame('/intelligent-work/daily?view=ppt&aiSurface=side')
    const disposePpt = pptSide.connect()
    const pendingSide = mounted.aiSideFrame('/intelligent-work/daily?view=excel&aiSurface=side')
    const disposePending = pendingSide.connect()
    postFrom(wordSide.frame, { type: 'awbotdsh-intelligent-work:ready' })
    postFrom(pptSide.frame, { type: 'awbotdsh-intelligent-work:ready' })
    wordSide.posted.length = 0
    pptSide.posted.length = 0
    pendingSide.posted.length = 0

    postFrom(panel, { type: 'awbotdsh-intelligent-work:refresh-document' })

    expect(wordSide.posted).toContainEqual({ type: 'awbotdsh-intelligent-work:refresh-document' })
    expect(pptSide.posted).toContainEqual({ type: 'awbotdsh-intelligent-work:refresh-document' })
    expect(pendingSide.posted).toEqual([])

    disposePending()
    disposePpt()
    disposeWord()
    disposePanel()
    pendingSide.frame.remove()
    pptSide.frame.remove()
    wordSide.frame.remove()
    panel.remove()
  })

  it('shows the document actions editor button only for supported file types and uses the slot session', async () => {
    const mounted = await mount()
    const registration = mounted.registrations.find(item => item.name === 'sidebar.right.tab.document.actions')
    expect(registration?.component).toBeDefined()
    const renderAction = (props: Record<string, unknown>): unknown => registration?.component?.(props)

    // 不支持的类型不显示按钮。
    expect(renderAction({ absolutePath: 'C:/ws/contract.pdf', sessionId: 'session-1' })).toBeNull()
    expect(renderAction({ absolutePath: 'C:/ws/pic.png', sessionId: 'session-1' })).toBeNull()

    // 支持的类型渲染按钮；在面板就绪时点击会把文档排入队列并切到日常工作面板。
    const element = renderAction({ absolutePath: 'C:/ws/report.docx', sessionId: 'session-9' }) as {
      type: unknown
      props: { onClick: () => void }
    } | null
    expect(element).not.toBeNull()
    expect(element?.type).toBe('button')

    const panel = mainFrame()
    const disposePanel = mounted.connect('awbotdsh-intelligent-work', panel)
    const posted: unknown[] = []
    panel.contentWindow!.postMessage = ((message: unknown) => { posted.push(message) }) as never
    postFrom(panel, { type: 'awbotdsh-intelligent-work:ready' })
    posted.length = 0

    element?.props.onClick()
    expect(mounted.selectPanel).toHaveBeenCalledWith('awbotdsh-intelligent-work-daily')
    // 面板 ready 握手后，交付队列把文档发给面板帧。
    expect(posted).toContainEqual({
      type: 'awbotdsh-intelligent-work:open-document',
      what: 'word',
      path: 'C:/ws/report.docx',
      sessionId: 'session-9',
    })
    disposePanel()
    panel.remove()
  })

  it('renders the document handoff placeholder differently for unsupported and supported files', async () => {
    const mounted = await mount()
    const registration = mounted.registrations.find(item => item.name === 'sidebar.right.tab.document')
    expect(registration?.component).toBeDefined()
    const renderCard = (resourceAddress: string): unknown => resolveComponents(registration?.component?.({
      resourceAddress,
      useTabInfo: () => ({ tab: { contentId: resourceAddress.split('/').pop() ?? resourceAddress } }),
    }))

    // 不支持的类型：提示暂不支持，不渲染重新打开按钮，也不切到日常工作面板。
    const unsupported = renderCard('dsh-resource://file/session/session-1/ws/a.pdf')
    const unsupportedText = textOf(unsupported)
    expect(unsupportedText).toContain('artifact.handoffUnsupported')
    expect(unsupportedText).not.toContain('artifact.handoffHint')
    expect(elementsOf(unsupported, element => element.type === 'button')).toHaveLength(0)
    expect(mounted.selectPanel).not.toHaveBeenCalled()

    // 支持的类型：显示 hint 与「在 AI 编辑器中打开」按钮，并把文档排入交付队列、切到日常工作面板。
    const supported = renderCard('dsh-resource://file/session/session-1/ws/a.docx')
    const supportedText = textOf(supported)
    expect(supportedText).toContain('artifact.handoffHint')
    expect(supportedText).not.toContain('artifact.handoffUnsupported')
    expect(supportedText).toContain('handoff.openingIn')
    const buttons = elementsOf(supported, element => element.type === 'button')
    expect(buttons).toHaveLength(1)
    expect(textOf(buttons[0])).toBe('artifact.handoffReopen')
    expect(mounted.selectPanel).toHaveBeenCalledWith('awbotdsh-intelligent-work-daily')

    const panel = mainFrame()
    const disposePanel = mounted.connect('awbotdsh-intelligent-work', panel)
    const posted: unknown[] = []
    panel.contentWindow!.postMessage = ((message: unknown) => { posted.push(message) }) as never
    postFrom(panel, { type: 'awbotdsh-intelligent-work:ready' })
    expect(posted).toContainEqual({
      type: 'awbotdsh-intelligent-work:open-document',
      what: 'word',
      path: 'ws/a.docx',
      sessionId: 'session-1',
    })
    disposePanel()
    panel.remove()
  })
})
