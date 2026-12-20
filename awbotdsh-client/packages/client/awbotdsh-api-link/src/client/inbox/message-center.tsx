/**
 * 全局消息小铃铛：固定在功能界面右上角，聚合平台（含 AIworkin 社交）与 AIPDD 消息。
 *
 * 只负责展示与交互；来源聚合、凭据与已读回写在 Host 半（inbox/messages.ts），
 * 浏览器通过本插件自己的 `/api/platform/link/messages*` 路由读写，不直接持有令牌或 Key。
 */
import { useEffect, useRef, useState } from 'react'
import type { HostObservable, InjectFace, PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { MessageCenterItem, MessageCenterSnapshot } from '../../inbox/types.ts'
import type { LinkKey } from '../locales.ts'
import css from './message-center.module.css'

/** Injected read share of the message-center source. */
export interface MessageCenterInjected {
  hooks: { messages: HostObservable<MessageCenterSnapshot> }
  refresh: () => void
}

type MessageCenterProps = InjectFace<MessageCenterInjected> & PropsLocale<'awbotdshApiLink'> & {
  /**
   * Anchor the popover with fixed positioning measured from the trigger.
   * Required where the trigger sits inside a clipped container (the sidebar
   * footer), so the list can open above the bell instead of being cropped.
   */
  floating?: boolean | undefined
}

/** Local Host route result: the snapshot itself on success, `{ error }` on failure. */
type RouteResult = (MessageCenterSnapshot & { error?: string }) | { error?: string } | null

async function call(t: TranslateNS<'awbotdshApiLink'>, action: string, payload: Record<string, unknown> = {}): Promise<void> {
  const response = await fetch('/api/platform/link/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = await response.json().catch(() => null) as RouteResult
  if (data !== null && data.error) throw new Error(data.error)
  if (!response.ok) throw new Error(t('inbox.requestFailed'))
}

function sourceLabel(t: TranslateNS<'awbotdshApiLink'>, item: MessageCenterItem): string {
  if (item.source === 'aiworkin') return t('inbox.source.aiworkin')
  if (item.source === 'aipdd') return t('inbox.source.aipdd')
  return item.categoryLabel || t('inbox.source.platform')
}

function timeOf(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

/**
 * @param props - the message snapshot source and its refresh callback, plus locale and an optional floating anchor.
 * @returns the bell trigger with its unread badge and the popover message list.
 */
export function MessageCenterBell({ useMessages, refresh, t, floating = false }: MessageCenterProps) {
  const snapshot = useMessages(value => value)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [detail, setDetail] = useState<MessageCenterItem>()
  const [anchor, setAnchor] = useState<{ left: number; bottom: number }>()
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      // 详情页里先退出详情，再关闭弹层。
      if (detail !== undefined) setDetail(undefined)
      else setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [open, detail])

  // 侧边栏底部有 overflow 裁剪：打开时按触发按钮位置换算成 fixed 锚点，让列表向上展开。
  useEffect(() => {
    if (!open || !floating) return
    const place = (): void => {
      const rect = root.current?.getBoundingClientRect()
      if (rect !== undefined) setAnchor({ left: rect.left, bottom: window.innerHeight - rect.top + 8 })
    }
    place()
    window.addEventListener('resize', place)
    return () => { window.removeEventListener('resize', place) }
  }, [open, floating])

  const toggle = (): void => {
    const next = !open
    setOpen(next)
    setError('')
    if (!next) setDetail(undefined)
    if (next) refresh()
  }

  const run = async (key: string, action: string, payload: Record<string, unknown>): Promise<void> => {
    setBusy(key)
    setError('')
    try {
      await call(t, action, payload)
      refresh()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('bell.failed'))
    } finally {
      setBusy('')
    }
  }

  /** 打开详情：未读先回写已读；外部链接只在详情里由用户点按钮打开。 */
  const openItem = async (item: MessageCenterItem): Promise<void> => {
    setDetail(item)
    if (!item.read) await run(`read:${item.id}`, 'messages/read', { id: item.id })
  }

  /** 快照刷新后详情仍展示最新版本，消息被窗口裁掉时保留点开时的内容。 */
  const current = detail === undefined
    ? undefined
    : snapshot.items.find(candidate => candidate.id === detail.id) ?? detail

  const unread = snapshot.unread
  const sources = snapshot.sources
  const sourceNote = (state: { configured: boolean; available: boolean; error: string }): string => {
    if (!state.configured) return ''
    if (state.available) return ''
    return state.error || ''
  }

  return (
    <div className={css.root} ref={root}>
      <button
        type="button"
        className={css.trigger}
        aria-label={t('bell.open')}
        title={t('bell.open')}
        aria-expanded={open}
        onClick={toggle}
      >
        <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M10 2.5a5 5 0 0 0-5 5v3.2l-1.3 2.6a.7.7 0 0 0 .63 1h11.34a.7.7 0 0 0 .63-1L15 10.7V7.5a5 5 0 0 0-5-5Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
          <path d="M8 16.2a2 2 0 0 0 4 0" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
        {unread > 0 && <span className={css.badge} aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div
          className={css.popover}
          role="dialog"
          aria-label={t('bell.title')}
          style={floating && anchor !== undefined
            ? { position: 'fixed', left: anchor.left, bottom: anchor.bottom, top: 'auto', right: 'auto' }
            : undefined}
        >
          <header className={css.header}>
            {current === undefined ? (
              <strong className={css.title}>{t('bell.title')}</strong>
            ) : (
              <button type="button" className={css.backButton} onClick={() => { setDetail(undefined) }}>
                {t('bell.detail.back')}
              </button>
            )}
            {current === undefined && (
              <button
                type="button"
                className={css.linkButton}
                disabled={busy !== '' || unread === 0}
                onClick={() => void run('all', 'messages/read-all', {})}
              >
                {t('bell.readAll')}
              </button>
            )}
          </header>
          {error && <div className={css.error} role="status">{error}</div>}
          {current !== undefined ? (
            <article className={css.detail} aria-label={t('bell.detail.title')}>
              <div className={css.itemTop}>
                <span className={css.chip}>{sourceLabel(t, current)}</span>
                <span className={css.time}>{timeOf(current.createdAt)}</span>
              </div>
              <h3 className={css.detailTitle}>{current.title}</h3>
              {current.body
                ? <p className={css.detailBody}>{current.body}</p>
                : <p className={css.detailEmpty}>{t('bell.detail.noBody')}</p>}
              {current.link && (
                <button
                  type="button"
                  className={css.detailLink}
                  onClick={() => { window.open(current.link, '_blank', 'noopener,noreferrer') }}
                >
                  {t('bell.detail.open')}
                </button>
              )}
            </article>
          ) : (
            <>
              {!sources.platform.configured && !sources.aipdd.configured && (
                <div className={css.empty}>{t('bell.notBound')}</div>
              )}
              {(sources.platform.configured || sources.aipdd.configured) && snapshot.items.length === 0 && (
                <div className={css.empty}>{t('bell.empty')}</div>
              )}
              <ul className={css.list}>
                {snapshot.items.map(item => (
                  <li key={item.id} className={`${css.item} ${item.read ? css.itemRead : ''}`}>
                    <button type="button" className={css.itemButton} onClick={() => void openItem(item)}>
                      <span className={css.itemTop}>
                        <span className={css.chip}>{sourceLabel(t, item)}</span>
                        <span className={css.itemTitle}>{item.title}</span>
                        <span className={css.time}>{timeOf(item.createdAt)}</span>
                      </span>
                      {item.body && <span className={css.itemBody}>{item.body}</span>}
                    </button>
                  </li>
                ))}
              </ul>
              {(sourceNote(sources.platform) || sourceNote(sources.aipdd)) && (
                <footer className={css.footer}>
                  {sourceNote(sources.platform) && <div>{t('inbox.footer.platform', { reason: sourceNote(sources.platform) })}</div>}
                  {sourceNote(sources.aipdd) && <div>{t('inbox.footer.aipdd', { reason: sourceNote(sources.aipdd) })}</div>}
                </footer>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** Locale keys used by this surface, kept adjacent for the dictionary type. */
export type BellKey = Extract<LinkKey, `bell.${string}`>
