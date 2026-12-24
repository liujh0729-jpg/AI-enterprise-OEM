/**
 * 错误汇报：设置页右上角警告三角按钮打开错误列表，报错由客户端自动上报（不需要用户提交），
 * 这里只展示自动上报状态，并可请求修复；
 * 另有全局「是否要修复？」弹窗，新错误出现时提示用户。
 * 只通过本机宿主路由转发，不直接持有平台地址或会话令牌。
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: pulls the settings header action slot declaration.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  autoReportStatus, autoReportStore, flushAutoReported, issueStore, type AutoReportState, type CapturedIssue,
} from '../error-capture.ts'
import css from './error-report.module.css'

/** 弹层里展示的一条状态提示：good 决定成功/失败配色。 */
interface StatusMessage {
  text: string
  good: boolean
}

/** 修复请求接口的公共响应字段。 */
interface FixResult {
  ok?: boolean
  message?: string
  error?: string
}

/** 状态接口的公共响应字段。 */
interface StatusResult {
  bound?: boolean
  pending?: number
  queued?: unknown
}

/** 订阅错误存储的独立函数：避免直接传方法引用丢失 this。 */
const subscribeIssues = (listener: () => void): (() => void) => issueStore.subscribe(listener)
/** 读取错误存储当前快照的独立函数。 */
const snapshotIssues = (): CapturedIssue[] => issueStore.getSnapshot()
/** 订阅自动上报状态的独立函数。 */
const subscribeAuto = (listener: () => void): (() => void) => autoReportStore.subscribe(listener)
/** 读取自动上报状态快照的独立函数。 */
const snapshotAuto = (): number => autoReportStore.getSnapshot()
/** 当前自动上报状态对应的文案键。 */
const AUTO_STATE_KEY: Record<AutoReportState, 'errorReport.autoReported' | 'errorReport.autoQueued' | 'errorReport.autoFailed'> = {
  reported: 'errorReport.autoReported',
  queued: 'errorReport.autoQueued',
  failed: 'errorReport.autoFailed',
}

/**
 * 请求 Agent 修复一条错误。
 * @param issue - 捕获到的错误条目。
 * @returns 成功/失败标志与返回的说明。
 */
async function requestFix(issue: CapturedIssue): Promise<{ ok: boolean; message: string }> {
  try {
    const response = await fetch('/api/platform/link/error-fix-request', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        module: issue.module,
        content: issue.content,
        detail: issue.detail,
      }),
    })
    const data = await response.json().catch(() => null) as FixResult | null
    if (!response.ok || data?.error) {
      return { ok: false, message: data?.error ?? `HTTP ${response.status}` }
    }
    return { ok: data?.ok === true, message: data?.message ?? '' }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '' }
  }
}

/**
 * 设置页右上角的错误汇报入口：警告三角触发按钮 + 错误列表弹层。
 * 报错捕获后即由客户端自动上报；弹层里只显示每条的上报状态，并允许请求修复。
 * @param props - locale seat supplied by the plugin registration.
 * @returns the trigger button and its dialog.
 */
export function ErrorReportSettingsAction({ t }: PropsRuntime<'settings.action'> & PropsLocale<'awbotdshApiLink'>) {
  const issues = useSyncExternalStore(subscribeIssues, snapshotIssues)
  useSyncExternalStore(subscribeAuto, snapshotAuto)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState<StatusMessage | null>(null)
  const [pending, setPending] = useState<number | null>(null)

  // 打开弹层时读取服务端的待上报数量，并重试之前失败的自动上报。
  useEffect(() => {
    if (!open) return
    void flushAutoReported()
    let cancelled = false
    const load = async (): Promise<void> => {
      try {
        const response = await fetch('/api/platform/link/error-report-status')
        const data = await response.json().catch(() => null) as StatusResult | null
        if (cancelled || !response.ok) return
        if (typeof data?.pending === 'number') setPending(data.pending)
      } catch {
        // 状态读取失败不阻断错误列表展示。
      }
    }
    void load()
    return () => { cancelled = true }
  }, [open])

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
    setPending(null)
  }

  const fixOne = async (issue: CapturedIssue): Promise<void> => {
    if (busy) return
    setBusy(`fix:${issue.id}`)
    setMessage(null)
    try {
      const result = await requestFix(issue)
      setMessage({ text: result.message || t('errorReport.reportFailed'), good: result.ok })
    } finally {
      setBusy('')
    }
  }

  const triangle = (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M10 2.75 18 16.5H2L10 2.75Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M10 8.25v4M10 14.1v.15" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  )

  return <>
    <button
      type="button"
      className={css.trigger}
      aria-label={t('errorReport.open')}
      title={t('errorReport.open')}
      onClick={() => { setOpen(true); setMessage(null); setPending(null) }}
    >
      {triangle}
    </button>
    {open && (
      <div className={css.mask} onClick={close}>
        <div
          className={css.dialog}
          role="dialog"
          aria-modal="true"
          aria-label={t('errorReport.title')}
          onClick={(event) => { event.stopPropagation() }}
        >
          <header className={css.header}>
            <div>
              <strong className={css.title}>{t('errorReport.title')}</strong>
              <p className={css.desc}>{t('errorReport.desc')}</p>
            </div>
            <button type="button" className={css.close} aria-label={t('errorReport.close')} disabled={busy !== ''} onClick={close}>
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path d="m2.5 2.5 7 7m0-7-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            </button>
          </header>
          {pending !== null && (
            <div className={css.pending} role="status">{t('errorReport.pending', { count: pending })}</div>
          )}
          {message && <div className={message.good ? css.ok : css.error} role="status">{message.text}</div>}
          {issues.length === 0
            ? <div className={css.empty}>{t('errorReport.empty')}</div>
            : (
              <ul className={css.list}>
                {issues.map((issue) => {
                  const auto = autoReportStatus(issue.id)
                  return (
                    <li key={issue.id} className={css.item}>
                      <div className={css.itemHead}>
                        <span className={css.module}>{issue.module}</span>
                        <span className={css.time}>{new Date(issue.at).toLocaleString()}</span>
                      </div>
                      <div className={css.content}>{issue.content}</div>
                      <div className={css.itemActions}>
                        {auto !== undefined && (
                          <span className={auto === 'failed' ? css.autoFailed : css.autoState} role="status">
                            {t(AUTO_STATE_KEY[auto])}
                          </span>
                        )}
                        <button
                          type="button"
                          className={css.primary}
                          disabled={busy !== ''}
                          onClick={() => { void fixOne(issue) }}
                        >
                          {t('errorReport.fix')}
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          <footer className={css.footer}>
            <button type="button" className={css.secondary} disabled={busy !== ''} onClick={close}>
              {t('errorReport.close')}
            </button>
          </footer>
        </div>
      </div>
    )}
  </>
}

/**
 * 全局修复提示：挂载后出现新错误时弹窗询问「是否要修复？」。
 * 挂载前已存在的错误不提示；没有待处理提示时不渲染任何内容。
 * @param props - locale seat supplied by the plugin registration.
 * @returns the centered popup, or null.
 */
export function ErrorFixPrompt({ t }: PropsRuntime<'shell.overlay'> & PropsLocale<'awbotdshApiLink'>) {
  const issues = useSyncExternalStore(subscribeIssues, snapshotIssues)
  /** 挂载时已有的错误 id：这些错误不触发提示。 */
  const known = useRef<Set<string> | null>(null)
  if (known.current === null) known.current = new Set(issues.map(issue => issue.id))
  const [prompt, setPrompt] = useState<CapturedIssue | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<StatusMessage | null>(null)

  useEffect(() => {
    const seen = known.current
    if (seen === null || prompt !== null || busy) return
    const next = issues.find(issue => !seen.has(issue.id))
    if (next === undefined) return
    seen.add(next.id)
    setPrompt(next)
    setMessage(null)
  }, [issues, prompt, busy])

  if (prompt === null) return null

  const close = (): void => {
    if (busy) return
    setPrompt(null)
    setMessage(null)
  }

  const confirmFix = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setMessage(null)
    try {
      const result = await requestFix(prompt)
      setMessage({ text: result.message || (result.ok ? t('errorReport.reported') : t('errorReport.reportFailed')), good: result.ok })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={css.mask} onClick={close}>
      <div
        className={`${css.dialog} ${css.promptDialog}`}
        role="dialog"
        aria-modal="true"
        aria-label={t('errorReport.fixTitle')}
        onClick={(event) => { event.stopPropagation() }}
      >
        <header className={css.header}>
          <strong className={css.title}>{t('errorReport.fixTitle')}</strong>
          <button type="button" className={css.close} aria-label={t('errorReport.close')} disabled={busy} onClick={close}>
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="m2.5 2.5 7 7m0-7-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        <div className={css.itemHead}>
          <span className={css.module}>{prompt.module}</span>
          <span className={css.time}>{new Date(prompt.at).toLocaleString()}</span>
        </div>
        <div className={css.content}>{prompt.content}</div>
        <p className={css.desc}>{t('errorReport.fixQuestion')}</p>
        {message && <div className={message.good ? css.ok : css.error} role="status">{message.text}</div>}
        <footer className={css.footer}>
          <button type="button" className={css.secondary} disabled={busy} onClick={close}>
            {t('errorReport.no')}
          </button>
          <button type="button" className={css.primary} disabled={busy || message !== null} onClick={() => { void confirmFix() }}>
            {busy ? t('errorReport.fixing') : t('errorReport.yes')}
          </button>
        </footer>
      </div>
    </div>
  )
}
