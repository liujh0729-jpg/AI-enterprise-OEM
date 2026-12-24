/** Compact failure display: a readable summary with foldable technical details and copy feedback. */
import { useCallback, useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { Button } from './Button.tsx'
import { writeClipboard } from './clipboard.ts'
import css from './ErrorNotice.module.css'

/** Localized label set the caller supplies for the technical details controls. */
export interface ErrorNoticeLabels {
  /** Toggle label while the technical details are folded. */
  readonly showDetails: string
  /** Toggle label while the technical details are unfolded. */
  readonly hideDetails: string
  /** Copy control label at rest. */
  readonly copy: string
  /** Copy control label after the host accepted the clipboard write. */
  readonly copied: string
  /** Copy control label after the clipboard write failed. */
  readonly copyFailed: string
  /** Field label naming the stable failure code. */
  readonly codeLabel: string
  /** Field label naming the diagnostic message. */
  readonly messageLabel: string
}

/** Props of {@link ErrorNotice}. */
export interface ErrorNoticeProps {
  /** Readable one-sentence summary shown as the alert. */
  readonly summary: string
  /** Stable failure code, when the failure carries one. */
  readonly code?: string | undefined
  /** Diagnostic message in the failure's own words. */
  readonly message?: string | undefined
  /** Localized labels for the details and copy controls. */
  readonly labels: ErrorNoticeLabels
  readonly className?: string | undefined
}

/** Extracted technical failure payload. */
export interface ErrorDetails {
  /** Stable failure code, absent when the reason has none. */
  readonly code?: string
  /** Diagnostic message or the reason rendered as text. */
  readonly message: string
}

/**
 * Extract the technical code and message from a rejected value without losing
 * the diagnostic a stable failure code carries.
 * @param reason - Any rejected value: Error, RemoteError, plain object, string, or other.
 * @returns The stable code when present and the diagnostic message as text.
 */
export function errorDetailsOf(reason: unknown): ErrorDetails {
  if (typeof reason === 'object' && reason !== null) {
    const record = reason as { readonly code?: unknown; readonly message?: unknown; readonly name?: unknown }
    const code = typeof record.code === 'string' ? record.code : ''
    const message = reason instanceof Error
      ? reason.message || reason.name
      : typeof record.message === 'string'
        ? record.message
        : typeof record.name === 'string' ? record.name : ''
    if (code !== '' || message !== '') return code === '' ? { message } : { code, message }
  }
  return { message: typeof reason === 'string' ? reason : String(reason) }
}

type CopyState = 'idle' | 'copied' | 'failed'

/**
 * Render a compact failure: its summary sentence, then a foldable region with
 * the code and message plus a copy control that reports success or failure.
 * @param props - summary, technical payload, localized labels, and optional root class.
 * @returns the notice.
 */
export function ErrorNotice({ summary, code, message, labels, className }: ErrorNoticeProps) {
  const codeText = code ?? ''
  const messageText = message ?? ''
  const hasDetails = codeText !== '' || messageText !== ''
  const [open, setOpen] = useState(false)
  const [copyState, setCopyState] = useState<CopyState>('idle')
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const epochRef = useRef(0)
  useEffect(() => () => {
    epochRef.current += 1
    if (timerRef.current !== null) clearTimeout(timerRef.current)
  }, [])
  const copyPayload = [
    codeText === '' ? '' : `code: ${codeText}`,
    messageText === '' ? '' : `message: ${messageText}`,
  ].filter(Boolean).join('\n')
  const copy = useCallback(() => {
    if (copyPayload === '') return
    const epoch = epochRef.current
    void writeClipboard(copyPayload).then((ok) => {
      if (epoch !== epochRef.current) return
      setCopyState(ok ? 'copied' : 'failed')
      if (timerRef.current !== null) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        setCopyState('idle')
      }, 1500)
    })
  }, [copyPayload])
  const copyLabel = copyState === 'copied' ? labels.copied : copyState === 'failed' ? labels.copyFailed : labels.copy
  return (
    <div className={clsx(css.notice, className)} data-error-notice>
      <p className={css.summary} role="alert">{summary}</p>
      {hasDetails && (
        <div className={css.details}>
          <div className={css.controls}>
            <button type="button" className={css.toggle} aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
              {open ? labels.hideDetails : labels.showDetails}
            </button>
            <Button variant="outline" size="sm" className={css.copy} onClick={copy}>{copyLabel}</Button>
          </div>
          {open && (
            <div className={css.detailBody}>
              {codeText !== '' && (
                <div className={css.field}>
                  <span className={css.fieldLabel}>{labels.codeLabel}</span>
                  <code className={css.code}>{codeText}</code>
                </div>
              )}
              {messageText !== '' && (
                <div className={css.field}>
                  <span className={css.fieldLabel}>{labels.messageLabel}</span>
                  <pre className={css.message}>{messageText}</pre>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}