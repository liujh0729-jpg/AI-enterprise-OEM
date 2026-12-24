// @vitest-environment jsdom
/**
 * 面板 -> 宿主的「AI」桥接：编辑器里点「AI」后，宿主打开三栏 AI 处理面、
 * 把提示词预填进当前会话的对话输入框（或在没有 conversation 服务时新开会话预填），
 * 并在右栏功能页 ready 后把当前文档投递给 src 对得上的 iframe。
 */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.ts'

interface Registered {
  name: string
  id?: string
  key?: string
  inject?: () => { connectFrame: (frame: HTMLIFrameElement) => () => void }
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
    register: (spec: Registered) => {
      registrations.push(spec)
      return () => {}
    },
  } as never)
  // 真实 UiSession 只通过 adapter.current 暴露当前会话绑定（current 是私有字段）。
  ctx.provide('uiSession', { adapter: { current: sessionSource } } as never)
  ctx.provide('layout', { selectPanel: vi.fn() } as never)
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
  ctx.provide('sidebarRight', { openResource: vi.fn() } as never)
  ctx.provide('sidebarRightTabs', { register: () => () => {} } as never)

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

  return { ctx, registrations, opened, startSession, requestDraftInitialization, bindingSession, connect, aiSideFrame }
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
  document.body.innerHTML = ''
})

describe('ai ask bridge', () => {
  it('opens the AI surface and fills the draft of the current session binding when the panel asks AI', async () => {
    const mounted = await mount()
    const frame = mainFrame()
    const dispose = mounted.connect('awbotdsh-intelligent-work', frame)

    postFrom(frame, {
      type: 'awbotdsh-intelligent-work:ask-ai',
      kind: 'daily-word',
      title: 'Word',
      prompt: '帮我润色这段文字',
      what: '',
      id: 0,
    })

    expect(mounted.opened).toEqual(['daily-word'])
    expect(mounted.bindingSession).toHaveBeenCalledWith('session-1')
    expect(mounted.requestDraftInitialization).toHaveBeenCalledWith(
      { id: 'session-1' },
      { prompt: '帮我润色这段文字', whenDraftExists: 'replace' },
    )
    expect(mounted.startSession).not.toHaveBeenCalled()
    dispose()
    frame.remove()
  })

  it('fills the draft through uiWorkspace.startSession when the sessions service is absent', async () => {
    const mounted = await mount({ sessions: false })
    const frame = mainFrame()
    const dispose = mounted.connect('awbotdsh-intelligent-work', frame)

    postFrom(frame, {
      type: 'awbotdsh-intelligent-work:ask-ai',
      kind: 'daily-ppt',
      prompt: '生成一页总结',
      what: '',
      id: 0,
    })

    expect(mounted.requestDraftInitialization).not.toHaveBeenCalled()
    expect(mounted.startSession).toHaveBeenCalledWith(undefined, {
      prompt: '生成一页总结',
      whenDraftExists: 'replace',
    })
    dispose()
    frame.remove()
  })

  it('falls back to uiWorkspace.startSession when the conversation service is absent', async () => {
    const mounted = await mount({ conversation: false })
    const frame = mainFrame()
    const dispose = mounted.connect('awbotdsh-intelligent-work', frame)

    postFrom(frame, {
      type: 'awbotdsh-intelligent-work:ask-ai',
      kind: 'daily-excel',
      prompt: '分析这张表',
      what: '',
      id: 0,
    })

    expect(mounted.opened).toEqual(['daily-excel'])
    expect(mounted.requestDraftInitialization).not.toHaveBeenCalled()
    expect(mounted.startSession).toHaveBeenCalledWith(undefined, {
      prompt: '分析这张表',
      whenDraftExists: 'replace',
    })
    dispose()
    frame.remove()
  })

  it('delivers the current document to the matching ready AI side iframe', async () => {
    const mounted = await mount()
    const panel = mainFrame()
    const disposePanel = mounted.connect('awbotdsh-intelligent-work', panel)
    const side = mounted.aiSideFrame('/intelligent-work/daily?view=ppt&aiSurface=side')
    const disposeSide = side.connect()
    side.posted.length = 0

    postFrom(panel, {
      type: 'awbotdsh-intelligent-work:ask-ai',
      kind: 'daily-ppt',
      title: 'PPT',
      prompt: '帮我优化这份 PPT',
      what: 'ppt',
      id: 7,
    })
    // 文档已登记但右栏 iframe 尚未 ready：不提前投递。
    expect(side.posted.filter(message => (message as { type?: string }).type === 'awbotdsh-intelligent-work:open-document-in-side')).toEqual([])

    postFrom(side.frame, { type: 'awbotdsh-intelligent-work:ready' })
    expect(side.posted).toContainEqual({
      type: 'awbotdsh-intelligent-work:open-document-in-side',
      what: 'ppt',
      id: 7,
    })

    disposeSide()
    disposePanel()
    side.frame.remove()
    panel.remove()
  })

  it('does not deliver the document to an iframe whose src does not match the document type', async () => {
    const mounted = await mount()
    const panel = mainFrame()
    const disposePanel = mounted.connect('awbotdsh-intelligent-work', panel)
    const wordSide = mounted.aiSideFrame('/intelligent-work/daily?view=word&aiSurface=side')
    const disposeWord = wordSide.connect()
    wordSide.posted.length = 0

    postFrom(wordSide.frame, { type: 'awbotdsh-intelligent-work:ready' })
    wordSide.posted.length = 0

    postFrom(panel, {
      type: 'awbotdsh-intelligent-work:ask-ai',
      kind: 'daily-ppt',
      prompt: '帮我优化这份 PPT',
      what: 'ppt',
      id: 7,
    })

    expect(wordSide.posted).toEqual([])

    disposeWord()
    disposePanel()
    wordSide.frame.remove()
    panel.remove()
  })
})
