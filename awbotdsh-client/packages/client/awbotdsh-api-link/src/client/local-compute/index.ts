/**
 * 本地算力（Client 半）：在「应用与基础设置」分组下注册一张卡，
 * 并在左侧栏提供一个入口。
 *
 * 卡片内容全部来自 `/api/local-compute` 控制面；浏览器侧不接触 Key 明文，
 * 也不计算任何积分。
 */
import { createElement, type ReactElement } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { AiSurfaceButtonInjected, AiSurfacePage, AiSurfaceTab } from '../ai-surface/index.ts'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// 类型导入：引入 settings.app.application 的 SlotMap 声明。
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// 类型导入：引入 sidebar.panellist / main 的 SlotMap 声明。
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
// 类型导入：引入 uiWorkspace.startSession 声明。
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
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

export const inject = ['slots', 'locale', 'aiSurface', 'shortcuts', 'uiWorkspace']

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
  /**
   * AI 自动配置：打开三栏布局的 Agent 会话，并预填共享算力配置提示词。
   * 用户点击发送后由 Agent 检查并完成剩余配置与下载。
   */
  const startAiAutoConfig = (reason?: string): void => {
    ctx.uiWorkspace.startSession(undefined, {
      prompt: [
        '请帮我完成 AWBotDSH「本地算力」的共享算力自动配置。',
        ...(reason ? [`当前开启接单失败的原因：${reason}`] : []),
        '1. 先检查本机算力状态与「本地算力」面板状态：AIPDD API Key 是否已配置、AIPDD CLI 是否登录、已安装的模型、运行时与模型能力。',
        '2. 按顺序补齐：必要的环境与模型下载（例如 Ollama 模型、ComfyUI 环境、FunASR 依赖与模型），并在需要安装或下载前用中文说明会做什么、占用多大空间，得到我的同意后再执行。',
        '3. 配置完成后运行能力检测与免费试单；只有试单通过且环境就绪时才开启共享算力接单开关。',
        '4. 每一步都用中文告诉我结果；失败时给出原因和可操作的解决办法，不要跳过我的确认。',
      ].join('\n'),
      clearPreviousDraft: true,
    })
  }
  // 设置里作为「应用与基础设置」分组下的一张卡，而不是独立的设置分区。
  ctx.slots.inject('settings.app.application', () =>
    ctx.slots.register({
      name: 'settings.app.application', id: 'awbotdsh-local-compute', order: 8, label: () => t('nav.localCompute'), locale: NS,
    }, () => LocalComputeCard({
      t,
      onOpenApiSettings: () => { openSettingsSection('app-settings', 'awbotdsh-api-link') },
      onAiAutoConfig: startAiAutoConfig,
    })))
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
    return LocalComputeCard({
      t, aiToggle: aiButton(),
      onOpenApiSettings: () => { openSettingsSection('app-settings', 'awbotdsh-api-link') },
      onAiAutoConfig: startAiAutoConfig,
    })
  }))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: 'awbotdsh-local-compute', order: 53, label: () => t('nav.localCompute'), locale: NS,
  }, LocalComputeIcon))
  // AI 处理面：用户点「AI 处理」后，这个页面移入右栏，Agent 可在其中填表、点按钮。
  const page: AiSurfacePage = {
    kind: 'local-compute',
    title: () => t('nav.localCompute'),
    render: ({ rootRef }) => createElement('div', { ref: rootRef, style: { display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' } },
      createElement(LocalComputeCard, {
        t, aiToggle: aiButton(),
        onOpenApiSettings: () => { openSettingsSection('app-settings', 'awbotdsh-api-link') },
        onAiAutoConfig: startAiAutoConfig,
      })),
  }
  ctx.effect(() => ctx.aiSurface.registerPage(page), 'awbotdsh-local-compute: ai surface')
}
