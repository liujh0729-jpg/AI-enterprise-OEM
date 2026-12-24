/**
 * In-app confirmation dialog for the platform link cards: replaces native
 * `window.confirm` so destructive actions share the app's modal surface and
 * keep their existing asynchronous error reporting.
 */
import type { ReactNode } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './confirm-dialog.module.css'

/** Props of the shared in-app confirmation. */
export interface ConfirmDialogProps {
  readonly open: boolean
  readonly title: string
  readonly description: string
  readonly confirmLabel: string
  readonly cancelLabel: string
  readonly closeLabel: string
  readonly onConfirm: () => void
  readonly onCancel: () => void
}

/**
 * Render one confirmation over the shared Modal surface; confirming runs the
 * caller's existing action after the dialog closes, while the caller's own
 * panel state reports asynchronous success or failure.
 * @param props - open state, localized copy, and confirm/cancel callbacks.
 * @returns the dialog (nothing while closed).
 */
export function ConfirmDialog({
  open, title, description, confirmLabel, cancelLabel, closeLabel, onConfirm, onCancel,
}: ConfirmDialogProps): ReactNode {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      description={description}
      closeLabel={closeLabel}
      className={css.dialog as string}
      footer={(
        <>
          <Button variant="outline" onClick={onCancel}>{cancelLabel}</Button>
          <Button
            variant="outline"
            className={css.danger as string}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      )}
    />
  )
}