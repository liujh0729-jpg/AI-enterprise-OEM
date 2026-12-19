/**
 * 小世界导航壳：左侧一列栏目（聊天、频道、联系人与订阅、Bot、我的世界、供需服务、
 * 应用中心、个人主页、私域直播），右侧渲染对应面板。
 *
 * 各面板来自小世界旧包的社交实现，取文案仍走短键（`./messages.ts` 统一加 `world.`
 * 前缀），数据统一经 `/api/awbotdsh/small-world`（`./api.ts`）。标题由导航承担，
 * 内容区不再重复栏目名；壳顶头部只保留世界状态与开放上线相关动作。
 */
import { createElement as h, useCallback, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button } from './button.tsx'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { AppCenterPanel } from '../appcenter.tsx'
import { NS } from '../locales.ts'
import { normalizeHome, type Home } from './home.ts'
import { worldRequest, type WorldStatus } from './api.ts'
import { worldTranslate, type WorldMessageKey, type WorldTranslate } from './messages.ts'
import { AppGlyph, BotGlyph, ChannelGlyph, ChatGlyph, ContactsGlyph, LiveGlyph, ProfileGlyph, SupplyGlyph, WorldGlyph } from './nav-icons.tsx'
import type { ThemeState } from './themes.ts'
import { themeStyle, useDarkMode } from './themes.ts'
import { BotPanel, ChannelHome, ChatPanel, FollowingPanel, ProfilePanel } from './social.tsx'
import { SupplyPanel } from './supply.tsx'
import { WorldView } from './world-view.tsx'
import { LivePanel } from './live.tsx'
import styles from './social.module.css'

type Section = 'chats' | 'channels' | 'contacts' | 'bots' | 'world' | 'supply' | 'appcenter' | 'profile' | 'live'

type NavItem = { key: Section; labelKey: WorldMessageKey; glyph: ReactNode }

/** 主机名是否是回环 / 私网地址：开发服务与内网部署才会用明文 http。 */
export function privateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!host) return false
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a = 0, b = 0] = host.split('.').map(Number)
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
  }
  if (host.includes(':')) {
    // IPv4 映射地址：URL 规范化成 ::ffff:7f00:1 这类十六进制写法，按内嵌 IPv4 判定，避免绕过回环检查。
    const words = ipv6Words(host)
    if (words.length === 8 && words.slice(0, 5).every(word => word === 0) && words[5] === 0xffff) {
      const high = words[6] ?? 0
      const low = words[7] ?? 0
      return privateHost([high >> 8, high & 255, low >> 8, low & 255].join('.'))
    }
    return host === '::1' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host)
  }
  return false
}

/** IPv6 字面量展开成 8 个 16 位字；格式不对时返回空数组。 */
function ipv6Words(host: string): number[] {
  const halves = host.split('::')
  if (halves.length > 2) return []
  const parse = (part: string | undefined): number[] => part ? part.split(':').map(word => Number.parseInt(word, 16)) : []
  const left = parse(halves[0])
  const right = halves.length === 2 ? parse(halves[1]) : []
  const missing = 8 - left.length - right.length
  if (halves.length === 2 ? missing < 1 : missing !== 0) return []
  const words = [...left, ...Array<number>(Math.max(0, missing)).fill(0), ...right]
  return words.every(word => Number.isInteger(word) && word >= 0 && word <= 0xffff) ? words : []
}

/** 访客页地址策略：https 一律放行；http 只在回环 / 私网主机上放行。 */
export function browsableWorldUrl(url: URL): boolean {
  if (url.username || url.password) return false
  if (url.protocol === 'https:') return true
  if (url.protocol !== 'http:') return false
  return privateHost(url.hostname)
}


/** 壳的属性：locale 面，外加由宿主页面放在头部的「AI 处理」按钮（可选，右栏里不重复）。 */
export interface WorldShellProps extends PropsLocale<typeof NS> {
  readonly aiToggle?: ReactNode
}

export function WorldShell(props: WorldShellProps) {
  const { aiToggle } = props
  const t: WorldTranslate = worldTranslate(props.t)
  const dark = useDarkMode()
  const [section, setSection] = useState<Section>('chats')
  const [chatTarget, setChatTarget] = useState<string | null>(null)
  const [appearance, setAppearance] = useState<ThemeState>()
  const [home, setHome] = useState<Home | null>(null)
  const [homeLoading, setHomeLoading] = useState(false)
  const [homeError, setHomeError] = useState('')
  const [status, setStatus] = useState<WorldStatus>()
  const [statusBusy, setStatusBusy] = useState(false)
  const [statusError, setStatusError] = useState('')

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

  const loadStatus = useCallback(async () => {
    setStatusBusy(true)
    setStatusError('')
    try {
      const data = await worldRequest()
      setStatus(data.status)
    } catch (cause) {
      setStatusError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setStatusBusy(false)
    }
  }, [])

  // 世界状态决定头部的开放上线 / 浏览入口，挂载时取一次，之后由刷新按钮重取。
  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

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

  const openWorld = useCallback(async () => {
    setStatusBusy(true)
    setStatusError('')
    try {
      await worldRequest('open')
      const data = await worldRequest()
      setStatus(data.status)
    } catch (cause) {
      setStatusError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setStatusBusy(false)
    }
  }, [])

  const closeWorld = useCallback(async () => {
    setStatusBusy(true)
    setStatusError('')
    try {
      await worldRequest('close')
      const data = await worldRequest()
      setStatus(data.status)
    } catch (cause) {
      setStatusError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setStatusBusy(false)
    }
  }, [])

  const onOpenWorld = useCallback(() => { void openWorld() }, [openWorld])
  const onCloseWorld = useCallback(() => { void closeWorld() }, [closeWorld])
  const onRefreshStatus = useCallback(() => { void loadStatus() }, [loadStatus])

  // 访客页地址只放行 https；本机回环 / 局域网私网地址（开发与内网部署）才允许 http。
  // 其余协议或主机一律按普通错误提示，不打开新窗口。
  const browseWorld = useCallback(() => {
    if (!status?.open || !status.baseUrl) return
    setStatusError('')
    try {
      const url = new URL(status.baseUrl)
      if (!browsableWorldUrl(url)) throw new Error(`${t('browseWorld')}: ${url.protocol}//${url.host}`)
      window.open(url.href, '_blank', 'noopener,noreferrer')
    } catch (cause) {
      setStatusError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [status, t])

  const style = useMemo(() => themeStyle(appearance?.theme, dark), [appearance, dark])

  const navigation: NavItem[] = [
    { key: 'chats', labelKey: 'chats', glyph: h(ChatGlyph) },
    { key: 'channels', labelKey: 'channelFeed', glyph: h(ChannelGlyph) },
    { key: 'contacts', labelKey: 'contacts', glyph: h(ContactsGlyph) },
    { key: 'bots', labelKey: 'bots', glyph: h(BotGlyph) },
    { key: 'world', labelKey: 'myWorld', glyph: h(WorldGlyph) },
    { key: 'supply', labelKey: 'supply', glyph: h(SupplyGlyph) },
    { key: 'appcenter', labelKey: 'appcenter', glyph: h(AppGlyph) },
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
              : section === 'appcenter' ? h('div', { id: 'awbotdsh-intelligent-ecosystem-appcenter' }, h(AppCenterPanel, props))
                : section === 'live' ? h(LivePanel, { request: worldRequest, t })
                  : h(ProfilePanel, { request: worldRequest, t })

  return h('section', { className: styles.social, style },
    h('header', { className: styles.worldHeader },
      h('div', { className: styles.worldHeading },
        h('span', { className: styles.worldMark, 'aria-hidden': 'true' }, h(WorldGlyph, { size: 18 })),
        h('div', null, h('h1', null, t('title')))),
      h('div', { className: styles.worldActions },
        aiToggle ?? null,
        status ? h(Tag, { tone: status.open ? 'success' : 'neutral' }, status.open ? t('opened') : t('closed')) : null,
        h(Button, { size: 'sm', disabled: statusBusy, onClick: onRefreshStatus }, t('refresh')),
        status?.open
          ? h(Button, { size: 'sm', variant: 'outline', disabled: statusBusy, onClick: onCloseWorld }, t('close'))
          : h(Button, { size: 'sm', variant: 'primary', disabled: statusBusy, onClick: onOpenWorld }, t('open')),
        h(Button, {
          size: 'sm',
          variant: 'outline',
          disabled: statusBusy || !status?.open || !status.baseUrl,
          onClick: browseWorld,
        }, t('browseWorld')))),
    statusError ? h('div', { className: styles.error, role: 'alert' }, statusError) : null,
    h('p', { className: styles.worldWarning, role: 'note' }, t('warningShort')),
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
