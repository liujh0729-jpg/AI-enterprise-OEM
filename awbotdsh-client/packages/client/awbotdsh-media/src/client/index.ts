import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { HostObservable, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AiSurfaceButtonInjected, AiSurfaceTab } from '@aipdd/dsh-awbotdsh-api-link/client'
import { createElement, useCallback, useEffect, useRef, useState } from 'react'
import * as ComfyUI from './comfyui/client.js'
import { en, NS, zh } from './locales.js'
import { comfyOpenStatusMessage, localeMessage, PANEL_MESSAGES, parsePanelMessage, themeMessage, type ComfyOpenStatus } from './protocol.js'
import { ToolboxPage } from './toolbox/ToolboxPage.js'
import { ImageEditor } from './editor/ImageEditor.js'
import { StageEditor } from './stage/StageEditor.js'
import styles from './index.module.css'

export const inject = ['slots', 'locale', 'uiWorkspace']

const SLOT_ID = 'awbotdsh-media'
const LOCAL_COMPUTE_PANEL_ID = 'awbotdsh-local-compute' as MainPanelId

type ComfyOpenReporter = (status: ComfyOpenStatus, code?: string, message?: string) => void

interface PanelInjected {
  // Arrow-typed members so components can destructure and forward them without losing `this`.
  connectFrame: (
    frame: HTMLIFrameElement,
    openTools: (projectId: string, category: 'video' | 'image') => void,
    openComfyUI: (report: ComfyOpenReporter) => void,
    openImageEditor: () => void,
    openStage: (projectId: string) => void,
    openComputeSettings: () => void,
  ) => () => void
  openComfyUI: (report: ComfyOpenReporter) => void
  openComputeSettings: () => void
  getLocale: () => string
}

type PanelProps = PropsLocale<typeof NS> & PanelInjected

/** 取得或创建本机 ComfyUI 会话 id：宿主工作台与右栏页共用同一键。 */
function comfySessionId(): string {
  const key = 'drama.comfyui.session'
  try {
    const saved = window.localStorage.getItem(key)
    if (saved) return saved
    const id = 'drama-' + randomId()
    window.localStorage.setItem(key, id)
    return id
  } catch {
    return 'drama-' + randomId()
  }
}

/** UUID v4 from `crypto.getRandomValues`, which browsers also expose on insecure origins. */
function randomId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * 在 AWBotDSH 自带浏览器的右栏页签中打开地址；没有会话可挂载时退回新窗口。
 * `browser` 页签的参数由 ui-sidebar-browser 声明，本包不直接依赖它，按已冻结的 url 形参收窄调用。
 */
function openInBrowser(ctx: Context, url: string): void {
  const sidebarRight = ctx.get('sidebarRight') as unknown as
    | { openTab(kind: 'browser', options: { params: { url: string } }): void }
    | undefined
  if (sidebarRight !== undefined) {
    try {
      sidebarRight.openTab('browser', { params: { url } })
      return
    } catch { /* fall back below */ }
  }
  window.open(url, '_blank', 'noopener')
}

function connectFrame(
  ctx: Context,
  frame: HTMLIFrameElement,
  openTools: (projectId: string, category: 'video' | 'image') => void = () => undefined,
  openComfyUI: (report: ComfyOpenReporter) => void = () => undefined,
  openImageEditor: () => void = () => undefined,
  openStage: (projectId: string) => void = () => undefined,
  openComputeSettings: () => void = () => undefined,
): () => void {
  const sendLocale = (): void => {
    frame.contentWindow?.postMessage(localeMessage(ctx.locale.getLocale().active), window.location.origin)
  }
  const hostTheme = (): 'light' | 'dark' => (
    typeof document !== 'undefined' && document.body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light'
  )
  const sendTheme = (): void => {
    frame.contentWindow?.postMessage(themeMessage(hostTheme()), window.location.origin)
  }
  const themeObserver = typeof MutationObserver === 'undefined' || typeof document === 'undefined'
    ? null
    : new MutationObserver(sendTheme)
  themeObserver?.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
  const receive = (event: MessageEvent<unknown>): void => {
    if (event.source !== frame.contentWindow || event.origin !== window.location.origin) return
    if ((event.data as { type?: unknown } | null)?.type === 'awbotdsh-ai-surface:open') {
      const kind = (event.data as { kind?: unknown }).kind
      if (typeof kind === 'string' && kind !== '') {
        const surface = ctx.get('aiSurface') as { openPage?: (kind: string) => void } | undefined
        surface?.openPage?.(kind)
      }
      return
    }
    const message = parsePanelMessage(event.data)
    if (message === null) return
    if (message.type === PANEL_MESSAGES.ready) {
      sendLocale()
      sendTheme()
    } else if (message.type === PANEL_MESSAGES.openTools) {
      openTools(message.projectId, message.category)
    } else if (message.type === PANEL_MESSAGES.openComfyUI) {
      openComfyUI((status, code, text) => {
        frame.contentWindow?.postMessage(comfyOpenStatusMessage(status, code, text), window.location.origin)
      })
    } else if (message.type === PANEL_MESSAGES.openComputeSettings) {
      openComputeSettings()
    } else if (message.type === PANEL_MESSAGES.openImageEditor) {
      openImageEditor()
    } else if (message.type === PANEL_MESSAGES.openStage) {
      // 面板项目 id 是宿主生成的自由字符串（如 drama-xxxx 或用户命名），不是契约形状；
      // 导演台只把它当成项目目录名，因此原样透传，空串才表示没有项目。
      openStage(message.projectId)
    }
  }
  window.addEventListener('message', receive)
  frame.addEventListener('load', sendLocale)
  frame.addEventListener('load', sendTheme)
  const unsubscribe = ctx.locale.subscribe(sendLocale)
  sendLocale()
  return () => {
    window.removeEventListener('message', receive)
    frame.removeEventListener('load', sendLocale)
    frame.removeEventListener('load', sendTheme)
    themeObserver?.disconnect()
    unsubscribe()
  }
}

function Frame({ src, title, connect, openTools, openComfyUI, openImageEditor, openStage, openComputeSettings }: {
  src: string
  title: string
  connect: PanelInjected['connectFrame']
  openTools: (projectId: string, category: 'video' | 'image') => void
  openComfyUI: (report: ComfyOpenReporter) => void
  openImageEditor: () => void
  openStage: (projectId: string) => void
  openComputeSettings: () => void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    const element = frame.current
    return element ? connect(element, openTools, openComfyUI, openImageEditor, openStage, openComputeSettings) : undefined
  }, [connect, openTools, openComfyUI, openImageEditor, openStage, openComputeSettings])
  return createElement('iframe', {
    ref: frame,
    src,
    title,
    className: styles.frame,
  })
}

type WorkbenchProps = PanelProps & { readonly aiToggleFor?: (kind: string) => ReturnType<typeof createElement> | undefined }

/** 创作设置卡：内嵌面板的设置页，创作、模型、目录与资产设置都在其中。 */
function Settings({ t, connectFrame }: PanelProps) {
  const noop = useCallback(() => undefined, [])
  return createElement('div', { className: styles.settings },
    createElement(Frame, { src: '/drama/settings', title: t('settings.title'), connect: connectFrame, openTools: noop, openComfyUI: noop, openImageEditor: noop, openStage: noop, openComputeSettings: noop }))
}

function Workbench({ t, connectFrame, getLocale, aiToggleFor, openComfyUI, openComputeSettings }: WorkbenchProps) {
  const [mode, setMode] = useState<'workbench' | 'tools' | 'image-editor' | 'stage'>('workbench')
  const [editorOpened, setEditorOpened] = useState(false)
  const [stageProjectId, setStageProjectId] = useState('')
  const [toolsProjectId, setToolsProjectId] = useState('')
  const [toolsCategory, setToolsCategory] = useState<'video' | 'image'>('video')
  const openTools = useCallback((projectId: string, category: 'video' | 'image') => {
    setToolsProjectId(projectId)
    setToolsCategory(category)
    setMode('tools')
  }, [])
  const openImageEditor = useCallback(() => {
    setEditorOpened(true)
    setMode('image-editor')
  }, [])
  const openStage = useCallback((projectId: string) => {
    setStageProjectId(projectId)
    setMode('stage')
  }, [])
  const back = useCallback(() =>{  setMode('workbench') }, [])
  // 宿主级 AI Agent 按钮只服务于原生模式；iframe 工作台内的各子页自己提供按钮。
  const nativeKind = mode === 'image-editor' ? 'media-image-editor'
    : mode === 'tools' ? 'media-tools'
      : mode === 'stage' ? 'media-stage'
        : undefined
  const aiToggle = nativeKind === undefined ? undefined : aiToggleFor?.(nativeKind)
  return createElement('div', { className: styles.workbench, style: { position: 'relative' } },
    aiToggle === undefined
      ? null
      : createElement('div', { style: { position: 'absolute', top: 10, right: 14, zIndex: 2 } }, aiToggle),
    createElement('div', { className: styles.frameHost, style: { display: mode === 'workbench' ? 'flex' : 'none' } },
      createElement(Frame, { src: '/drama', title: t('workbench.title'), connect: connectFrame, openTools, openComfyUI, openImageEditor, openStage, openComputeSettings }),
    ),
    editorOpened
      ? createElement('div', { className: styles.editorMode, style: { display: mode === 'image-editor' ? 'flex' : 'none' } },
        createElement(ImageEditor, { locale: getLocale(), onBack: back }))
      : null,
    mode === 'stage'
      ? createElement('div', { className: styles.editorMode },
        createElement(StageEditor, { locale: getLocale(), projectId: stageProjectId, onBack: back }))
      : null,
    mode === 'tools'
      ? createElement(ToolboxPage, {
        t,
        locale: getLocale(),
        initialProjectId: toolsProjectId,
        category: toolsCategory,
        onBack: back,
      })
      : null,
  )
}

function Icon({ size = 18 }: { size?: number }) {
  return createElement('svg', {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
  createElement('rect', { x: 3, y: 4, width: 18, height: 16, rx: 2.5 }),
  createElement('path', { d: 'M3 9h18' }),
  createElement('path', { d: 'M10 12.5l4.5 2.6-4.5 2.6z' }))
}

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'awbotdsh-media: dictionaries')
  const t = ctx.locale.bind(NS)
  ComfyUI.installLocale(ctx)
  ctx.plugin({ name: 'drama-comfyui', inject: ComfyUI.inject, apply: ComfyUI.apply })
  const openComfyUI = (report: ComfyOpenReporter): void => {
    void ComfyUI.launchAndOpenComfyUI({
      onPhase: phase => report(phase),
      openUrl: url => openInBrowser(ctx, url),
    }).then(() => report('done')).catch((error: unknown) => {
      const raw = (error as { code?: unknown } | null)?.code
      const code = typeof raw === 'string' ? raw : 'failed'
      report('error', code, error instanceof Error ? error.message : undefined)
    })
  }
  const openComputeSettings = (): void => {
    const layout = ctx.get('layout')
    if (layout !== undefined) {
      try {
        layout.selectPanel(LOCAL_COMPUTE_PANEL_ID)
        return
      } catch { /* fall back to the settings page below */ }
    }
    window.open('/settings', '_blank', 'noopener')
  }
  const panelInject = (): PanelInjected => ({
    connectFrame: (frame, openTools, openComfy, openImageEditor, openStage, openCompute) =>
      connectFrame(ctx, frame, openTools, openComfy, openImageEditor, openStage, openCompute),
    openComfyUI,
    openComputeSettings,
    getLocale: () => ctx.locale.getLocale().active,
  })

  // 「AI Agent」基座是可选能力（由 awbotdsh-api-link 的 AI 处理面提供）：没有它时不显示按钮、
  // 不登记页面，创作面板其余功能照常可用。
  const aiSurface = ctx.get('aiSurface')
  const nativeTitleKey: Record<string, 'page.imageEditor' | 'page.tools' | 'page.stage'> = {
    'media-image-editor': 'page.imageEditor',
    'media-tools': 'page.tools',
    'media-stage': 'page.stage',
  }
  // 「AI Agent」按钮：基座只给状态与回调；外观与位置由各原生页的宿主容器决定。
  const aiToggle = (kind: string): ReturnType<typeof createElement> | undefined => {
    if (aiSurface === undefined) return undefined
    const titleKey = nativeTitleKey[kind]
    if (titleKey === undefined) return undefined
    const title = t(titleKey)
    const face: AiSurfaceButtonInjected = aiSurface.button()
    const active = face.active(kind)
    return createElement('button', {
      type: 'button',
      'data-ai-surface-toggle': kind,
      'aria-pressed': active,
      title: face.enabled ? undefined : face.t('noSession'),
      disabled: !face.enabled,
      style: {
        display: 'inline-flex', alignItems: 'center', gap: 6, height: 26, padding: '0 10px', borderRadius: 999,
        border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))', background: 'var(--dsw-alias-bg-base, transparent)',
        color: 'inherit', fontSize: 12, lineHeight: 1, cursor: face.enabled ? 'pointer' : 'not-allowed',
        opacity: face.enabled ? 1 : 0.5, whiteSpace: 'nowrap',
      },
      onClick: () => { if (active) face.close(kind); else face.open({ kind, title }) },
    }, createElement('span', { 'aria-hidden': true }, '✦'), active ? face.t('close') : face.t('process'))
  }
  if (aiSurface !== undefined) {
    const getLocale = (): string => ctx.locale.getLocale().active
    const noop = (): undefined => undefined
    // iframe 功能页：右栏加载同源深链直达对应页面；Frame 继续提供主题/语言与面板消息桥。
    const connectedFramePage = (kind: string, src: string, titleKey: 'page.canvas' | 'page.auto' | 'page.pro3d') => ({
      kind,
      title: () => t(titleKey),
      render: ({ rootRef }: { rootRef: (element: Element | null) => void }) => createElement('div', {
        ref: (element: HTMLDivElement | null) => { rootRef(element) },
        style: { display: 'flex', minHeight: 0, height: '100%' },
      }, createElement(Frame, {
        src,
        title: t(titleKey),
        connect: (frame, _openTools, _openComfyUI, _openImageEditor, _openStage, _openComputeSettings) => connectFrame(ctx, frame, noop, noop, noop, noop, noop),
        openTools: noop,
        openComfyUI: noop,
        openImageEditor: noop,
        openStage: noop,
        openComputeSettings: noop,
      })),
    })
    const pageList = [
      connectedFramePage('media-canvas', '/drama?view=projects&aiSurface=side', 'page.canvas'),
      connectedFramePage('media-vectcut', '/drama?view=vectcut-ai&aiSurface=side', 'page.auto'),
      connectedFramePage('media-pro3d', '/drama?view=pro3d&aiSurface=side', 'page.pro3d'),
      // 宿主原生模式（React 组件）：直接登记为右栏页面。
      {
        kind: 'media-image-editor',
        title: () => t('page.imageEditor'),
        render: ({ rootRef }: { rootRef: (element: Element | null) => void }) => createElement('div', {
          ref: (element: HTMLDivElement | null) => { rootRef(element) },
          style: { display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' },
        }, createElement(ImageEditor, { locale: getLocale(), onBack: noop })),
      },
      {
        kind: 'media-tools',
        title: () => t('page.tools'),
        render: ({ rootRef }: { rootRef: (element: Element | null) => void }) => createElement('div', {
          ref: (element: HTMLDivElement | null) => { rootRef(element) },
          style: { display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' },
        }, createElement(ToolboxPage, { t, locale: getLocale(), initialProjectId: '', category: 'video', onBack: noop })),
      },
      {
        kind: 'media-comfyui',
        title: () => t('page.comfyui'),
        render: ({ rootRef }: { rootRef: (element: Element | null) => void }) => createElement('div', {
          ref: (element: HTMLDivElement | null) => { rootRef(element) },
          style: { display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' },
        }, createElement(ComfyUI.ComfyUIPanel, { sessionId: comfySessionId() })),
      },
      {
        kind: 'media-stage',
        title: () => t('page.stage'),
        render: ({ rootRef }: { rootRef: (element: Element | null) => void }) => createElement('div', {
          ref: (element: HTMLDivElement | null) => { rootRef(element) },
          style: { display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' },
        }, createElement(StageEditor, { locale: getLocale(), projectId: '', onBack: noop })),
      },
    ]
    for (const page of pageList) {
      ctx.effect(() => aiSurface.registerPage(page), `awbotdsh-media: ai surface ${page.kind}`)
    }
  }
  type MainProps = PanelProps & {
    readonly useAiSurfaceTabs?: (selector: (tabs: readonly AiSurfaceTab[]) => readonly AiSurfaceTab[]) => readonly AiSurfaceTab[]
  }
  const mainHooks = (): { hooks?: { aiSurfaceTabs: HostObservable<readonly AiSurfaceTab[]> } } =>
    aiSurface === undefined ? {} : { hooks: { aiSurfaceTabs: aiSurface.tabs } }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: SLOT_ID,
    locale: NS,
    inject: () => ({ ...panelInject(), ...mainHooks() }),
  }, (props: MainProps) => {
    // 订阅右栏标签：标签开合后按钮的激活态即时刷新。
    props.useAiSurfaceTabs?.(tabs => tabs)
    return createElement(Workbench, { ...props, aiToggleFor: aiToggle })
  }))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: SLOT_ID,
    order: 44,
    label: () => t('sidebar.title'),
    locale: NS,
  }, Icon))
  // 创作设置卡：模型、画布、ComfyUI 与媒体存储等设置页都在内嵌面板里。
  ctx.slots.inject('settings.app.application', () => ctx.slots.register({
    name: 'settings.app.application',
    id: SLOT_ID,
    order: 1,
    label: () => t('title'),
    locale: NS,
    inject: panelInject,
  }, Settings))
}
