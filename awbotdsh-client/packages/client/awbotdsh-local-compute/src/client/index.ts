/**
 * 本地算力（Client 半）：在「应用与基础设置」分组下注册一张卡，
 * 并在左侧栏提供一个入口。
 *
 * 卡片内容全部来自 `/api/local-compute` 控制面；浏览器侧不接触 Key 明文，
 * 也不计算任何积分。
 */
import { createElement, type ReactElement } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { AiSurfaceButtonInjected, AiSurfacePage, AiSurfaceTab } from '@aipdd/dsh-awbotdsh-api-link/client'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// 类型导入：引入 settings.app.application 的 SlotMap 声明。
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// 类型导入：引入 sidebar.panellist / main 的 SlotMap 声明。
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { LocalComputeCard } from './panel.js'
import { en, NS, zh } from './locales.js'

/** 左侧栏的「本地算力」图标：一个算力芯片（方框加引脚）。 */
function LocalComputeIcon({ size = 18 }: { size?: number }): ReactElement {
  return createElement(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': true },
    createElement('rect', { x: 7, y: 7, width: 10, height: 10, rx: 2 }),
    createElement('path', { d: 'M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4' }),
  )
}

export const inject = ['slots', 'locale', 'aiSurface', 'shortcuts']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'awbotdsh-local-compute: dictionaries')
  const t = ctx.locale.bind(NS)
  /**
   * 打开「应用与基础设置」并定位到指定卡片：
   * 先请求设置 shell 选中分区，再执行已注册的 `settings.open` 命令。
   */
  const openSettingsSection = (sectionId: string, cardId?: string): void => {
    if (cardId) window.dispatchEvent(new CustomEvent('dsh:settings-select-app-card', { detail: cardId }))
    window.dispatchEvent(new CustomEvent('dsh:settings-open-section', { detail: sectionId }))
    ctx.shortcuts.invoke('settings.open' as never, { region: 'page', modal: null, target: null })
  }
  // 设置里作为「应用与基础设置」分组下的一张卡，而不是独立的设置分区。
  ctx.slots.inject('settings.app.application', () =>
    ctx.slots.register({
      name: 'settings.app.application', id: 'awbotdsh-local-compute', order: 8, label: () => t('nav.localCompute'), locale: NS,
    }, () => LocalComputeCard({ t, onOpenApiSettings: () => { openSettingsSection('app-settings', 'awbotdsh-api-link') } })))
  // 「AI 处理」按钮：基座只给状态与回调，外观与位置由本页决定（放在标题旁）。
  const aiButton = (): ReactElement => {
    const face: AiSurfaceButtonInjected = ctx.aiSurface.button()
    const active = face.active('local-compute')
    return createElement('button', {
      type: 'button',
      'data-ai-surface-toggle': 'local-compute',
      'aria-pressed': active,
      title: face.enabled ? undefined : face.t('noSession'),
      disabled: !face.enabled,
      style: {
        display: 'inline-flex', alignItems: 'center', gap: 6, height: 28, padding: '0 10px', borderRadius: 999,
        border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))', background: 'transparent', color: 'inherit',
        fontSize: 12, lineHeight: 1, cursor: face.enabled ? 'pointer' : 'not-allowed', opacity: face.enabled ? 1 : 0.5,
        whiteSpace: 'nowrap',
      },
      onClick: () => {
        if (active) face.close('local-compute')
        else face.open({ kind: 'local-compute', title: t('nav.localCompute') })
      },
    }, createElement('span', { 'aria-hidden': true }, '✦'), active ? face.t('close') : face.t('process'))
  }
  // 左侧栏入口：与设置里的卡片是同一个面板，用户不必先进设置。
  // 排在小世界（order 51）之后，作为侧栏最后一项算力入口。
  type MainProps = PropsLocale<typeof NS> & InjectFace<{ hooks: { aiSurfaceTabs: HostObservable<readonly AiSurfaceTab[]> } }>
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: 'awbotdsh-local-compute', locale: NS,
    inject: () => ({ hooks: { aiSurfaceTabs: ctx.aiSurface.tabs } }),
  }, (props: MainProps) => {
    // 订阅右栏标签：标签开合后按钮的激活态即时刷新。
    props.useAiSurfaceTabs(tabs => tabs)
    return LocalComputeCard({ t, aiToggle: aiButton() })
  }))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: 'awbotdsh-local-compute', order: 53, label: () => t('nav.localCompute'), locale: NS,
  }, LocalComputeIcon))
  // AI 处理面：用户点「AI 处理」后，这个页面移入右栏，Agent 可在其中填表、点按钮。
  const page: AiSurfacePage = {
    kind: 'local-compute',
    title: () => t('nav.localCompute'),
    render: ({ rootRef }) => createElement('div', { ref: rootRef, style: { display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' } },
      createElement(LocalComputeCard, { t, aiToggle: aiButton() })),
  }
  ctx.effect(() => ctx.aiSurface.registerPage(page), 'awbotdsh-local-compute: ai surface')
}
