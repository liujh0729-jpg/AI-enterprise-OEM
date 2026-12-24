/** Account sign-out confirmation with the current task impact. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, ErrorNotice, errorDetailsOf, IconCloseOutlineRegular, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AccountKey } from './locales.ts'
import css from './SignInDialog.module.css'

/** How long a pending sign-out may wait before the dialog offers to stop waiting. */
const WAIT_TIMEOUT_MS = 30_000

/** Track one pending request's wait time without claiming the server operation was cancelled. */
function usePendingTimeout(): { timedOut: boolean; start: () => void; stop: () => void } {
  const [timedOut, setTimedOut] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clear = useCallback((): void => {
    if (timer.current !== null) {
      clearTimeout(timer.current)
      timer.current = null
    }
  }, [])
  const stop = useCallback((): void => {
    clear()
    setTimedOut(false)
  }, [clear])
  const start = useCallback((): void => {
    clear()
    setTimedOut(false)
    timer.current = setTimeout(() => {
      timer.current = null
      setTimedOut(true)
    }, WAIT_TIMEOUT_MS)
  }, [clear])
  useEffect(() => clear, [clear])
  return { timedOut, start, stop }
}

/** @param props - task impact at opening, localized copy, and account actions. @returns sign-out confirmation. */
export function SignOutDialog({ running, signOut, close, t }: {
  running: boolean | 'unknown'
  signOut: () => Promise<void>
  close: () => void
  t: (key: AccountKey) => string
}) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ reason: unknown } | null>(null)
  const abandoned = useRef(false)
  const { timedOut, start, stop } = usePendingTimeout()
  const dismiss = useCallback((): void => {
    if (busy && !timedOut) return
    if (busy) abandoned.current = true
    stop()
    close()
  }, [busy, timedOut, stop, close])
  const confirm = useCallback(async (): Promise<void> => {
    abandoned.current = false
    setBusy(true)
    setFailure(null)
    start()
    try {
      await signOut()
      stop()
      if (abandoned.current) return
      setBusy(false)
      close()
    } catch (reason: unknown) {
      stop()
      if (abandoned.current) return
      setBusy(false)
      setFailure({ reason })
    }
  }, [close, signOut, start, stop])
  const startSignOut = useCallback((): void => { void confirm() }, [confirm])
  const failureDetails = failure === null ? null : errorDetailsOf(failure.reason)
  return <Modal open headless title={t('signOut')} onClose={dismiss} className={css.dialog as string}>
    <div className={css.content}>
      <div className={css.header}>
        <h2 className={css.title}>{t('signOut')}</h2>
        <button type="button" className={css.close} aria-label={t('close')} disabled={busy && !timedOut} onClick={dismiss}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </div>
      <p className={css.description}>{t(running === 'unknown' ? 'signOutUnknownDescription' : running ? 'signOutRunningDescription' : 'signOutDescription')}</p>
      {busy && timedOut && <p className={css.waitNotice} role="status">{t('waitTimeoutNotice')}</p>}
      {failureDetails !== null && (
        <div className={css.failure}>
          <ErrorNotice
            summary={t('failed')}
            code={failureDetails.code}
            message={failureDetails.message}
            labels={{
              showDetails: t('detailsShow'),
              hideDetails: t('detailsHide'),
              copy: t('copy'),
              copied: t('copied'),
              copyFailed: t('copyFailed'),
              codeLabel: t('codeLabel'),
              messageLabel: t('messageLabel'),
            }}
          />
        </div>
      )}
    </div>
    <div className={css.actions}>
      <Button variant="outline" className={css.secondaryButton} disabled={busy && !timedOut} onClick={dismiss}>
        {t(busy && timedOut ? 'stopWaitingAndClose' : 'cancel')}
      </Button>
      <Button variant="outline" className={css.dangerButton} disabled={busy}
        onClick={startSignOut}>{t('signOut')}</Button>
    </div>
  </Modal>
}