/**
 * 「AI 处理」面（Client 半）：功能页登记表、右栏标签与「AI 处理」按钮的状态面。
 * 已并入 `awbotdsh-api-link`，在 api-link 客户端入口里作为子插件挂载。
 *
 * 插件接入：
 * - `ctx.aiSurface.registerPage({ kind, title, render })` 登记页面；
 * - 页面里按自己的设计位置渲染按钮，状态来自 `ctx.aiSurface.button()`；
 * - `render` 绘制页面并把 `rootRef` 挂到最外层容器。
 *
 * 每个页面 kind 同时注册为一个右栏标签类型（正文共用本包的标签正文），
 * 所以标签条上直接显示页面名，按钮的打开/关闭状态也按 kind 精确区分。
 *
 * 页面执行走宿主路由（`/api/awbotdsh-ai-surface`）：右栏正文在同一个源上
 * 长轮询取指令、回传结果，宿主工具 `awbotdsh_ai_surface_observe/act`
 * 因此能观察和操作这一页。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AiSurfaceTab } from '../../ai-surface/contract.ts'
import './face.ts'
import { AiSurfaceBody, type AiSurfaceBodyInjected, type AiSurfaceOpenParams, type AiSurfacePage } from './body.tsx'
import { aiSurfaceButtonInjected, type AiSurfaceButtonInjected, type AiSurfaceLabelKey } from './button-injected.ts'
import { framePage, type AiSurfaceFramePage } from './frame-page.tsx'
import { NS, en, zh } from './locales.ts'

export type { AiSurfacePage, AiSurfaceOpenParams } from './body.tsx'
export type { AiSurfaceButtonInjected, AiSurfaceLabelKey } from './button-injected.ts'
export type { AiSurfaceCommandResult, AiSurfaceExecutorRequest, AiSurfaceRequestResult } from './exchange.ts'
export type { AiSurfaceAction, AiSurfaceActionOutcome, AiSurfaceElement, AiSurfaceObservation, AiSurfaceTab } from '../../ai-surface/contract.ts'

/** 本包标签实现的 id 前缀；每个页面 kind 的标签实现 id 为 `<前缀>:<kind>`。 */
export const AI_SURFACE_ID = '@aipdd/dsh-awbotdsh-api-link'

/** 基座对插件提供的接口（ctx.aiSurface）。 */
export interface AiSurfaceFacade {
  /** 登记一个页面：kind 必须唯一，同时注册右栏标签类型与正文。 */
  readonly registerPage: (page: AiSurfacePage) => () => void
  /** 页面渲染按钮用的状态面。 */
  readonly button: () => AiSurfaceButtonInjected
  /**
   * 同源 iframe 页面的规格 → 页面实现。页面实现依赖本包的运行时，
   * 消费者只描述 iframe（kind/src/title）。
   */
  readonly framePage: (spec: AiSurfaceFramePage) => AiSurfacePage
  /**
   * 右栏标签列表的可观察快照：消费者把「AI 处理」按钮注册到带 hooks 的
   * 槽位里，订阅它后标签开合时按钮的激活态即时刷新。
   */
  readonly tabs: HostObservable<readonly AiSurfaceTab[]>
  /** 按已登记的页面 kind 打开右栏三栏（供 iframe 页内「AI Agent」按钮经宿主转发调用）。 */
  readonly openPage: (kind: string) => void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 「AI 处理」基座：页面登记与按钮状态。 */
    aiSurface: AiSurfaceFacade
  }
}

export const inject = ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'uiSession', 'layout']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'awbotdsh-api-link: ai-surface dictionaries')
  const t = ctx.locale.bind(NS)
  const labels = (key: AiSurfaceLabelKey): string => t(`button.${key}`)
  const pages = new Map<string, AiSurfacePage>()
  // 快照引用稳定：sidebarRight.openTabs 只在变化时换引用，这里只在引用变化时映射一次。
  const sourceTabs = ctx.sidebarRight.openTabs
  let lastSource: ReturnType<typeof sourceTabs.getSnapshot> | undefined
  let lastTabs: readonly AiSurfaceTab[] = []
  const tabs: HostObservable<readonly AiSurfaceTab[]> = {
    getSnapshot: () => {
      const source = sourceTabs.getSnapshot()
      if (source !== lastSource) {
        lastSource = source
        lastTabs = source.map(tab => ({ sessionId: String(tab.sessionId), tabId: String(tab.tabId), kind: tab.kind }))
      }
      return lastTabs
    },
    subscribe: listener => sourceTabs.subscribe(listener),
  }
  type SessionRef = Parameters<typeof ctx.sidebarRight.openTabIn>[0]
  const currentSessionId = (): SessionRef | undefined =>
    (ctx.uiSession.adapter.current.getSnapshot().key as SessionRef | undefined)
  const open = (target: { kind: string; title: string }): void => {
    const sessionId = currentSessionId()
    if (sessionId === undefined) return
    const params: AiSurfaceOpenParams = { kind: target.kind, title: target.title, ownerId: AI_SURFACE_ID }
    // 全局面板占着主区时先切回会话：点「AI Agent」要把布局变成左对话、右功能页三栏。
    if (ctx.layout.panelInfo.getSnapshot().activePanelId !== null) ctx.layout.selectPanel(null)
    // 页面 kind 是运行时登记的，类型面按消费者各自对 SidebarRightTabParamsMap
    // 的声明合并收窄；这里在框架边界处做一次定向断言。
    ctx.sidebarRight.openTabIn(sessionId, target.kind, { params: params as never, revealIfOpened: true })
  }
  const facade: AiSurfaceFacade = {
    registerPage: (page) => {
      if (pages.has(page.kind)) throw new Error(`aiSurface: page kind "${page.kind}" is already registered`)
      pages.set(page.kind, page)
      const implementationId = `${AI_SURFACE_ID}:${page.kind}`
      const bodyInjected: AiSurfaceBodyInjected = { page }
      const disposeType = ctx.effect(() => ctx.sidebarRightTabs.register({
        id: implementationId,
        kind: page.kind,
        priority: 'builtin',
        title: () => page.title(),
      }), `awbotdsh-api-link: ai-surface tab type ${page.kind}`)
      const disposeBody = ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab', key: implementationId, locale: NS,
        inject: () => bodyInjected,
      }, AiSurfaceBody)), `awbotdsh-api-link: ai-surface tab body ${page.kind}`)
      return () => {
        disposeBody()
        disposeType()
        pages.delete(page.kind)
      }
    },
    button: () => aiSurfaceButtonInjected(ctx, open, labels, currentSessionId),
    framePage,
    tabs,
    openPage: (kind) => {
      const page = pages.get(kind)
      if (page !== undefined) open({ kind, title: page.title() })
    },
  }
  ctx.effect(() => ctx.provide('aiSurface', facade))
}
