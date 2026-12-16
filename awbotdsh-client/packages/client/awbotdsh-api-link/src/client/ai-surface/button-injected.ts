/**
 * 「AI 处理」按钮的状态面：由 apply 闭包构造，页面组件只读这一份普通数据
 * 与回调，不接触 ctx；按钮的外观由各页面自己决定（UI 不跨插件共享）。
 */
import type { Context } from '@deepseek-ai/cordis'

/** 按钮文案的键。 */
export type AiSurfaceLabelKey = 'process' | 'close' | 'noSession'

/** 页面渲染按钮所需的数据与回调。 */
export interface AiSurfaceButtonInjected {
  /** 打开本页面的右栏标签（已开则揭示）。 */
  readonly open: (target: { kind: string; title: string }) => void
  /** 关闭本会话里该页面的「AI 处理」标签。 */
  readonly close: (kind: string) => void
  /** 该种类是否已开在本会话的右栏。 */
  readonly active: (kind: string) => boolean
  /** 是否有可操作的会话；false 时按钮禁用并显示 `t('noSession')`。 */
  readonly enabled: boolean
  /** 当前语言的按钮文案（每次调用读取，语言切换即时生效）。 */
  readonly t: (key: AiSurfaceLabelKey) => string
}

/** 一个右栏标签的最小读取面。 */
interface OpenTabRecord {
  readonly sessionId: string
  readonly tabId: string
  readonly kind: string
}

/** 右栏控制器的最小读取面。 */
interface SidebarRightRead {
  readonly openTabs: { getSnapshot(): readonly OpenTabRecord[] }
  readonly closeIn: (sessionId: string, tabId: string) => void
}

/**
 * 构造按钮状态面。
 *
 * 页面通常在全局面板里显示，此时右栏没有「on-screen 会话」（`sidebarRight.mounted`
 * 为 undefined）。这里改用 `uiSession` 当前会话：按钮保持可点，打开时由调用方
 * 把主区切回会话再在该会话右栏打开页面，形成左对话、右功能页的三栏样式。
 *
 * @param ctx - 客户端根上下文（读取 sidebarRight）。
 * @param open - 打开右栏标签。
 * @param labels - 命名空间绑定的翻译函数。
 * @param sessionId - 取当前会话 id（全局面板下同样有值）。
 * @returns 普通数据与回调。
 */
export function aiSurfaceButtonInjected(
  ctx: Context,
  open: AiSurfaceButtonInjected['open'],
  labels: (key: AiSurfaceLabelKey) => string,
  sessionId: () => string | undefined,
): AiSurfaceButtonInjected {
  const controller = ctx.get('sidebarRight') as SidebarRightRead | undefined
  return {
    open,
    // 关闭只针对该页面的标签本身；没有打开的标签时不做任何事。
    close: kind => {
      const current = sessionId()
      if (current === undefined) return
      const tab = (controller?.openTabs.getSnapshot() ?? [])
        .find(candidate => candidate.kind === kind && candidate.sessionId === current)
      if (tab !== undefined) controller?.closeIn(current, tab.tabId)
    },
    active: kind => {
      const current = sessionId()
      return current !== undefined
        && (controller?.openTabs.getSnapshot() ?? []).some(tab => tab.kind === kind && tab.sessionId === current)
    },
    enabled: sessionId() !== undefined,
    t: labels,
  }
}
