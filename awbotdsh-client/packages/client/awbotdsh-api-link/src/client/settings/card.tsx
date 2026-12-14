/**
 * 「API 与平台连接」卡片的组合层：一张设置区入口，两段内容。
 *
 * 上半是配对与 API Key（原「API 聚合设置」），下半是接口能力（原独立面板）。
 * 合成一张卡不是因为它们同类，而是因为它们同属"把平台接进来"这一件事：
 * 用户在一个位置就该看完配对状态、Key 状态、付费通道与余额，不必跨两个设置页找。
 */
import { createElement as h, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { NS } from '../locales.ts'
import { KeyPanel } from './key-panel.tsx'
import { MediaApiPanel } from '../media-api/media-api-panel.tsx'

/** 卡片属性：与设置区 section 的 locale 面一致，两个子面板共用同一命名空间。 */
type CardProps = PropsLocale<typeof NS>

/**
 * 渲染合并后的平台接入卡片。
 * @param props - 设置区传入的 locale 面。
 * @returns 卡片内容。
 */
export function ApiLinkCard(props: CardProps): ReactNode {
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 920 } },
    h('div', null,
      h('h2', { style: { margin: 0, fontSize: 17, fontWeight: 600, letterSpacing: '-.01em' } }, props.t('nav.api')),
      h('p', { style: { margin: '6px 0 0', fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary,#6b7280)' } }, props.t('api.sectionHint'))),
    h(KeyPanel, props),
    h(MediaApiPanel, props))
}
