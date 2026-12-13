/**
 * 小世界导航壳：左侧一列栏目（聊天、频道、联系人与订阅、Bot、我的世界、供需服务、
 * 个人主页、私域直播），右侧渲染对应面板；应用中心已有独立入口，不放进这列导航。
 *
 * 各面板来自小世界旧包的社交实现，取文案仍走短键（`./messages.ts` 统一加 `world.`
 * 前缀），数据统一经 `/api/awbotdsh/small-world`（`./api.ts`）。标题由导航承担，
 * 内容区不再重复栏目名。
 */
import { createElement as h, useCallback, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { NS } from '../locales.ts'
import { normalizeHome, type Home } from './home.ts'
import { worldRequest } from './api.ts'
import { worldTranslate, type WorldMessageKey, type WorldTranslate } from './messages.ts'
import { BotGlyph, ChannelGlyph, ChatGlyph, ContactsGlyph, LiveGlyph, ProfileGlyph, SupplyGlyph, WorldGlyph } from './nav-icons.tsx'
import type { ThemeState } from './themes.ts'
import { themeStyle, useDarkMode } from './themes.ts'
import { BotPanel, ChannelHome, ChatPanel, FollowingPanel, ProfilePanel } from './social.tsx'
import { SupplyPanel } from './supply.tsx'
import { WorldView } from './world-view.tsx'
import { LivePanel } from './live.tsx'
import styles from './social.module.css'

type Section = 'chats' | 'channels' | 'contacts' | 'bots' | 'world' | 'supply' | 'profile' | 'live'

type NavItem = { key: Section; labelKey: WorldMessageKey; glyph: ReactNode }

export function WorldShell(props: PropsLocale<typeof NS>) {
  const t: WorldTranslate = worldTranslate(props.t)
  const dark = useDarkMode()
  const [section, setSection] = useState<Section>('chats')
  const [chatTarget, setChatTarget] = useState<string | null>(null)
  const [appearance, setAppearance] = useState<ThemeState>()
  const [home, setHome] = useState<Home | null>(null)
  const [homeLoading, setHomeLoading] = useState(false)
  const [homeError, setHomeError] = useState('')

  // 主题只影响本面板配色；取不到时沿用宿主默认色板，不打断内容。
  useEffect(() => {
    void (async () => {
      try {
        const data = await worldRequest('small-world:themes')
        setAppearance(data.result as ThemeState)
      } catch {
        // 忽略：主题是可选装饰。
      }
    })()
  }, [])

  const loadHome = useCallback(async () => {
    setHomeLoading(true)
    setHomeError('')
    try {
      const data = await worldRequest('small-world:home')
      setHome(normalizeHome(data.result))
    } catch (cause) {
      setHomeError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setHomeLoading(false)
    }
  }, [])

  // 我的世界按需加载：切到该栏目才拉一次首页数据。
  useEffect(() => {
    if (section !== 'world' || home) return
    void loadHome()
  }, [home, loadHome, section])

  const onSelect = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const next = event.currentTarget.dataset.section as Section | undefined
    if (next) setSection(next)
  }, [])

  const onChat = useCallback((conversationId: string) => {
    setChatTarget(conversationId)
    setSection('chats')
  }, [])

  const style = useMemo(() => themeStyle(appearance?.theme, dark), [appearance, dark])

  const navigation: NavItem[] = [
    { key: 'chats', labelKey: 'chats', glyph: h(ChatGlyph) },
    { key: 'channels', labelKey: 'channelFeed', glyph: h(ChannelGlyph) },
    { key: 'contacts', labelKey: 'contacts', glyph: h(ContactsGlyph) },
    { key: 'bots', labelKey: 'bots', glyph: h(BotGlyph) },
    { key: 'world', labelKey: 'myWorld', glyph: h(WorldGlyph) },
    { key: 'supply', labelKey: 'supply', glyph: h(SupplyGlyph) },
    { key: 'profile', labelKey: 'profile', glyph: h(ProfileGlyph) },
    { key: 'live', labelKey: 'live', glyph: h(LiveGlyph) },
  ]

  const panel = section === 'chats' ? h(ChatPanel, { request: worldRequest, t, initialConversationId: chatTarget })
    : section === 'channels' ? h(ChannelHome, { request: worldRequest, t })
      : section === 'contacts' ? h(FollowingPanel, { request: worldRequest, t })
        : section === 'bots' ? h(BotPanel, { request: worldRequest, t, onChat })
          : section === 'world'
            ? h('div', { className: styles.channelHome },
              h(WorldView, { home, loading: homeLoading, t }),
              homeError ? h('div', { className: styles.error, role: 'alert' }, homeError) : null)
            : section === 'supply' ? h(SupplyPanel, { request: worldRequest, t })
              : section === 'live' ? h(LivePanel, { request: worldRequest, t })
                : h(ProfilePanel, { request: worldRequest, t })

  return h('section', { className: styles.social, style },
    h('div', { className: styles.productShell },
      h('nav', { className: styles.productNav, 'aria-label': t('socialTitle') },
        h('div', { className: styles.navGroup }, navigation.map(item => h('button', {
          key: item.key,
          type: 'button',
          'data-section': item.key,
          className: section === item.key ? styles.navButtonActive : styles.navButton,
          'aria-current': section === item.key ? 'page' : undefined,
          onClick: onSelect,
        }, h('span', { className: styles.navMark, 'aria-hidden': 'true' }, item.glyph), h('span', null, t(item.labelKey)))))),
      h('div', { className: styles.workspace }, panel)))
}
