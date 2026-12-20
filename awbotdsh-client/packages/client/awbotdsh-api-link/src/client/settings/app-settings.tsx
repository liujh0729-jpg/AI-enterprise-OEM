/**
 * Consolidated 「应用设置」 page: every app and shared setting as a card,
 * grouped into 基础设置 (shared infrastructure) and 应用设置 (product apps).
 * Cards are owned by their feature plugins through the two settings.app slots.
 */
import { createElement as h, useEffect, useState, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './app-settings.module.css'
import type { LinkKey } from '../locales.ts'
import { NS } from '../locales.ts'

/** One card row projected from a slot ledger entry. */
export interface AppCardRow {
  id: string
  label: string
}

/** Both groups shown on the App settings page. */
export interface AppCardsSnapshot {
  general: AppCardRow[]
  application: AppCardRow[]
}

/** Injected read share of the app-card ledger projection. */
export interface AppSettingsInjected {
  hooks: { appCards: HostObservable<AppCardsSnapshot> }
}

/** Props of the App settings section entry. */
export type AppSettingsProps = PropsRuntime<'settings.section'>
  & PropsRenderSlots<'settings.app.general' | 'settings.app.application'>
  & InjectFace<AppSettingsInjected>
  & PropsLocale<typeof NS>

const EMPTY: AppCardsSnapshot = { general: [], application: [] }

/**
 * Project both card ledgers into ordered, localized rows.
 * @param ctx - client context owning the slot and locale ledgers.
 * @returns an observable source that follows entry and locale changes.
 */
export function createAppCardsSource(ctx: Context): HostObservable<AppCardsSnapshot> {
  let snapshot: AppCardsSnapshot = EMPTY
  let generalVersion = -1
  let applicationVersion = -1
  let revision = -1
  const getSnapshot = (): AppCardsSnapshot => {
    const nextGeneral = ctx.slots.getVersion('settings.app.general')
    const nextApplication = ctx.slots.getVersion('settings.app.application')
    const localeRevision = ctx.locale.getSnapshot().revision
    if (nextGeneral !== generalVersion || nextApplication !== applicationVersion || localeRevision !== revision) {
      generalVersion = nextGeneral
      applicationVersion = nextApplication
      revision = localeRevision
      const rows = (key: 'settings.app.general' | 'settings.app.application'): AppCardRow[] =>
        ctx.slots.entries(key)
          .map(entry => ({
            id: entry.options.id ?? '',
            label: resolveSlotLabel(entry.options.label) ?? entry.options.id ?? '',
            order: entry.options.order ?? 0,
          }))
          .filter(row => row.id !== '')
          .sort((a, b) => a.order - b.order)
          .map(row => ({ id: row.id, label: row.label }))
      snapshot = { general: rows('settings.app.general'), application: rows('settings.app.application') }
    }
    return snapshot
  }
  return {
    getSnapshot,
    subscribe: (listener) => {
      const offGeneral = ctx.slots.subscribe('settings.app.general', listener)
      const offApplication = ctx.slots.subscribe('settings.app.application', listener)
      const offLocale = ctx.locale.subscribe(listener)
      return () => {
        offGeneral()
        offApplication()
        offLocale()
      }
    },
  }
}

function descriptionKey(id: string): LinkKey {
  return `app.card.${id}.desc` as LinkKey
}

/**
 * Render the App settings page: grouped cards plus the selected page inline.
 * @param props - section runtime, declared child renderers, ledger hook and locale face.
 * @returns the settings page element tree.
 */
export function AppSettings({ t, renderSlot, useAppCards, close }: AppSettingsProps): ReactNode {
  const cards = useAppCards(value => value)
  const [selected, setSelected] = useState<string | undefined>(undefined)
  // 其他插件可以请求打开某一卡片（例如本地算力 → API 与平台连接）：
  // 事件携带卡片 id，设置页打开到本分区时自动选中。
  useEffect(() => {
    const onSelect = (event: Event): void => {
      const id = (event as CustomEvent<unknown>).detail
      if (typeof id === 'string' && id) setSelected(id)
    }
    window.addEventListener('dsh:settings-select-app-card', onSelect)
    return () => { window.removeEventListener('dsh:settings-select-app-card', onSelect) }
  }, [])
  const general = cards.general
  const application = cards.application
  const activeInGeneral = selected !== undefined && general.some(row => row.id === selected)
  const active = selected === undefined
    ? undefined
    : general.find(row => row.id === selected) ?? application.find(row => row.id === selected)

  const card = (row: AppCardRow): ReactNode => h('button', {
    type: 'button',
    className: `${css.card} ${selected === row.id ? css.cardActive : ''}`,
    'data-app-id': row.id,
    onClick: () => { setSelected(row.id) },
  },
  h('span', { className: css.cardCopy },
    h('strong', { className: css.cardTitle }, row.label),
    h('span', { className: css.cardDesc }, t(descriptionKey(row.id)))),
  h(IconChevronRightOutlineRegular, { size: 14 }))

  return h('section', { className: css.root },
    h('header', { className: css.header },
      h('h2', { className: css.title }, t('app.title')),
      h('p', { className: css.hint }, t('app.hint'))),
    active === undefined && general.length > 0 && h('section', { className: css.group },
      h('h3', { className: css.groupTitle }, t('app.general')),
      h('div', { className: css.grid }, ...general.map(row => h('span', { key: row.id, className: css.cardCell }, card(row))))),
    active === undefined && application.length > 0 && h('section', { className: css.group },
      h('h3', { className: css.groupTitle }, t('app.application')),
      h('div', { className: css.grid }, ...application.map(row => h('span', { key: row.id, className: css.cardCell }, card(row))))),
    active === undefined && general.length === 0 && application.length === 0 && h('div', { className: css.empty }, t('app.empty')),
    active !== undefined && h('section', { className: css.detail },
      h('button', { type: 'button', className: css.back, onClick: () => { setSelected(undefined) } }, '← ' + t('app.back')),
      h('div', { className: css.detailBody },
        activeInGeneral
          ? renderSlot('settings.app.general', { close }, { only: active.id })
          : renderSlot('settings.app.application', { close }, { only: active.id }))))
}
