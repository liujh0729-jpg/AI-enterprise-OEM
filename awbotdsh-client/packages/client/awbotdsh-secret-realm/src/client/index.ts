import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement } from 'react'
import { en, NS, zh } from './locales.ts'
import { RealmPanel } from './panel.tsx'

export const inject = ['slots', 'locale', 'layout']

const PANEL_ID = 'awbotdsh-secret-realm' as MainPanelId
const SLOT_ID = 'awbotdsh-secret-realm'

function RealmIcon({ size = 18 }: { size?: number }) {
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
  createElement('path', { d: 'M3 20h18' }),
  createElement('path', { d: 'M5 20V9l7-5 7 5v11' }),
  createElement('path', { d: 'M9.5 20v-5.5h5V20' }),
  createElement('path', { d: 'M12 4v3' }),
  createElement('circle', { cx: 12, cy: 3, r: 1 }))
}

/**
 * 注册秘境奇遇侧栏入口与主面板。
 * @param ctx - 客户端 Context。
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'awbotdsh-secret-realm: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
  }, (props: PropsLocale<typeof NS>) => createElement(RealmPanel, props)))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: SLOT_ID,
    order: 52,
    label: () => t('title'),
    locale: NS,
  }, ({ size }: { size?: number }) => createElement(RealmIcon, { size: size ?? 18 })))
}
