import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AiSurfaceButtonInjected, AiSurfaceTab } from '@aipdd/dsh-awbotdsh-api-link/client'
import { createElement, useEffect, useRef } from 'react'
import { en, NS, zh, type InsightKey } from './locales.ts'
import { AiCodingWorkbench } from './ai-coding.tsx'
import { apply as applyKnowledgeClient } from './knowledge/client.tsx'
import { MailboxPanel } from './mail.tsx'
import { AssetsPanel } from './assets.tsx'
import { P2PSettingsCard } from './p2p-settings.tsx'
import { FeishuSettingsCard } from './feishu-settings.tsx'
import { WorldShell } from './world/world-shell.tsx'
import { WorldGlyph } from './world/nav-icons.tsx'
import styles from './index.module.css'

export const inject = ['slots', 'locale', 'uiSession', 'layout', 'aiSurface', 'sidebarRight', 'sidebarRightTabs']

const SLOT_ID = 'awbotdsh-intelligent-work'
const AI_CODING_ID = 'awbotdsh-intelligent-work-ai-coding'
const AI_CODING_KIND = 'awbotdsh-ai-coding'
const DAILY_PANEL_ID = 'awbotdsh-intelligent-work-daily' as MainPanelId
const MAIL_PANEL_ID = 'awbotdsh-intelligent-work-mail' as MainPanelId
const LOCALE_MESSAGE = 'awbotdsh-intelligent-work:locale'
const THEME_MESSAGE = 'awbotdsh:theme'
const READY_MESSAGE = 'awbotdsh-intelligent-work:ready'
const OPEN_MAIL_MESSAGE = 'awbotdsh-intelligent-work:open-mail'
const OPEN_COLLECTION_MESSAGE = 'awbotdsh-intelligent-work:open-collection'
const OPEN_VIEW_MESSAGE = 'awbotdsh-intelligent-work:open-view'
const OPEN_OFFICE_MESSAGE = 'awbotdsh-intelligent-work:open-office'
const OPEN_OFFICE_RESULT = 'awbotdsh-intelligent-work:open-office-result'
const SESSION_MESSAGE = 'awbotdsh-intelligent-work:session'
const NEED_SESSION_MESSAGE = 'awbotdsh-intelligent-work:need-session'
const OPEN_DOCUMENT_MESSAGE = 'awbotdsh-intelligent-work:open-document'
/** 把指定 id 的文档直接打开在右栏「AI 处理」页面的编辑器里（面板点 AI 后自动打开当前文档）。 */
const OPEN_DOCUMENT_IN_SIDE_MESSAGE = 'awbotdsh-intelligent-work:open-document-in-side'

/** 待打开的文档：文档预览页签挂载时登记，日常工作面板就绪后转发。 */
interface PendingDocument {
  what: 'word' | 'ppt' | 'excel'
  path: string
  sessionId: string
}

/**
 * 待打开的文档队列（FIFO，最多 10 条）：面板还没就绪时先排队，
 * ready 后依次转发；相同 {what, path, sessionId} 只保留一条。
 * 每次 apply 创建一份，随帧连接的生命周期复位，不做模块级单例。
 */
const MAX_PENDING_DOCUMENTS = 10

export interface DocumentHandoffQueue {
  queueDocument(request: PendingDocument): void
  drainPendingDocuments(): void
  setReadyFrame(frame: HTMLIFrameElement | null): void
  reset(): void
}

export function createDocumentHandoffQueue(): DocumentHandoffQueue {
  const pendingDocuments: PendingDocument[] = []
  let readyDocumentFrame: HTMLIFrameElement | null = null
  const drainPendingDocuments = (): void => {
    const frame = readyDocumentFrame
    if (!frame) return
    let request = pendingDocuments.shift()
    while (request) {
      frame.contentWindow?.postMessage({ type: OPEN_DOCUMENT_MESSAGE, ...request }, window.location.origin)
      request = pendingDocuments.shift()
    }
  }
  return {
    queueDocument(request) {
      const duplicated = pendingDocuments.some(item =>
        item.what === request.what && item.path === request.path && item.sessionId === request.sessionId)
      if (duplicated) return
      pendingDocuments.push(request)
      while (pendingDocuments.length > MAX_PENDING_DOCUMENTS) pendingDocuments.shift()
    },
    drainPendingDocuments,
    setReadyFrame(frame) { readyDocumentFrame = frame },
    reset() { readyDocumentFrame = null; pendingDocuments.length = 0 },
  }
}

function documentKindOf(path: string): PendingDocument['what'] | null {
  const extension = path.split('.').pop()?.toLowerCase() ?? ''
  if (['md', 'markdown', 'html', 'htm', 'docx', 'txt'].includes(extension)) return 'word'
  if (['pptx', 'ppt', 'json'].includes(extension)) return 'ppt'
  if (['xlsx', 'xls', 'csv'].includes(extension)) return 'excel'
  return null
}
const OPEN_SETTINGS_MESSAGE = 'awbotdsh-intelligent-work:open-settings'
const OPEN_SETTINGS_RESULT = 'awbotdsh-intelligent-work:open-settings-result'
const LINK_STATUS_MESSAGE = 'awbotdsh-intelligent-work:link-status'
const NEED_LINK_STATUS_MESSAGE = 'awbotdsh-intelligent-work:need-link-status'

/** 本插件按需读取的客户端服务；用 ctx.get 读取，不扩展 Context 声明。 */
interface NativeUISession {
  /** 当前主区会话（HostObservable）；与 uiSession.adapter.current 指向同一份数据。 */
  current?: {
    getSnapshot(): { props?: { sessionId?: string }; key?: string } | undefined
    subscribe?: (listener: () => void) => () => void
  }
  adapter?: {
    current?: {
      getSnapshot(): { props?: { sessionId?: string }; key?: string } | undefined
      subscribe?: (listener: () => void) => () => void
    }
  }
}

/** 工作区与会话的最小只读面：编程卡片对齐提示只用这些字段。 */
interface WorkspaceItemsFace {
  list?: {
    getSnapshot?: () => { items?: ReadonlyArray<{ workspaceId: string; path: string }> }
    subscribe?: (listener: () => void) => () => void
  }
}
interface SessionsFace {
  list?: {
    getSnapshot?: () => { byId?: Record<string, { cwd?: string; displayTitle?: string }> }
    subscribe?: (listener: () => void) => () => void
  }
}
interface WorkspaceNavigationFace {
  startSession?: (workspaceId?: string) => void
  openWorkspace?: (workspaceId: string) => Promise<void>
}
interface WorkspacesFace extends WorkspaceItemsFace {
  create?: (input: { path: string }) => Promise<{ workspaceId: string }>
}

interface NativeSidebarRight {
  openResource(address: string): void
}

/** 右栏导航面：`openTab` 在没有会话上屏时同步抛错。 */
interface SidebarRightOpenFace {
  openTab?: (kind: string, options?: Record<string, unknown>) => void
}

/** 右栏页签类型注册表的最小写入面。 */
interface SidebarRightTabsFace {
  register?: (definition: Record<string, unknown>) => () => void
}

/** 「AI 编程」页签打开失败后的重试节奏：最长约 3 秒，等会话上屏与右栏 store 挂载。 */
const AI_CODING_RETRY_ATTEMPTS = 10
const AI_CODING_RETRY_DELAY_MS = 300

/**
 * 打开「AI 编程」页签。右栏只对已上屏的会话生效，日常工作面板是全局面板，
 * 直接 openTab 会抛 'sidebarRight: no session surface is mounted'；
 * 此时先按工程目录（或最近工作区）启动会话，切回对话后再重试打开页签。
 * @param ctx - 客户端上下文。
 * @param path - 面板当前绑定的工程目录；空串表示没有工程。
 */
async function openAiCodingTab(ctx: Context, path: string): Promise<void> {
  const tryOpen = (): string => {
    const sidebar = ctx.get('sidebarRight') as SidebarRightOpenFace | undefined
    if (typeof sidebar?.openTab !== 'function') return 'sidebarRight service is unavailable'
    try {
      sidebar.openTab(AI_CODING_KIND)
      return ''
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }
  const firstError = tryOpen()
  if (firstError === '') return
  // 只有「没有会话上屏」或当前没有会话时才有必要先建会话；其他错误直接重试也无意义。
  const noSurface = firstError.includes('no session surface is mounted')
  if (!noSurface && currentSessionId(ctx) !== '') {
    console.warn('ai coding tab failed to open:', firstError)
    return
  }
  try {
    if (currentSessionId(ctx) !== '' && noSurface) {
      // 已有会话但停在全局面板：切回对话即可让右栏重新挂载。
      ctx.layout.selectPanel(null)
    } else {
      // 没有会话（或错误不是「会话未上屏」）：按工程目录对齐工作区并启动会话。
      await startCodingSession(ctx, path)
    }
  } catch (error) {
    console.warn('ai coding tab session setup failed:', error)
  }
  let lastError = firstError
  for (let attempt = 0; attempt < AI_CODING_RETRY_ATTEMPTS; attempt += 1) {
    await new Promise<void>((resolve) => { setTimeout(resolve, AI_CODING_RETRY_DELAY_MS) })
    lastError = tryOpen()
    if (lastError === '') return
  }
  console.warn('ai coding tab failed to open after retries:', lastError)
}

/**
 * 启动会话并让对话重新占据主区，使右栏重新挂载。
 * @param ctx - 客户端上下文。
 * @param path - 工程目录；非空时先找到或新建对应工作区。
 */
async function startCodingSession(ctx: Context, path: string): Promise<void> {
  const navigation = ctx.get('uiWorkspace') as WorkspaceNavigationFace | undefined
  if (path === '') {
    navigation?.startSession?.(undefined)
    return
  }
  // ensureWorkspaceFor(openSession=true) 内部已调用 openWorkspace 打开会话；
  // 没有 openWorkspace 的旧服务退回 startSession。
  const workspaceId = await ensureWorkspaceFor(ctx, path, true, reportCodeAction)
  if (workspaceId !== undefined && typeof navigation?.openWorkspace !== 'function') navigation?.startSession?.(workspaceId)
}

/** 当前设备绑定摘要：是否已绑定、平台地址与账号名（不含令牌）。 */
function currentLinkStatus(ctx: Context): { bound: boolean; baseUrl: string; username: string } {
  const link = ctx.get('awbotdshLink') as { current(): { baseUrl?: string; userToken?: string; username?: string } | null } | undefined
  const binding = link ? link.current() : null
  return {
    bound: Boolean(binding && binding.baseUrl && binding.userToken),
    baseUrl: binding?.baseUrl || '',
    username: binding?.username || '',
  }
}

/** 当前会话所在的工作区目录：取活动会话的 cwd，没有会话时为空。 */
function currentWorkspacePath(ctx: Context): string {
  const sessionId = currentSessionId(ctx)
  if (!sessionId) return ''
  const sessions = ctx.get('sessions') as SessionsFace | undefined
  return sessions?.list?.getSnapshot?.().byId?.[sessionId]?.cwd ?? ''
}

/** 同一目录的宽松比较：忽略分隔符、大小写与末尾斜杠。 */
function sameWorkspacePath(a: string | undefined | null, b: string | undefined | null): boolean {
  const norm = (value: string | undefined | null): string =>
    (value ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const left = norm(a)
  return left !== '' && left === norm(b)
}

function workspaceItemsOf(ctx: Context): ReadonlyArray<{ workspaceId: string; path: string }> {
  return (ctx.get('workspaces') as WorkspaceItemsFace | undefined)?.list?.getSnapshot?.().items ?? []
}

/**
 * 让 Agent 侧跟上编程卡片绑定的工程：同路径工作区复用，没有就新建；
 * openSession 为 true 时再打开（或复用）该工作区的会话。
 * @returns 对应的工作区 id。
 */
async function ensureWorkspaceFor(
  ctx: Context,
  path: string,
  openSession: boolean,
  report: (ok: boolean, message?: string) => void,
): Promise<string | undefined> {
  const workspaces = ctx.get('workspaces') as WorkspacesFace | undefined
  if (!workspaces?.create) { report(false); return undefined }
  try {
    const existing = workspaceItemsOf(ctx).find(item => sameWorkspacePath(item.path, path))
    const workspace = existing ?? await workspaces.create({ path })
    if (openSession) {
      const navigation = ctx.get('uiWorkspace') as WorkspaceNavigationFace | undefined
      await navigation?.openWorkspace?.(workspace.workspaceId)
    }
    report(true)
    return workspace.workspaceId
  } catch (error) {
    report(false, error instanceof Error ? error.message : String(error))
    return undefined
  }
}

/** 把联动结果提示给面板：ok=false 时带原因，面板用 toast 显示。 */
function reportCodeAction(ok: boolean, message?: string): void {
  if (ok) return
  if (message) console.warn('ai-coding workspace sync failed:', message)
}

/** 当前活动 Agent 会话 id；没有活动会话时返回空串。 */
function currentSessionId(ctx: Context): string {
  const uiSession = ctx.get('uiSession') as NativeUISession | undefined
  // 真实 UiSession 只通过 adapter.current 暴露当前绑定（current 是私有字段）。
  const session = uiSession?.adapter?.current ?? uiSession?.current
  const snapshot = session ? session.getSnapshot() : undefined
  return snapshot?.props?.sessionId || snapshot?.key || ''
}

/**
 * 把提示词写进当前会话的对话输入框（不发送，用户可修改后再提交）。
 * 当前会话不可写时退回到 uiWorkspace.startSession，在新会话里预填。
 * @param ctx - 客户端上下文。
 * @param prompt - 要预填的提示词。
 * @param mode - 输入框已有草稿时的处理方式：`replace` 覆盖（默认），`append` 追加。
 */
function fillConversationDraft(ctx: Context, prompt: string, mode: 'replace' | 'append' = 'replace'): void {
  const sessionId = currentSessionId(ctx)
  const sessions = ctx.get('sessions') as { binding?: (id: string) => unknown } | undefined
  const binding = sessionId ? sessions?.binding?.(sessionId) : undefined
  const conversation = ctx.get('conversation') as {
    input?: { requestDraftInitialization?: (binding: unknown, options: { prompt: string; whenDraftExists: 'replace' | 'append' | 'keep' }) => string }
  } | undefined
  if (binding !== undefined && conversation?.input?.requestDraftInitialization !== undefined) {
    try {
      if (conversation.input.requestDraftInitialization(binding, { prompt, whenDraftExists: mode }) !== 'blocked') return
    } catch {
      // 当前会话不可写：退回新建会话预填。
    }
  }
  const workspace = ctx.get('uiWorkspace') as
    | { startSession?: (workspaceId?: undefined, options?: { prompt?: string; whenDraftExists?: 'replace' | 'append' | 'keep' }) => void }
    | undefined
  try {
    workspace?.startSession?.(undefined, { prompt, whenDraftExists: mode })
  } catch {
    // 没有可用工作区或会话时静默，不影响面板。
  }
}

/** 右栏「AI 处理」页面里待打开的文档（面板点击 AI 时登记，页面 ready 后投递）。 */
interface AiSideDocument {
  what: string
  id: string | number
}

/** 右栏功能页 iframe 与待打开文档的登记表。 */
interface AiSideBridge {
  targets: Array<{ frame: HTMLIFrameElement; ready: boolean }>
  pending: AiSideDocument[]
}

/** 右栏功能页 ready 或新文档登记后，把它投递给 src 对得上的已就绪 iframe。 */
function flushAiSideDocuments(bridge: AiSideBridge): void {
  bridge.pending = bridge.pending.filter((item) => {
    let delivered = false
    for (const target of bridge.targets) {
      if (!target.ready) continue
      const src = target.frame.getAttribute('src') ?? ''
      if (src.indexOf(`view=${item.what}`) < 0 || src.indexOf('aiSurface=side') < 0) continue
      target.frame.contentWindow?.postMessage({ type: OPEN_DOCUMENT_IN_SIDE_MESSAGE, what: item.what, id: item.id }, window.location.origin)
      delivered = true
    }
    return !delivered
  })
}

/** 会话文件地址：与文档预览 / 资源模型共用同一套 `dsh-resource://file/session` 记法。 */
function sessionFileAddress(sessionId: string, path: string): string {
  const encoded = path.split('/').filter(segment => segment.length > 0)
    .map(segment => encodeURIComponent(segment).replace(/%3A/gi, ':')).join('/')
  return `dsh-resource://file/session/${encodeURIComponent(sessionId)}/${encoded}`
}

/**
 * 把日常工作的文档导出到当前会话工作区的 ai-docs，再交给侧栏原生预览打开。
 * @param ctx - 客户端上下文，提供当前会话与侧栏导航。
 * @param frame - 发出请求的面板 iframe，用于回传成功或失败。
 * @param payload - `what`（word / ppt / excel）与项目 id。
 */
async function openNativeOffice(ctx: Context, frame: HTMLIFrameElement, payload: { what?: unknown; id?: unknown }): Promise<void> {
  const reply = (ok: boolean): void => {
    frame.contentWindow?.postMessage({ type: OPEN_OFFICE_RESULT, ok }, window.location.origin)
  }
  const sidebarRight = ctx.get('sidebarRight') as NativeSidebarRight | undefined
  try {
    const sessionId = currentSessionId(ctx)
    if (!sessionId) throw new Error('没有活动会话')
    if (!sidebarRight) throw new Error('侧栏预览不可用')
    const what = payload.what === 'word' ? 'word' : payload.what === 'excel' ? 'excel' : 'ppt'
    const response = await fetch('/api/intelligent-work/daily/export-to-workspace', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, what, id: payload.id }),
    })
    const result = await response.json() as { path?: string; error?: string }
    if (!response.ok || typeof result.path !== 'string') throw new Error(result.error || '导出到工作区失败')
    sidebarRight.openResource(sessionFileAddress(sessionId, result.path))
    reply(true)
  } catch (error) {
    reply(false)
    ctx.logger.warn(error)
  }
}

/** 内嵌面板的 postMessage 协议：营销面板沿用它自己的消息名，主题消息宿主统一广播。 */
interface FrameProtocol {
  locale: string
  ready: string
}

/**
 * 在设置面板里打开一个分区（如 account 设备绑定）。
 *
 * 设置面板由 ui-settings-general 持有，没有对外服务；这里复用它的
 * `settings.launcher` 入口：临时登记一个只渲染一次的触发器，点击即按 section 打开。
 * @param ctx - 客户端上下文。
 * @param sectionId - 已注册的设置分区 id；缺省打开默认分区。
 * @returns 是否成功触发打开。
 */
function openSettingsSection(ctx: Context, sectionId: string): boolean {
  const slots = ctx.get('slots') as {
    inject?(name: string, callback: () => unknown): unknown
    register?(definition: Record<string, unknown>, component: unknown): unknown
  } | undefined
  if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') return false
  let disposeRegistration: (() => void) | undefined
  const dispose = (): void => {
    if (!disposeRegistration) return
    const pending = disposeRegistration
    disposeRegistration = undefined
    pending()
  }
  const Trigger = (props: { openSettings?: (sectionId?: string) => void }): null => {
    const open = props.openSettings
    if (open) {
      // 只在本次打开时登记：点完立刻撤销，不给设置面板留下常驻条目。
      queueMicrotask(() => { dispose(); open(sectionId) })
    }
    return null
  }
  const registerSlots = (definition: Record<string, unknown>, component: unknown): unknown =>
    slots.register?.(definition, component)
  const injected = slots.inject('settings.launcher', () => registerSlots({
    name: 'settings.launcher', priority: 1000,
  }, Trigger)) as (() => void) | undefined
  disposeRegistration = typeof injected === 'function' ? injected : undefined
  return true
}

/** 接管实现的 id：文档预览按扩展名选中它，再在文档页签里挂载对应组件。 */
const HANDOFF_PREVIEW_ID = 'awbotdsh-intelligent-ecosystem/documents'

/** 接管占位卡：说明文件已交给哪个编辑器，并提供重新打开。 */
function DocumentHandoff(props: {
  useTabInfo: () => { tab: { contentId: string } }
  resourceAddress: string
  what: PendingDocument['what'] | null
  sessionId: string
  path: string
  t: (key: string, vars?: Record<string, unknown>) => string
  onReopen: () => void
}): ReturnType<typeof createElement> | null {
  const info = props.useTabInfo()
  const name = info.tab.contentId.split('/').pop() ?? info.tab.contentId
  const kindLabel = props.what === 'ppt' ? props.t('handoff.kindPpt') : props.what === 'excel' ? props.t('handoff.kindExcel') : props.t('handoff.kindWord')
  return createElement('div', {
    style: {
      minHeight: '60%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      gap: 10, padding: 24, textAlign: 'center', fontSize: 13,
    },
  },
  createElement('div', { style: { fontSize: 34, opacity: 0.35 }, 'aria-hidden': true }, '📄'),
  createElement('strong', null, name),
  props.what
    ? createElement('span', { style: { opacity: 0.75 } }, props.t('handoff.openingIn', { kind: kindLabel }))
    : createElement('span', { style: { opacity: 0.75, color: 'var(--dsw-alias-state-warning-primary, #b45309)' } }, props.t('artifact.handoffUnsupported')),
  props.what
    ? createElement('span', { style: { opacity: 0.55, maxWidth: 420 } }, props.t('artifact.handoffHint'))
    : null,
  props.what
    ? createElement('button', {
      type: 'button',
      onClick: props.onReopen,
      style: {
        padding: '6px 14px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2, #d1d5db)',
        background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit',
      },
    }, props.t('artifact.handoffReopen'))
    : null)
}

/**
 * 把 Agent 生成的文件交给本插件自己的编辑器打开。
 *
 * 注册与内置预览同级（priority: builtin）的备用实现，挂载时切到日常工作主面板，
 * 面板就绪后由 connectFrame 把 { what, path, sessionId } 转发过去；
 * 文档预览工具栏的「在 AI 编辑器中打开」按钮走同一个交付队列。
 */
function registerDocumentHandoff(ctx: Context, handoff: DocumentHandoffQueue): void {
  const previews = ctx.get('documentPreviews') as {
    register?: (definition: Record<string, unknown>) => () => void
  } | undefined
  if (!previews || typeof previews.register !== 'function') return
  const registerPreview = previews.register
  const extensions = ['md', 'markdown', 'html', 'htm', 'docx', 'txt', 'pptx', 'ppt', 'json', 'xlsx', 'xls', 'csv']
  // 必须保留 this 指向 registry 本身：脱离对象调用会读不到内部的 registered 表。
  ctx.effect(() => registerPreview.call(previews, {
    id: HANDOFF_PREVIEW_ID,
    extensions,
    binaryExtensions: ['docx', 'pptx', 'ppt', 'xlsx', 'xls'],
    priority: 'builtin',
    title: () => ctx.locale.bind(NS)('handoff.kindWord'),
    loading: 'bytes-complete',
    wrap: false,
  }), 'awbotdsh-intelligent-ecosystem: document handoff metadata')
  // 该插槽由 documentpreview 包声明，插件侧没有它的类型合并：这里只声明用到的那一面。
  const handoffSlots = ctx.slots as unknown as {
    inject: (name: string, callback: () => unknown) => unknown
    register: (definition: Record<string, unknown>, component: unknown) => unknown
  }
  handoffSlots.inject('sidebar.right.tab.document', () => handoffSlots.register({
    name: 'sidebar.right.tab.document', key: HANDOFF_PREVIEW_ID, locale: NS,
    inject: { hooks: { tabInfo: (_standard: unknown, useTabInfo: unknown) => useTabInfo } },
  }, (props: { useTabInfo: () => { tab: { contentId: string } }; resourceAddress: string }) => {
    // 挂载即登记本次打开请求：面板还没打开时先切过去，就绪消息到达后发送。
    const sessionFile = props.resourceAddress.match(/^dsh-resource:\/\/file\/session\/([^/]+)\/(.+)$/)
    const sessionId = sessionFile?.[1] ? decodeURIComponent(sessionFile[1]) : ''
    const path = sessionFile?.[2] ? decodeURIComponent(sessionFile[2]) : ''
    const what = documentKindOf(path)
    const request = (): void => {
      if (!what) return
      handoff.queueDocument({ what, path, sessionId })
      // 面板已经开着时立即转发；还没开就等 ready 握手后再发。
      handoff.drainPendingDocuments()
      ctx.layout.selectPanel(DAILY_PANEL_ID)
    }
    request()
    return createElement(DocumentHandoff, {
      ...props,
      what,
      sessionId,
      path,
      // 占位卡不依赖 props 之外的插槽：重新打开只是再排一次队并切回工作台。
      onReopen: request,
      t: (key: string, vars?: Record<string, unknown>) => ctx.locale.bind(NS)(key as never, vars),
    })
  }))
  // 文档预览工具栏按钮：把当前预览的文件交给「日常工作」里的 AI 编辑器。
  const t = ctx.locale.bind(NS)
  handoffSlots.inject('sidebar.right.tab.document.actions', () => handoffSlots.register({
    name: 'sidebar.right.tab.document.actions',
    id: SLOT_ID + '-artifact-edit',
    locale: NS,
  }, (props: { absolutePath?: string; sessionId?: string }) => {
    const absolutePath = typeof props.absolutePath === 'string' ? props.absolutePath : ''
    const what = documentKindOf(absolutePath)
    // 槽位是会话作用域：优先用当前预览文件所属会话，缺省再退回宿主当前会话。
    const sessionId = typeof props.sessionId === 'string' && props.sessionId ? props.sessionId : currentSessionId(ctx)
    // 不支持的类型（pdf、图片等）不显示按钮，避免点了没反应。
    if (!what) return null
    const openInEditor = (): void => {
      if (!sessionId) {
        ctx.logger.warn('open-in-editor ignored: no session id')
        return
      }
      handoff.queueDocument({ what, path: absolutePath, sessionId })
      handoff.drainPendingDocuments()
      ctx.layout.selectPanel(DAILY_PANEL_ID)
    }
    return createElement('button', {
      type: 'button',
      onClick: openInEditor,
      style: {
        padding: '4px 10px', borderRadius: 8, border: '1px solid currentColor',
        background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit',
      },
    }, t('artifact.handoffReopen'))
  }))
}

const INSIGHT_FRAME: FrameProtocol = { locale: LOCALE_MESSAGE, ready: READY_MESSAGE }
const MARKETING_FRAME: FrameProtocol = { locale: 'awbotdsh-marketing:locale', ready: 'awbotdsh-marketing:ready' }

interface PanelInjected {
  connectFrame(frame: HTMLIFrameElement): () => void
  hooks: { aiSurfaceTabs: HostObservable<readonly AiSurfaceTab[]> }
}

type PanelProps = PropsLocale<typeof NS> & InjectFace<PanelInjected>

/** 待主面板打开的视图（如营销面板「采集设置」跳到数据采集）：面板重新挂载 ready 后投递。 */
interface PendingView {
  view: string
  tab?: string
}

interface ConnectFrameOptions {
  /** 主面板：面板 ready 时投递并清空待打开视图。 */
  pendingView?: { current: PendingView | null }
  /** 营销面板：收到「采集设置」消息后调用（由宿主切到主面板并登记待打开视图）。 */
  onOpenCollection?: () => void
  /** 右栏「AI 处理」页面的注册表：面板点 AI 时把当前文档投递到对应 iframe。 */
  aiSide?: AiSideBridge
  /**
   * 登记本帧的「会话 + agent-context」推送函数：返回注销函数。
   * 宿主在活动会话 / 工作区变化时调用所有已登记帧的推送函数，让中栏、右栏同步到同一工程。
   */
  registerAgentContext?: (send: () => void) => () => void
  /** 向所有已连接帧广播最新 agent-context（工作区对齐后调用，让中栏、右栏同时跟随）。 */
  notifyAgentContext?: () => void
}

function connectFrame(
  ctx: Context,
  frame: HTMLIFrameElement,
  protocol: FrameProtocol = INSIGHT_FRAME,
  handoff?: DocumentHandoffQueue,
  options: ConnectFrameOptions = {},
): () => void {
  const sendLocale = (): void => {
    frame.contentWindow?.postMessage({
      type: protocol.locale,
      locale: ctx.locale.getLocale().active,
    }, window.location.origin)
  }
  const sendPendingView = (): void => {
    const pendingView = options.pendingView
    if (!pendingView || !pendingView.current) return
    const pending = pendingView.current
    pendingView.current = null
    frame.contentWindow?.postMessage({ type: OPEN_VIEW_MESSAGE, view: pending.view, tab: pending.tab }, window.location.origin)
  }
  const sendTheme = (): void => {
    frame.contentWindow?.postMessage({
      type: THEME_MESSAGE,
      appearance: typeof document !== 'undefined' && document.body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light',
      source: 'client',
    }, window.location.origin)
  }
  const themeObserver = typeof MutationObserver === 'undefined' || typeof document === 'undefined'
    ? null
    : new MutationObserver(sendTheme)
  themeObserver?.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
  // 面板里的编程工作台只读展示当前会话工作区，需要活动会话 id。
  const sendSession = (): void => {
    frame.contentWindow?.postMessage({
      type: SESSION_MESSAGE,
      sessionId: currentSessionId(ctx),
    }, window.location.origin)
    sendAgentContext()
  }
  /**
   * 回传当前工作区与会话摘要：面板据此显示「工程 ↔ 工作区」是否对齐、
   * 会话是否已打开，并决定空态里给哪个按钮。
   */
  const sendAgentContext = (): void => {
    const sessions = ctx.get('sessions') as {
      list?: { getSnapshot?: () => { byId?: Record<string, { cwd?: string; displayTitle?: string }> } }
    } | undefined
    const sessionId = currentSessionId(ctx)
    const summary = sessionId ? sessions?.list?.getSnapshot?.().byId?.[sessionId] : undefined
    const cwd = typeof summary?.cwd === 'string' ? summary.cwd : ''
    const item = workspaceItemsOf(ctx).find(candidate => sameWorkspacePath(candidate.path, cwd))
    frame.contentWindow?.postMessage({
      type: 'awbotdsh-intelligent-work:agent-context',
      workspacePath: cwd,
      workspaceId: item?.workspaceId ?? '',
      sessionId,
      sessionTitle: summary?.displayTitle ?? '',
    }, window.location.origin)
  }
  const receive = (event: MessageEvent<unknown>): void => {
    if (event.source !== frame.contentWindow || event.origin !== window.location.origin) return
    if (typeof event.data !== 'object' || event.data === null) return
    if ('type' in event.data && event.data.type === protocol.ready) {
      sendLocale(); sendTheme(); sendSession()
      sendPendingView()
      // 右栏「AI 处理」页面的 iframe 刚就绪：把排队要打开的文档投递过去。
      if (options.aiSide !== undefined) {
        const target = options.aiSide.targets.find(item => item.frame === frame)
        if (target !== undefined) { target.ready = true; flushAiSideDocuments(options.aiSide) }
      }
      // 面板刚就绪：把排队的文档依次转给它，由它的 Word / PPT / Excel 编辑器接手。
      if (handoff) {
        handoff.setReadyFrame(frame)
        handoff.drainPendingDocuments()
      }
    }
    // 内嵌功能页里的「AI Agent」按钮：转发到基座，把该页移入右栏三栏。
    if ('type' in event.data && event.data.type === 'awbotdsh-ai-surface:open') {
      const kind = (event.data as { kind?: unknown }).kind
      if (typeof kind === 'string' && kind !== '') ctx.aiSurface.openPage(kind)
    }
    // 编辑器里的「AI」按钮：自动打开三栏、把提示词写进对话输入框，并把当前文档带到右栏功能页。
    if ('type' in event.data && event.data.type === 'awbotdsh-intelligent-work:ask-ai') {
      const payload = event.data as { kind?: unknown; prompt?: unknown; what?: unknown; id?: unknown }
      const kind = typeof payload.kind === 'string' ? payload.kind : ''
      const prompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : ''
      const what = payload.what === 'word' || payload.what === 'excel' || payload.what === 'ppt' ? payload.what : ''
      const id = Math.floor(Number(payload.id) || 0)
      if (kind !== '') {
        ctx.aiSurface.openPage(kind)
        if (what !== '' && id > 0 && options.aiSide !== undefined) {
          options.aiSide.pending.push({ what, id })
          flushAiSideDocuments(options.aiSide)
        }
        if (prompt !== '') fillConversationDraft(ctx, prompt)
      }
    }
    // 产物工作台「加到对话」：把产物引用（或预览文本）追加到当前对话草稿，不覆盖用户已写的内容。
    if ('type' in event.data && event.data.type === 'awbotdsh-intelligent-work:add-artifact-to-chat') {
      const payload = event.data as { kind?: unknown; id?: unknown; title?: unknown; text?: unknown }
      const kind = typeof payload.kind === 'string' ? payload.kind : ''
      const id = typeof payload.id === 'number' || typeof payload.id === 'string' ? String(payload.id) : ''
      const title = typeof payload.title === 'string' ? payload.title : ''
      const text = typeof payload.text === 'string' ? payload.text : ''
      const reference = text !== ''
        ? '```text\n' + text + '\n```\n'
        : `@artifact:${kind}:${id} 《${title}》\n`
      fillConversationDraft(ctx, reference, 'append')
    }
    // 产物工作台「预览」：先把产物导出到会话工作区的 ai-docs，再交给侧栏原生预览打开。
    if ('type' in event.data && event.data.type === 'awbotdsh-intelligent-work:open-preview') {
      const payload = event.data as { path?: unknown; sessionId?: unknown }
      const path = typeof payload.path === 'string' ? payload.path : ''
      // 面板可能带着导出时所在的会话 id；缺省才回退到宿主当前会话。
      const sessionId = typeof payload.sessionId === 'string' && payload.sessionId ? payload.sessionId : currentSessionId(ctx)
      const sidebarRight = ctx.get('sidebarRight') as NativeSidebarRight | undefined
      if (sidebarRight === undefined) {
        ctx.logger.warn('sidebarRight service is unavailable; cannot open preview')
      } else if (path === '' || sessionId === '') {
        ctx.logger.warn('open-preview ignored: missing path or sessionId')
      } else {
        sidebarRight.openResource(sessionFileAddress(sessionId, path))
      }
    }
    // 编辑器里的「带选区/指令的 AI 编辑」：打开对应功能页、把文档带到右栏，并把修改指令追加进对话草稿。
    if ('type' in event.data && event.data.type === 'awbotdsh-intelligent-work:ask-ai-edit') {
      const payload = event.data as {
        kind?: unknown
        title?: unknown
        what?: unknown
        id?: unknown
        instruction?: unknown
        selection?: unknown
      }
      const kind = typeof payload.kind === 'string' ? payload.kind : ''
      const title = typeof payload.title === 'string' ? payload.title : ''
      const what = payload.what === 'word' || payload.what === 'excel' || payload.what === 'ppt' ? payload.what : ''
      const id = Math.floor(Number(payload.id) || 0)
      const instruction = typeof payload.instruction === 'string' ? payload.instruction : ''
      const selection = typeof payload.selection === 'string' ? payload.selection : ''
      const prompt = what === 'word'
        ? `请帮我修改 AI Word「${title}」。\n【选中的内容】${selection}\n【修改要求】${instruction}\n【文档 id】${id}（可用 daily_word_project_create / daily_word_apply 读写）`
        : what === 'excel'
          ? `请帮我修改 AI Excel「${title}」。\n【选中的内容】${selection}\n【修改要求】${instruction}\n【文档 id】${id}（可用 daily_excel_list / daily_excel_apply 读写）`
          : `请帮我修改 AI PPT「${title}」。\n【选中的内容】${selection}\n【修改要求】${instruction}\n【文档 id】${id}（可用 daily_ppt_project_create / daily_ppt_apply 改写）`
      if (kind !== '') ctx.aiSurface.openPage(kind)
      if (what !== '' && id > 0 && options.aiSide !== undefined) {
        options.aiSide.pending.push({ what, id })
        flushAiSideDocuments(options.aiSide)
      }
      fillConversationDraft(ctx, prompt, 'append')
    }
    // Agent 改完文档后：通知所有已就绪的右栏功能页 iframe 立即刷新当前文档。
    // 只发给 aiSurface=side 的功能页帧，避免误刷新主面板里的日常工作页。
    if ('type' in event.data && event.data.type === 'awbotdsh-intelligent-work:refresh-document') {
      for (const target of options.aiSide?.targets ?? []) {
        if (!target.ready) continue
        const src = target.frame.getAttribute('src') ?? ''
        if (src.indexOf('aiSurface=side') < 0) continue
        target.frame.contentWindow?.postMessage({ type: 'awbotdsh-intelligent-work:refresh-document' }, window.location.origin)
      }
    }
    if ('type' in event.data && event.data.type === NEED_SESSION_MESSAGE) sendSession()
    // 日常工作卡片里的「AI 邮箱」跳到宿主面板；邮箱 UI 只在 React 侧实现一次。
    if ('type' in event.data && event.data.type === OPEN_MAIL_MESSAGE) ctx.layout.selectPanel(MAIL_PANEL_ID)
    // 营销面板「新媒体矩阵运营 → 系统设置 → 采集设置」：切到智慧分析主面板的数据采集页。
    if ('type' in event.data && event.data.type === OPEN_COLLECTION_MESSAGE) options.onOpenCollection?.()
    // 日常工作卡片里的「原生精修」把文档导出到会话工作区，再打开侧栏预览。
    if ('type' in event.data && event.data.type === OPEN_OFFICE_MESSAGE) {
      void openNativeOffice(ctx, frame, event.data as { what?: unknown; id?: unknown })
    }
    // 云端资产需要知道是否已绑定：面板请求时回一份不含令牌的摘要。
    if ('type' in event.data && event.data.type === NEED_LINK_STATUS_MESSAGE) {
      frame.contentWindow?.postMessage({ type: LINK_STATUS_MESSAGE, ...currentLinkStatus(ctx) }, window.location.origin)
    }
    // 云端资产未绑定时，面板请求直接打开「设置 → 设备绑定」。
    if ('type' in event.data && event.data.type === OPEN_SETTINGS_MESSAGE) {
      const section = 'sectionId' in event.data && typeof event.data.sectionId === 'string' ? event.data.sectionId : 'account'
      const ok = openSettingsSection(ctx, section)
      frame.contentWindow?.postMessage({ type: OPEN_SETTINGS_RESULT, ok }, window.location.origin)
    }
    // 编程卡片的「AI 编程」：在右侧栏打开三栏工作台页签；没有会话上屏时先按工程目录启动会话。
    if ('type' in event.data && event.data.type === 'awbotdsh-intelligent-work:open-ai-coding') {
      const request = event.data as { path?: unknown }
      const path = typeof request.path === 'string' ? request.path : ''
      void openAiCodingTab(ctx, path)
    }
    // 编程卡片要选工程目录：调用宿主原生的目录选择器，把结果回传给面板。
    if ('type' in event.data && event.data.type === 'awbotdsh-intelligent-work:pick-directory') {
      const workspace = ctx.get('uiWorkspace') as { pickDirectory?: () => Promise<string | null> } | undefined
      void (workspace?.pickDirectory?.() ?? Promise.resolve(null)).then(
        (path) => { frame.contentWindow?.postMessage({ type: 'awbotdsh-intelligent-work:pick-directory-result', path: path ?? '' }, window.location.origin) },
        () => { frame.contentWindow?.postMessage({ type: 'awbotdsh-intelligent-work:pick-directory-result', path: '' }, window.location.origin) },
      )
    }
    // 绑定工程时同步 Agent 侧：复用/新建该目录的工作区，并按需打开会话。
    if ('type' in event.data && event.data.type === 'awbotdsh-intelligent-work:ensure-workspace') {
      const request = event.data as { path?: unknown; openSession?: unknown }
      const path = typeof request.path === 'string' ? request.path : ''
      if (path !== '') {
        void ensureWorkspaceFor(ctx, path, request.openSession === true, reportCodeAction).then(() => {
          // 工作区对齐后立即把最新上下文广播给所有帧：中栏保持当前工程，右栏跟随加载同一工程的文件树。
          if (options.notifyAgentContext) options.notifyAgentContext()
          else sendAgentContext()
        })
      }
    }
    // 在当前工作区里新开一个会话。
    if ('type' in event.data && event.data.type === 'awbotdsh-intelligent-work:open-session') {
      const navigation = ctx.get('uiWorkspace') as { startSession?: (workspaceId?: string) => void } | undefined
      sendAgentContext()
      const target = workspaceItemsOf(ctx).find(item => sameWorkspacePath(item.path, currentWorkspacePath(ctx)))
      navigation?.startSession?.(target?.workspaceId)
    }
    // 面板需要重新对齐状态时主动来要。
    if ('type' in event.data && event.data.type === 'awbotdsh-intelligent-work:need-agent-context') sendAgentContext()
  }
  window.addEventListener('message', receive)
  frame.addEventListener('load', sendLocale)
  frame.addEventListener('load', sendTheme)
  frame.addEventListener('load', sendSession)
  const unsubscribe = ctx.locale.subscribe(sendLocale)
  // 活动会话 / 工作区变化时，宿主广播会话与 agent-context，本帧跟着更新工程与文件树。
  const unregisterAgentContext = options.registerAgentContext?.(sendSession)
  sendLocale()
  return () => {
    window.removeEventListener('message', receive)
    frame.removeEventListener('load', sendLocale)
    frame.removeEventListener('load', sendTheme)
    frame.removeEventListener('load', sendSession)
    themeObserver?.disconnect()
    unregisterAgentContext?.()
    unsubscribe()
    // 帧已分离：复位就绪帧并清空队列，避免继续向失效 iframe 投递。
    handoff?.reset()
  }
}

/**
 * 「AI 编程」三栏工作台的宿主外壳：AiCodingWorkbench 自己创建中栏工程区与右栏工作区 iframe，
 * 宿主在 iframe 挂载后逐个接入 connectFrame（与主面板同一套 postMessage 协议），
 * 让中栏能发 ensure-workspace、两侧都能收到 agent-context 并自动跟随同一工程。
 * @param props - 页签 locale props 与宿主侧的帧连接函数。
 */
function AiCodingHost(
  props: PropsLocale<typeof NS> & { connect: (frame: HTMLIFrameElement) => () => void },
): ReturnType<typeof createElement> {
  const host = useRef<HTMLDivElement>(null)
  const connect = props.connect
  useEffect(() => {
    const root = host.current
    if (root === null) return
    const connected = new Map<HTMLIFrameElement, () => void>()
    const sync = (): void => {
      for (const frame of Array.from(root.querySelectorAll('iframe'))) {
        if (!connected.has(frame)) connected.set(frame, connect(frame))
      }
      for (const [frame, dispose] of Array.from(connected.entries())) {
        if (root.contains(frame)) continue
        dispose()
        connected.delete(frame)
      }
    }
    const observer = new MutationObserver(sync)
    observer.observe(root, { childList: true, subtree: true })
    sync()
    return () => {
      observer.disconnect()
      for (const dispose of connected.values()) dispose()
      connected.clear()
    }
  }, [connect])
  // display: contents 不占布局盒子：三栏网格仍直接铺满插槽容器。
  return createElement('div', { ref: host, style: { display: 'contents' } }, createElement(AiCodingWorkbench, props as never))
}

function Frame({ src, title, connect }: { src: string; title: string; connect: PanelInjected['connectFrame'] }) {
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    const element = frame.current
    return element ? connect(element) : undefined
  }, [connect])
  return createElement('iframe', {
    ref: frame,
    src,
    title,
    className: styles.frame,
  })
}

type WorkbenchProps = PanelProps & { readonly aiToggle?: ReturnType<typeof createElement> }

/** 工作台容器：iframe 铺满，AI 处理按钮悬浮在右上角（页面自己的设计位置）。 */
function workbenchShell(props: WorkbenchProps, frame: ReturnType<typeof createElement>): ReturnType<typeof createElement> {
  return createElement('div', { className: styles.workbench, style: { position: 'relative' } },
    frame,
    props.aiToggle === undefined
      ? null
      : createElement('div', { style: { position: 'absolute', top: 10, right: 14, zIndex: 2 } }, props.aiToggle))
}

function Workbench(props: WorkbenchProps) {
  return workbenchShell(props, createElement(Frame, {
    src: '/intelligent-work',
    title: props.t('workbench.title'),
    connect: (element: HTMLIFrameElement) => props.connectFrame(element),
  }))
}

function DailyWorkbench(props: WorkbenchProps) {
  return workbenchShell(props, createElement(Frame, {
    src: '/intelligent-work/daily',
    title: props.t('daily.workbenchTitle'),
    connect: (element: HTMLIFrameElement) => props.connectFrame(element),
  }))
}

function DailyIcon({ size = 18 }: { size?: number }) {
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
  createElement('rect', { x: 3, y: 7.5, width: 18, height: 12, rx: 2.5 }),
  createElement('path', { d: 'M9 7.5V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1.5' }),
  createElement('path', { d: 'M3 12.5h18' }))
}

function MarketingIcon({ size = 18 }: { size?: number }) {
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
  createElement('circle', { cx: 11, cy: 11, r: 6.5 }),
  createElement('path', { d: 'M4.8 11h12.4' }),
  createElement('path', { d: 'M11 4.5c2 1.9 3.1 4.1 3.1 6.5S13 15.6 11 17.5c-2-1.9-3.1-4.1-3.1-6.5S9 6.4 11 4.5Z' }),
  createElement('path', { d: 'M16.5 3.5l2.5-2.5M19 1v3M19 1h-3' }))
}

function MarketingWorkbench(props: WorkbenchProps) {
  return workbenchShell(props, createElement(Frame, {
    src: '/marketing',
    title: props.t('marketing.workbenchTitle'),
    connect: (element: HTMLIFrameElement) => props.connectFrame(element),
  }))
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
  createElement('path', { d: 'M3.5 20h17' }),
  createElement('path', { d: 'M5.5 16.5l4-4.5 3.2 2.3 4.3-6 2.5 2.1' }),
  createElement('circle', { cx: 19, cy: 4.6, r: 1.7 }))
}

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'awbotdsh-intelligent-work: dictionaries')
  const t = ctx.locale.bind(NS)
  const handoff = createDocumentHandoffQueue()
  // 右栏「AI 处理」页面 iframe：面板点 AI 时把当前文档投递给对得上的页面。
  const aiSide: AiSideBridge = { targets: [], pending: [] }
  // 跨面板跳转：营销面板请求打开「数据采集」时先登记，主面板重新挂载 ready 后投递。
  const pendingView: { current: PendingView | null } = { current: null }
  // 已连接面板帧的 agent-context 推送函数：会话 / 工作区变化时统一广播，让中栏、右栏跟随同一工程。
  const agentContextSenders = new Set<() => void>()
  const registerAgentContext = (send: () => void): () => void => {
    agentContextSenders.add(send)
    return () => { agentContextSenders.delete(send) }
  }
  const broadcastAgentContext = (): void => {
    for (const send of agentContextSenders) send()
  }
  const frameConnector = (frame: HTMLIFrameElement): (() => void) => {
    const target = { frame, ready: false }
    aiSide.targets.push(target)
    const dispose = connectFrame(ctx, frame, INSIGHT_FRAME, handoff, {
      pendingView, aiSide, registerAgentContext, notifyAgentContext: broadcastAgentContext,
    })
    return () => {
      const index = aiSide.targets.indexOf(target)
      if (index >= 0) aiSide.targets.splice(index, 1)
      dispose()
    }
  }
  // 三栏工作台的中栏 / 右栏 iframe：共用协议，但不参与主面板的待打开视图与文档交付。
  const workbenchFrameConnector = (frame: HTMLIFrameElement): (() => void) =>
    connectFrame(ctx, frame, INSIGHT_FRAME, undefined, { registerAgentContext, notifyAgentContext: broadcastAgentContext })
  // 「AI 处理」按钮：基座只给状态与回调；外观与位置由各页面自己决定。
  const aiToggle = (kind: string, title: string): ReturnType<typeof createElement> => {
    const face: AiSurfaceButtonInjected = ctx.aiSurface.button()
    const active = face.active(kind)
    return createElement('button', {
      type: 'button',
      'data-ai-surface-toggle': kind,
      'aria-pressed': active,
      title: face.enabled ? undefined : face.t('noSession'),
      disabled: !face.enabled,
      style: {
        display: 'inline-flex', alignItems: 'center', gap: 6, height: 26, padding: '0 10px', borderRadius: 999,
        border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))', background: 'transparent', color: 'inherit',
        fontSize: 12, lineHeight: 1, cursor: face.enabled ? 'pointer' : 'not-allowed', opacity: face.enabled ? 1 : 0.5,
        whiteSpace: 'nowrap',
      },
      onClick: () => { if (active) face.close(kind); else face.open({ kind, title }) },
    }, createElement('span', { 'aria-hidden': true }, '✦'), active ? face.t('close') : face.t('process'))
  }
  // 内嵌功能页逐页登记：每个可让 Agent 操作的子页一个 kind，右栏加载同源深链直达该页。
  const insightPages: ReadonlyArray<{ readonly kind: string; readonly titleKey: InsightKey; readonly view: string }> = [
    { kind: 'insight-hotspot', titleKey: 'aiPage.insight.hotspot', view: 'hotspot' },
    { kind: 'insight-trend', titleKey: 'aiPage.insight.trend', view: 'trend' },
    { kind: 'insight-intel', titleKey: 'aiPage.insight.intel', view: 'intel' },
    { kind: 'insight-fde', titleKey: 'aiPage.insight.fde', view: 'fde' },
    { kind: 'insight-consulting', titleKey: 'aiPage.insight.consulting', view: 'consulting' },
    { kind: 'insight-prospect', titleKey: 'aiPage.insight.prospect', view: 'prospect' },
    { kind: 'insight-asset', titleKey: 'aiPage.insight.asset', view: 'asset' },
    { kind: 'insight-settings', titleKey: 'aiPage.insight.settings', view: 'settings' },
  ]
  const marketingPages: ReadonlyArray<{ readonly id: string; readonly titleKey: InsightKey }> = [
    { id: 'creator-hub', titleKey: 'aiPage.marketing.creator-hub' },
    { id: 'geo', titleKey: 'aiPage.marketing.geo' },
    { id: 'nav', titleKey: 'aiPage.marketing.nav' },
    { id: 'seo', titleKey: 'aiPage.marketing.seo' },
    { id: 'scrm', titleKey: 'aiPage.marketing.scrm' },
    { id: 'google-leads', titleKey: 'aiPage.marketing.google-leads' },
    { id: 'acq', titleKey: 'aiPage.marketing.acq' },
    { id: 'kol', titleKey: 'aiPage.marketing.kol' },
    { id: 'objection', titleKey: 'aiPage.marketing.objection' },
    { id: 'settings', titleKey: 'aiPage.marketing.settings' },
  ]
  const dailyPages: ReadonlyArray<{ readonly kind: string; readonly titleKey: InsightKey; readonly view: string }> = [
    { kind: 'daily-artifacts', titleKey: 'aiPage.daily.artifacts', view: 'artifacts' },
    { kind: 'daily-creation', titleKey: 'aiPage.daily.creation', view: 'creation' },
    { kind: 'daily-word', titleKey: 'aiPage.daily.word', view: 'word' },
    { kind: 'daily-ppt', titleKey: 'aiPage.daily.ppt', view: 'ppt' },
    { kind: 'daily-excel', titleKey: 'aiPage.daily.excel', view: 'excel' },
    { kind: 'daily-tables', titleKey: 'aiPage.daily.tables', view: 'tables' },
    { kind: 'daily-code', titleKey: 'aiPage.daily.code', view: 'code' },
    { kind: 'daily-prototype', titleKey: 'aiPage.daily.prototype', view: 'prototype' },
    { kind: 'daily-mindmap', titleKey: 'aiPage.daily.mindmap', view: 'mindmap' },
    { kind: 'daily-flowchart', titleKey: 'aiPage.daily.flowchart', view: 'flowchart' },
    { kind: 'daily-meeting', titleKey: 'aiPage.daily.meeting', view: 'meeting' },
    { kind: 'daily-bid', titleKey: 'aiPage.daily.bid', view: 'bid-suite' },
    { kind: 'daily-research', titleKey: 'aiPage.daily.research', view: 'research' },
    { kind: 'daily-settings', titleKey: 'aiPage.daily.settings', view: 'settings' },
  ]
  // 右栏 iframe 页同样挂 connectFrame：主题/语言/当前会话 id 与主面板一致（编程页工作区依赖会话 id）。
  const connectedFramePage = (kind: string, src: string, titleKey: InsightKey) => ({
    kind,
    title: () => t(titleKey),
    render: ({ rootRef }: { rootRef: (element: Element | null) => void }) =>
      createElement('div', {
        ref: (element: HTMLDivElement | null) => { rootRef(element) },
        style: { display: 'flex', minHeight: 0, height: '100%' },
      }, createElement(Frame, { src, title: t(titleKey), connect: frameConnector })),
  })
  for (const definition of [
    ...insightPages.map(entry => connectedFramePage(entry.kind, `/intelligent-work?view=${entry.view}&aiSurface=side`, entry.titleKey)),
    ...dailyPages.map(entry => connectedFramePage(entry.kind, `/intelligent-work/daily?view=${entry.view}&aiSurface=side`, entry.titleKey)),
    // 营销工具功能页与设置页：右栏加载同源深链 ?feature=<id> 直达。
    ...marketingPages.map(entry => connectedFramePage(
      entry.id === 'settings' ? 'marketing-settings' : `marketing-${entry.id}`,
      entry.id === 'settings' ? '/marketing/settings?aiSurface=side' : `/marketing?feature=${entry.id}&aiSurface=side`,
      entry.titleKey,
    )),
    // 小世界是 React 壳而非 iframe：登记为普通页面，执行范围就是它的根节点。
    {
      kind: 'small-world',
      title: () => t('world.panel'),
      render: ({ rootRef }: { rootRef: (element: Element | null) => void }) =>
        createElement('div', { ref: (element: HTMLDivElement | null) => { rootRef(element) }, style: { minHeight: 0, height: '100%', display: 'flex', flexDirection: 'column' } },
          createElement(WorldShell, { t })),
    },
  ]) {
    ctx.effect(() => ctx.aiSurface.registerPage(definition), `awbotdsh-intelligent-work: ai surface ${definition.kind}`)
  }
  const aiTabs = (): { hooks: { aiSurfaceTabs: HostObservable<readonly AiSurfaceTab[]> } } =>
    ({ hooks: { aiSurfaceTabs: ctx.aiSurface.tabs } })
  const panelInject = (): PanelInjected => ({ connectFrame: frameConnector, ...aiTabs() })
  // 营销工具工作台并入本插件后仍保留独立入口：面板在 /marketing，用自带的消息名。
  const MARKETING_PANEL_ID = 'awbotdsh-intelligent-work-marketing'
  const marketingConnector = (frame: HTMLIFrameElement): (() => void) => connectFrame(ctx, frame, MARKETING_FRAME, handoff, {
    onOpenCollection: () => {
      pendingView.current = { view: 'collect', tab: 'settings' }
      ctx.layout.selectPanel(SLOT_ID as MainPanelId)
    },
  })
  // 当前会话 / 会话列表 / 工作区列表变化时广播 agent-context，三栏 iframe 跟随同一工程。
  const subscribeAgentContext = (): (() => void) => {
    const disposers: Array<() => void> = []
    const uiSession = ctx.get('uiSession') as NativeUISession | undefined
    const current = uiSession?.adapter?.current ?? uiSession?.current
    const sessions = ctx.get('sessions') as SessionsFace | undefined
    const workspaces = ctx.get('workspaces') as WorkspaceItemsFace | undefined
    for (const source of [current, sessions?.list, workspaces?.list]) {
      if (source && typeof source.subscribe === 'function') disposers.push(source.subscribe(broadcastAgentContext))
    }
    return () => { for (const dispose of disposers) dispose() }
  }
  ctx.effect(subscribeAgentContext, 'awbotdsh-intelligent-work: agent-context broadcast')
  const marketingInject = (): PanelInjected => ({ connectFrame: marketingConnector, ...aiTabs() })

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: SLOT_ID,
    locale: NS,
    inject: panelInject,
  }, (props: PanelProps) => createElement(Workbench, props)))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: SLOT_ID,
    order: 49,
    label: () => t('title'),
    locale: NS,
  }, Icon))
  // 日常工作：左侧独立菜单，进去是卡片工作台（招投标 / 做标书 / 写PPT / 多维表格 / AI 邮箱）。
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: DAILY_PANEL_ID,
    locale: NS,
    inject: panelInject,
  }, (props: PanelProps) => createElement(DailyWorkbench, props)))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: DAILY_PANEL_ID,
    order: 47,
    label: () => t('daily.panel'),
    locale: NS,
  }, DailyIcon))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: MARKETING_PANEL_ID,
    locale: NS,
    inject: marketingInject,
  }, (props: PanelProps) => createElement(MarketingWorkbench, props)))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: MARKETING_PANEL_ID,
    order: 48,
    label: () => t('marketing.panel'),
    locale: NS,
  }, MarketingIcon))

  // 写信附件与数字资产都走宿主原生目录选择器；缺失时只提示不可用。
  const pickDirectory = async (): Promise<string | null> => {
    const workspace: unknown = ctx.get('uiWorkspace')
    if (workspace === null || typeof workspace !== 'object' || typeof (workspace as { pickDirectory?: unknown }).pickDirectory !== 'function') {
      throw new Error(t('assets.pickerUnavailable'))
    }
    return (workspace as { pickDirectory: () => Promise<string | null> }).pickDirectory()
  }
  // AI 邮箱只在「日常工作」卡片里进入：主面板保留供卡片跳转，不再单独占侧栏入口。
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: MAIL_PANEL_ID,
    locale: NS,
  }, (props: PropsLocale<typeof NS>) => createElement(MailboxPanel, {
    ...props,
    pickDirectory,
  })))
  registerDocumentHandoff(ctx, handoff)
  // 数字资产：与工作台同属本插件，独立菜单入口与主面板（本地 / 云端 / 设置三页签）。
  const ASSETS_PANEL_ID = 'awbotdsh-intelligent-work-assets' as MainPanelId
  const openBinding = (): void => { openSettingsSection(ctx, 'account') }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: ASSETS_PANEL_ID,
    locale: NS,
  }, (props: PropsLocale<typeof NS>) => createElement(AssetsPanel, { ...props, pickDirectory, openBinding })))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: ASSETS_PANEL_ID,
    order: 46,
    label: () => t('assets.panel'),
    locale: NS,
  }, ({ size }: { size?: number }) => createElement('svg', {
    width: size ?? 18,
    height: size ?? 18,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  },
  createElement('path', { d: 'M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2.5h7A2.5 2.5 0 0 1 21 10v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' }),
  createElement('path', { d: 'M12 11.5v5M9.5 14h5' }))))
  // P2P 设置：智慧工作下所有 P2P 能力的唯一开关（大数据分片、知识包、数字资产共用一张网）。
  ctx.slots.inject('settings.app.general', () => ctx.slots.register({
    name: 'settings.app.general',
    id: SLOT_ID + '-p2p',
    order: 5,
    label: () => t('p2p.settingsTitle'),
    locale: NS,
  }, (props: PropsLocale<typeof NS>) => createElement(P2PSettingsCard, props)))
  // 飞书设置：应用凭证、CLI、授权登录与同步设置。
  ctx.slots.inject('settings.app.application', () => ctx.slots.register({
    name: 'settings.app.application',
    id: 'awbotdsh-intelligent-work-feishu',
    order: 20,
    label: () => t('feishu.settingsTitle'),
    locale: NS,
  }, (props: PropsLocale<typeof NS>) => createElement(FeishuSettingsCard, props)))
  // 小世界：社交 / 我的世界 / 私域直播 / 供需服务 / 应用中心收在同一个左侧导航下，
  // 不再为应用中心单独占宿主侧栏入口。
  const WORLD_PANEL_ID = 'awbotdsh-intelligent-ecosystem-world' as MainPanelId
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: WORLD_PANEL_ID,
    locale: NS,
    inject: () => aiTabs(),
  }, (props: PropsLocale<typeof NS> & InjectFace<{ hooks: { aiSurfaceTabs: HostObservable<readonly AiSurfaceTab[]> } }>) => {
    props.useAiSurfaceTabs(tabs => tabs)
    return createElement(WorldShell, {
      ...props,
      aiToggle: aiToggle('small-world', t('world.panel')),
    })
  }))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: WORLD_PANEL_ID,
    order: 51,
    label: () => t('world.panel'),
    locale: NS,
  }, ({ size }: { size?: number }) => createElement(WorldGlyph, { size: size ?? 18 })))
  applyKnowledgeClient(ctx)
  registerAiCoding(ctx, t, workbenchFrameConnector)
}

/**
 * 「AI 编程」页签：开始页卡片（排在 ComfyUI 之前）+ 三栏工作台主体。
 * @param ctx - 客户端根上下文，需要右侧栏页签注册表与槽位。
 * @param t - 本插件命名空间的翻译函数。
 * @param connect - 把工作台内的中栏 / 右栏 iframe 接入宿主消息协议。
 */
function registerAiCoding(ctx: Context, t: (key: InsightKey) => string, connect: (frame: HTMLIFrameElement) => () => void): void {
  const registerWith = (scope: Context, tabs: SidebarRightTabsFace | undefined): void => {
    const registerTab = tabs?.register
    if (!tabs || !registerTab) return
    // 必须保留 this 指向 sidebarRightTabs registry，脱离调用会读不到内部表。
    scope.effect(() => registerTab.call(tabs, {
      id: AI_CODING_ID,
      kind: AI_CODING_KIND,
      priority: 'builtin',
      title: () => t('aiCoding.tab'),
      // 25 排在文件（10）、终端（20）、浏览器（30）之后、ComfyUI（35）之前。
      guide: [{ id: 'ai-coding', order: 25, title: () => t('aiCoding.title'), description: () => t('aiCoding.description') }],
    }), 'awbotdsh-intelligent-work: AI coding tab type')
  }
  const tabs = ctx.get('sidebarRightTabs') as SidebarRightTabsFace | undefined
  if (tabs?.register) {
    registerWith(ctx, tabs)
  } else if (typeof ctx.inject === 'function') {
    // 兼容未把 sidebarRightTabs 声明进 inject 的旧组合：等服务到达后再登记，避免静默跳过。
    ctx.inject(['sidebarRightTabs'], (scope) => {
      registerWith(scope, scope.get('sidebarRightTabs') as SidebarRightTabsFace | undefined)
    })
  }
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: AI_CODING_ID,
    locale: NS,
  }, (props: PropsLocale<typeof NS>) => createElement(AiCodingHost, { ...props, connect })))
}
