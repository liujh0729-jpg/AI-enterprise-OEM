import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement, useEffect, useRef } from 'react'
import { en, NS, zh } from './locales.ts'
import { apply as applyKnowledgeClient } from './knowledge/client.tsx'
import { MailboxPanel } from './mail.tsx'
import { AssetsPanel } from './assets.tsx'
import { WorldSettings } from './world/settings.tsx'
import { P2PSettingsCard } from './p2p-settings.tsx'
import { WorldShell } from './world/world-shell.tsx'
import { WorldGlyph } from './world/nav-icons.tsx'
import styles from './index.module.css'

export const inject = ['slots', 'locale', 'uiSession', 'layout']

const SLOT_ID = 'awbotdsh-intelligent-work'
const DAILY_PANEL_ID = 'awbotdsh-intelligent-work-daily' as MainPanelId
const MAIL_PANEL_ID = 'awbotdsh-intelligent-work-mail' as MainPanelId
const LOCALE_MESSAGE = 'awbotdsh-intelligent-work:locale'
const THEME_MESSAGE = 'awbotdsh:theme'
const READY_MESSAGE = 'awbotdsh-intelligent-work:ready'
const OPEN_MAIL_MESSAGE = 'awbotdsh-intelligent-work:open-mail'
const OPEN_OFFICE_MESSAGE = 'awbotdsh-intelligent-work:open-office'
const OPEN_OFFICE_RESULT = 'awbotdsh-intelligent-work:open-office-result'
const SESSION_MESSAGE = 'awbotdsh-intelligent-work:session'
const NEED_SESSION_MESSAGE = 'awbotdsh-intelligent-work:need-session'

/** 本插件按需读取的客户端服务；用 ctx.get 读取，不扩展 Context 声明。 */
interface NativeUISession {
  current: {
    getSnapshot(): { props?: { sessionId?: string }; key?: string } | undefined
  } | undefined
}

interface NativeSidebarRight {
  openResource(address: string): void
}

/** 当前活动 Agent 会话 id；没有活动会话时返回空串。 */
function currentSessionId(ctx: Context): string {
  const uiSession = ctx.get('uiSession') as NativeUISession | undefined
  const session = uiSession?.current
  const snapshot = session ? session.getSnapshot() : undefined
  return snapshot?.props?.sessionId || snapshot?.key || ''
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

const INSIGHT_FRAME: FrameProtocol = { locale: LOCALE_MESSAGE, ready: READY_MESSAGE }
const MARKETING_FRAME: FrameProtocol = { locale: 'awbotdsh-marketing:locale', ready: 'awbotdsh-marketing:ready' }

interface PanelInjected {
  connectFrame(frame: HTMLIFrameElement): () => void
}

type PanelProps = PropsLocale<typeof NS> & PanelInjected

function connectFrame(ctx: Context, frame: HTMLIFrameElement, protocol: FrameProtocol = INSIGHT_FRAME): () => void {
  const sendLocale = (): void => {
    frame.contentWindow?.postMessage({
      type: protocol.locale,
      locale: ctx.locale.getLocale().active,
    }, window.location.origin)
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
  }
  const receive = (event: MessageEvent<unknown>): void => {
    if (event.source !== frame.contentWindow || event.origin !== window.location.origin) return
    if (typeof event.data !== 'object' || event.data === null) return
    if ('type' in event.data && event.data.type === protocol.ready) { sendLocale(); sendTheme(); sendSession() }
    if ('type' in event.data && event.data.type === NEED_SESSION_MESSAGE) sendSession()
    // 日常工作卡片里的「AI 邮箱」跳到宿主面板；邮箱 UI 只在 React 侧实现一次。
    if ('type' in event.data && event.data.type === OPEN_MAIL_MESSAGE) ctx.layout.selectPanel(MAIL_PANEL_ID)
    // 日常工作卡片里的「原生精修」把文档导出到会话工作区，再打开侧栏预览。
    if ('type' in event.data && event.data.type === OPEN_OFFICE_MESSAGE) {
      void openNativeOffice(ctx, frame, event.data as { what?: unknown; id?: unknown })
    }
  }
  window.addEventListener('message', receive)
  frame.addEventListener('load', sendLocale)
  frame.addEventListener('load', sendTheme)
  frame.addEventListener('load', sendSession)
  const unsubscribe = ctx.locale.subscribe(sendLocale)
  sendLocale()
  return () => {
    window.removeEventListener('message', receive)
    frame.removeEventListener('load', sendLocale)
    frame.removeEventListener('load', sendTheme)
    frame.removeEventListener('load', sendSession)
    themeObserver?.disconnect()
    unsubscribe()
  }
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

function Workbench(props: PanelProps) {
  return createElement('div', { className: styles.workbench },
    createElement(Frame, {
      src: '/intelligent-work',
      title: props.t('workbench.title'),
      connect: (element: HTMLIFrameElement) => props.connectFrame(element),
    }))
}

function DailyWorkbench(props: PanelProps) {
  return createElement('div', { className: styles.workbench },
    createElement(Frame, {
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

function MarketingWorkbench(props: PanelProps) {
  return createElement('div', { className: styles.workbench },
    createElement(Frame, {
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
  const frameConnector = (frame: HTMLIFrameElement): (() => void) => connectFrame(ctx, frame)
  const panelInject = (): PanelInjected => ({ connectFrame: frameConnector })
  // 营销工具工作台并入本插件后仍保留独立入口：面板在 /marketing，用自带的消息名。
  const MARKETING_PANEL_ID = 'awbotdsh-intelligent-work-marketing'
  const marketingConnector = (frame: HTMLIFrameElement): (() => void) => connectFrame(ctx, frame, MARKETING_FRAME)
  const marketingInject = (): PanelInjected => ({ connectFrame: marketingConnector })

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: SLOT_ID,
    locale: NS,
    inject: panelInject,
  }, Workbench))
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
  }, DailyWorkbench))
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
  }, MarketingWorkbench))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: MARKETING_PANEL_ID,
    order: 48,
    label: () => t('marketing.panel'),
    locale: NS,
  }, MarketingIcon))

  // 小世界设置：运行管理、配对、备份恢复、主题与源码。
  ctx.slots.inject('settings.app.application', () => ctx.slots.register({
    name: 'settings.app.application',
    id: 'awbotdsh-intelligent-ecosystem-world-settings',
    order: 6,
    label: () => t('world.settingsTitle'),
    locale: NS,
  }, (props: PropsLocale<typeof NS>) => createElement(WorldSettings, props)))
  // AI 邮箱只在「日常工作」卡片里进入：主面板保留供卡片跳转，不再单独占侧栏入口。
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: MAIL_PANEL_ID,
    locale: NS,
  }, (props: PropsLocale<typeof NS>) => createElement(MailboxPanel, props)))
  // 数字资产：与工作台同属本插件，独立菜单入口与主面板（本地 / 云端 / 设置三页签）。
  const ASSETS_PANEL_ID = 'awbotdsh-intelligent-work-assets' as MainPanelId
  // 目录选择走宿主 uiWorkspace 的原生选择器（可选服务，缺失时只保留手填路径）。
  const pickDirectory = async (): Promise<string | null> => {
    const workspace: unknown = ctx.get('uiWorkspace')
    if (workspace === null || typeof workspace !== 'object' || typeof (workspace as { pickDirectory?: unknown }).pickDirectory !== 'function') {
      throw new Error(t('assets.pickerUnavailable'))
    }
    return (workspace as { pickDirectory: () => Promise<string | null> }).pickDirectory()
  }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: ASSETS_PANEL_ID,
    locale: NS,
  }, (props: PropsLocale<typeof NS>) => createElement(AssetsPanel, { ...props, pickDirectory })))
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
  // 小世界：社交 / 我的世界 / 私域直播 / 供需服务 / 应用中心收在同一个左侧导航下，
  // 不再为应用中心单独占宿主侧栏入口。
  const WORLD_PANEL_ID = 'awbotdsh-intelligent-ecosystem-world' as MainPanelId
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: WORLD_PANEL_ID,
    locale: NS,
  }, (props: PropsLocale<typeof NS>) => createElement(WorldShell, props)))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: WORLD_PANEL_ID,
    order: 51,
    label: () => t('world.panel'),
    locale: NS,
  }, ({ size }: { size?: number }) => createElement(WorldGlyph, { size: size ?? 18 })))
  applyKnowledgeClient(ctx)
}
