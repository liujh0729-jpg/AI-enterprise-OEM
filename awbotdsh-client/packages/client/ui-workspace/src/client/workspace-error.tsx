/** Compact failure display shared by the Workspace and Session action dialogs. */
import { ErrorNotice, errorDetailsOf } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'

/** Translate seat of the workspace dictionaries plus the shared common vocabulary. */
type Translate = PropsLocale<'workspace'>['t']

/**
 * Render one rejected operation as a readable sentence plus foldable, copyable
 * technical details.
 * @param props - localized summary sentence, rejected reason, and the locale seat.
 * @returns the compact failure notice.
 */
export function WorkspaceErrorNotice({ summary, reason, t }: {
  summary: string
  reason: unknown
  t: Translate
}) {
  const details = errorDetailsOf(reason)
  return (
    <ErrorNotice
      summary={summary}
      code={details.code}
      message={details.message}
      labels={{
        showDetails: t('error.details.show'),
        hideDetails: t('error.details.hide'),
        copy: t('copy'),
        copied: t('copied'),
        copyFailed: t('copy.failed'),
        codeLabel: t('error.codeLabel'),
        messageLabel: t('error.messageLabel'),
      }}
    />
  )
}