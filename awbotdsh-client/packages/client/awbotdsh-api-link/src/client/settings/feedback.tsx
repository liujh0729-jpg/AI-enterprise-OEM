/**
 * 提建议入口：挂在设置页右上角操作区（打开配置文件按钮右侧），提交后由平台保存并同步到管理员 AI 客服。
 * 只负责表单与本机宿主转发，不直接持有平台地址或会话令牌。
 */
import { useEffect, useRef, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: pulls the settings header action slot declaration.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { LinkKey } from '../locales.ts'
import css from './feedback.module.css'

type FeedbackProps = PropsLocale<'awbotdshApiLink'> & {
  /** Feature area pre-filled from the active page; the user can edit it. */
  initialModule?: string
}

function newRequestId(): string {
  const cryptoApi = globalThis.crypto
  if (typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * @param props - locale seat supplied by the plugin registration.
 * @returns the floating suggestion trigger plus its dialog.
 */
export function FeedbackButton({ t, initialModule }: FeedbackProps) {
  const [open, setOpen] = useState(false)
  const [module, setModule] = useState(initialModule ?? '')
  const [content, setContent] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; good: boolean } | null>(null)
  const requestId = useRef('')

  useEffect(() => {
    if (initialModule !== undefined) setModule(current => current === '' ? initialModule : current)
  }, [initialModule, open])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [open, busy])

  const close = (): void => {
    if (busy) return
    setOpen(false)
    setMessage(null)
  }

  const submit = async (): Promise<void> => {
    const moduleValue = module.trim()
    const contentValue = content.trim()
    if (!moduleValue || !contentValue) {
      setMessage({ text: t('feedback.required'), good: false })
      return
    }
    setBusy(true)
    setMessage(null)
    requestId.current ||= newRequestId()
    try {
      const response = await fetch('/api/platform/link/feedback-send', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          module: moduleValue,
          content: contentValue,
          clientRequestId: requestId.current,
        }),
      })
      const data = await response.json().catch(() => null) as { message?: string; error?: string } | null
      if (!response.ok || !data || data.error) throw new Error(data?.error || t('feedback.failed'))
      requestId.current = ''
      setModule('')
      setContent('')
      setMessage({ text: data.message || t('feedback.success'), good: true })
    } catch (error) {
      setMessage({
        text: error instanceof Error ? error.message : t('feedback.failed'),
        good: false,
      })
    } finally {
      setBusy(false)
    }
  }

  const busyLabel = busy ? t('feedback.submitting') : t('feedback.submit')
  return <>
    <button
      type="button"
      className={css.trigger}
      aria-label={t('feedback.open')}
      title={t('feedback.open')}
      onClick={() => { setOpen(true); setMessage(null) }}
    >
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M10 2.25a5.75 5.75 0 0 0-3.28 10.47c.5.36.78.93.78 1.53v.5h5v-.5c0-.6.28-1.17.78-1.53A5.75 5.75 0 0 0 10 2.25Z" stroke="currentColor" strokeWidth="1.3" />
        <path d="M7.9 16.75h4.2M8.4 18.25h3.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    </button>
    {open && (
      <div className={css.mask} onClick={close}>
        <div
          className={css.dialog}
          role="dialog"
          aria-modal="true"
          aria-label={t('feedback.title')}
          onClick={(event) => { event.stopPropagation() }}
        >
          <header className={css.header}>
            <div>
              <strong className={css.title}>{t('feedback.title')}</strong>
              <p className={css.desc}>{t('feedback.desc')}</p>
            </div>
            <button type="button" className={css.close} aria-label={t('feedback.close')} disabled={busy} onClick={close}>
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path d="m2.5 2.5 7 7m0-7-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            </button>
          </header>
          <label className={css.field}>
            <span className={css.label}>{t('feedback.module')}</span>
            <input
              className={css.input}
              value={module}
              maxLength={80}
              autoFocus
              placeholder={t('feedback.modulePlaceholder')}
              onChange={(event) => { setModule(event.target.value) }}
            />
          </label>
          <label className={css.field}>
            <span className={css.label}>{t('feedback.content')}</span>
            <textarea
              className={css.textarea}
              value={content}
              maxLength={4000}
              rows={6}
              placeholder={t('feedback.contentPlaceholder')}
              onChange={(event) => { setContent(event.target.value) }}
            />
            <span className={css.counter}>{content.length}/4000</span>
          </label>
          {message && (
            <div className={message.good ? css.ok : css.error} role="status">{message.text}</div>
          )}
          <footer className={css.footer}>
            <button type="button" className={css.secondary} disabled={busy} onClick={close}>{t('feedback.close')}</button>
            <button type="button" className={css.primary} disabled={busy} onClick={() => void submit()}>
              {busyLabel}
            </button>
          </footer>
        </div>
      </div>
    )}
  </>
}

/** Locale keys used by this surface, kept adjacent for the dictionary type. */
export type FeedbackKey = Extract<LinkKey, `feedback.${string}`>

/**
 * Settings-header action occupant: the suggestion trigger sits beside the
 * open-configuration action in the settings panel's top-right region.
 * @param props - settings header owner props and the plugin locale seat.
 * @returns the suggestion trigger with its dialog.
 */
export function FeedbackSettingsAction({ t }: PropsRuntime<'settings.action'> & PropsLocale<'awbotdshApiLink'>) {
  return <FeedbackButton t={t} />
}
