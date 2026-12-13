/**
 * 我的世界：小世界首页内容概览（博客、相册与视频、频道、直播状态、最近聊天）。
 * 只读展示，编辑与发布在访客页与各社交栏目里完成；数据来自 `small-world:home`。
 */
import { createElement as h, type ReactNode } from 'react'
import { IconLoadingOutlineMedium, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Home } from './home.ts'
import type { WorldTranslate } from './messages.ts'
import shared from './social.module.css'
import styles from './panel.module.css'

function Empty({ children }: { children: ReactNode }) {
  return h('div', { className: shared.empty }, children)
}

function Section({ title, count, children }: { title: string; count?: number; children?: ReactNode }) {
  return h('section', { className: styles.worldSection, 'aria-label': title },
    h('div', { className: styles.worldSectionHead },
      h('h3', null, title),
      count === undefined ? null : h(Tag, { tone: 'neutral' }, String(count))),
    children)
}

export function WorldView({ home, loading, t }: { home: Home | null; loading: boolean; t: WorldTranslate }) {
  if (loading) return h('div', { className: shared.loading }, h(IconLoadingOutlineMedium, { size: 18 }), t('loadingHome'))
  if (!home) return h('div', { className: shared.empty }, t('empty'))

  return h('div', { className: styles.worldList },
    h(Section, { title: t('blog'), count: home.contents.length },
      home.contents.length
        ? h('div', { className: styles.plainList }, home.contents.map(item => h('article', { key: item.id, className: styles.plainRow },
          h('strong', null, item.title),
          item.body ? h('p', null, item.body) : null)))
        : h(Empty, null, t('emptyBlog'))),
    h(Section, { title: t('gallery'), count: home.gallery.length },
      home.gallery.length
        ? h('div', { className: styles.plainList }, home.gallery.map(item => h('article', { key: item.id, className: styles.plainRow },
          h('strong', null, item.title),
          h('p', null, item.kind === 'video' ? t('video') : t('galleryItem')))))
        : h(Empty, null, t('emptyGallery'))),
    h(Section, { title: t('channels'), count: home.channels.length },
      home.channels.length
        ? h('div', { className: styles.plainList }, home.channels.map(channel => h('article', { key: channel.id, className: styles.plainRow },
          h('strong', null, channel.name),
          h('p', null, channel.custom ? t('customChannel') : t('channel')))))
        : h(Empty, null, t('emptyChannels'))),
    h(Section, { title: t('live') },
      h('div', { className: styles.liveRow },
        h('span', { className: styles.liveDot, 'data-active': home.live.active ? 'true' : 'false', 'aria-hidden': true }),
        h('p', null, home.live.active ? t('liveActive') : (home.live.message || t('liveHint'))))),
    h(Section, { title: t('chat'), count: home.chats.length },
      home.chats.length
        ? h('div', { className: styles.plainList }, home.chats.map(thread => h('article', { key: thread.id, className: styles.plainRow },
          h('strong', null, thread.kind === 'group' ? t('groupChat') : t('directChat')),
          h('p', null, `${thread.message_count} ${t('messages')}`))))
        : h(Empty, null, t('emptyChat'))))
}
