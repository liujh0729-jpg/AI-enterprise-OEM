/**
 * Sidebar brand: platform identity when the device is bound, AWBotDSH artwork otherwise.
 * The status source polls the local link route and refreshes on login, switch and focus.
 */
import { createElement as h, type ReactNode } from 'react'
import { FishLogo, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SidebarBrandMarkOwnerProps, SidebarBrandNameOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { strOf } from '../support/json.js'
import css from './brand.module.css'


/** Identity already resolved to values the sidebar can render directly. */
export interface LinkBrandSnapshot {
  /** Both a username and an avatar URL are available. */
  identified: boolean
  /** The platform session token exists (device binding logged in with an account). */
  loggedIn: boolean
  username: string
  avatarUrl: string
}

/** Injected read share of the link brand source. */
export interface LinkBrandInjected {
  hooks: { linkBrand: HostObservable<LinkBrandSnapshot> }
}

const FALLBACK: LinkBrandSnapshot = { identified: false, loggedIn: false, username: '', avatarUrl: '' }

function avatarUrl(baseUrl: string, avatar: string): string {
  if (!avatar || !baseUrl) return avatar
  try {
    return new URL(avatar, baseUrl).toString()
  } catch {
    return avatar
  }
}

/**
 * Read the local platform-link status and publish a stable snapshot.
 * @returns the observable source plus its timer/listener disposal.
 */
export function createLinkBrandSource(): HostObservable<LinkBrandSnapshot> & { dispose(): void } {
  let snapshot: LinkBrandSnapshot = FALLBACK
  const listeners = new Set<() => void>()
  let timer: ReturnType<typeof setInterval> | undefined
  const publish = (next: LinkBrandSnapshot): void => {
    if (next.identified === snapshot.identified && next.loggedIn === snapshot.loggedIn
      && next.username === snapshot.username && next.avatarUrl === snapshot.avatarUrl) return
    snapshot = next
    for (const listener of listeners) listener()
  }
  const load = async (): Promise<void> => {
    try {
      const response = await fetch('/api/platform/link/status', { cache: 'no-store' })
      const value: unknown = await response.json()
      const fields = typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : {}
      const username = strOf(fields.username)
      const url = avatarUrl(strOf(fields.baseUrl), strOf(fields.avatar))
      publish({ identified: Boolean(username && url), loggedIn: Boolean(fields.loggedIn), username, avatarUrl: url })
    } catch {
      /* offline keeps the last resolved identity */
    }
  }
  const refresh = (): void => { void load() }
  const browser = typeof window !== 'undefined'
  void load()
  timer = setInterval(refresh, 20_000)
  if (browser) {
    window.addEventListener('focus', refresh)
    window.addEventListener('awbotdsh-link-changed', refresh)
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    dispose: () => {
      if (timer !== undefined) clearInterval(timer)
      timer = undefined
      if (browser) {
        window.removeEventListener('focus', refresh)
        window.removeEventListener('awbotdsh-link-changed', refresh)
      }
      listeners.clear()
    },
  }
}

/** Mark seat: platform avatar when known, the AWBotDSH whale otherwise. */
export function BrandMark({ size, useLinkBrand }: SidebarBrandMarkOwnerProps & InjectFace<LinkBrandInjected>): ReactNode {
  const brand = useLinkBrand(value => value)
  return brand.identified
    ? h('img', { className: css.avatar, src: brand.avatarUrl, width: size, height: size, alt: '' })
    : h(FishLogo, { size })
}

/** Name seat: platform username when known; otherwise the local-build badge with the client version. */
export function BrandName({ useLinkBrand, t }: SidebarBrandNameOwnerProps & InjectFace<LinkBrandInjected> & PropsLocale<'awbotdshApiLink'>): ReactNode {
  const brand = useLinkBrand(value => value)
  if (brand.identified) {
    return h('span', { className: css.name, title: brand.username }, brand.username)
  }
  const version = process.env.DSH_CLIENT_VERSION
  if (!version) return h('span', { className: css.name, title: t('brand.name') }, t('brand.name'))
  return h('span', {
    className: css.localBuild,
    title: t('brand.localBuild'),
    'data-copy-version': '',
    onClick: () => { void writeClipboard(version) },
  },
  h('span', { className: css.localBuildTitle }, t('brand.localBuild')),
  h('span', { className: css.localBuildVersion }, version))
}
