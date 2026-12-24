/** Workspace rename and removal dialogs, keyed by their captured request. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { WorkspaceActionRequest, WorkspaceBrowserProps } from '../contract/slots.ts'
import { WorkspaceErrorNotice } from '../workspace-error.tsx'
import css from './WorkspaceBrowser.module.css'

/** How long a pending action may wait before the dialog offers to stop waiting. */
const WAIT_TIMEOUT_MS = 30_000

/**
 * Track one pending request's wait time; the browser timeout offers the user a
 * way out without claiming the server operation was cancelled.
 * @returns Whether the wait exceeded the limit, and start/stop controls.
 */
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

type Props = Pick<WorkspaceBrowserProps, 'renameWorkspace' | 'deleteWorkspace' | 'settleWorkspaceAction' | 't'> & {
  request: WorkspaceActionRequest
  workspaces: readonly WorkspaceView[]
}

/** @param props - captured request, current Workspace list, and existing mutations. @returns the active dialog. */
export function WorkspaceDialogs({ request, workspaces, renameWorkspace, deleteWorkspace, settleWorkspaceAction, t }: Props) {
  const composingRef = useRef(false)
  const renameTarget = request.action === 'rename' ? request : null
  const [renameDraft, setRenameDraft] = useState(request.displayTitle)
  const [renaming, setRenaming] = useState(false)
  const [renameFailure, setRenameFailure] = useState<{ reason: unknown } | null>(null)
  const renameAbandoned = useRef(false)
  const { timedOut: renameTimedOut, start: startRenameWait, stop: stopRenameWait } = usePendingTimeout()
  const renameTrimmed = renameDraft.trim()
  // Self is excluded by identity, not by title: the draft is seeded with the
  // localized label, which for an automatically titled Workspace equals its
  // own displayed title without being a conflict with itself.
  const renameDuplicate = renameTarget !== null && renameTrimmed !== ''
    && workspaces.some(w => w.workspaceId !== renameTarget.workspaceId && w.title === renameTrimmed)
  const renameBlocked = renaming || renameTrimmed === ''
    || renameTarget === null || renameTrimmed === renameTarget.storedTitle || renameDuplicate
  const closeRename = useCallback((): void => {
    if (renaming && !renameTimedOut) return
    if (renaming) renameAbandoned.current = true
    stopRenameWait()
    settleWorkspaceAction()
    setRenameFailure(null)
  }, [renaming, renameTimedOut, settleWorkspaceAction, stopRenameWait])
  const confirmRename = useCallback((): void => {
    if (renameBlocked) return
    renameAbandoned.current = false
    setRenaming(true)
    setRenameFailure(null)
    startRenameWait()
    renameWorkspace(renameTarget.workspaceId, renameTrimmed).then(() => {
      stopRenameWait()
      if (renameAbandoned.current) return
      setRenaming(false)
      settleWorkspaceAction()
    }).catch((reason: unknown) => {
      stopRenameWait()
      if (renameAbandoned.current) return
      setRenaming(false)
      setRenameFailure({ reason })
    })
  }, [renameBlocked, renameTarget, renameTrimmed, renameWorkspace, settleWorkspaceAction, startRenameWait, stopRenameWait])

  const deleteTarget = request.action === 'delete' ? request : null
  const [deleting, setDeleting] = useState(false)
  const [deleteCommittedId, setDeleteCommittedId] = useState<WorkspaceId | null>(null)
  const [deleteFailure, setDeleteFailure] = useState<{ reason: unknown } | null>(null)
  const deleteAbandoned = useRef(false)
  const { timedOut: deleteTimedOut, start: startDeleteWait, stop: stopDeleteWait } = usePendingTimeout()
  useEffect(() => {
    if (deleteCommittedId === null
      || workspaces.some(workspace => workspace.workspaceId === deleteCommittedId)) return
    stopDeleteWait()
    setDeleting(false)
    setDeleteCommittedId(null)
    settleWorkspaceAction()
  }, [deleteCommittedId, workspaces, settleWorkspaceAction, stopDeleteWait])
  const closeDelete = useCallback((): void => {
    if (deleting && !deleteTimedOut) return
    if (deleting) deleteAbandoned.current = true
    stopDeleteWait()
    settleWorkspaceAction()
    setDeleteFailure(null)
  }, [deleting, deleteTimedOut, settleWorkspaceAction, stopDeleteWait])
  const confirmDelete = useCallback((): void => {
    /* v8 ignore next -- the Modal is absent without a target and its button is disabled while deleting. */
    if (deleting || deleteTarget === null) return
    deleteAbandoned.current = false
    setDeleting(true)
    setDeleteCommittedId(null)
    setDeleteFailure(null)
    startDeleteWait()
    deleteWorkspace(deleteTarget.workspaceId).then(() => {
      // Keep the confirmation pending until this component has rendered the
      // committed list projection without the deleted id. Closing earlier
      // exposes one stale React frame to the next Create Workspace gesture.
      if (deleteAbandoned.current) return
      setDeleteCommittedId(deleteTarget.workspaceId)
    }).catch((reason: unknown) => {
      stopDeleteWait()
      if (deleteAbandoned.current) return
      setDeleting(false)
      setDeleteFailure({ reason })
    })
  }, [deleteTarget, deleteWorkspace, deleting, startDeleteWait, stopDeleteWait])

  return <>
    <Modal
      open={renameTarget !== null}
      onClose={closeRename}
      closeLabel={t('close')}
      title={t('rename.workspace.title')}
      footer={(
        <>
          <Button variant="outline" disabled={renaming && !renameTimedOut} onClick={closeRename}>
            {t(renaming && renameTimedOut ? 'wait.stopAndClose' : 'cancel')}
          </Button>
          <Button variant="primary" disabled={renameBlocked} onClick={confirmRename}>{t('rename')}</Button>
        </>
      )}
    >
      <input
        className={css.renameInput}
        value={renameDraft}
        aria-label={t('field.workspaceName')}
        data-modal-autofocus
        disabled={renaming}
        onFocus={(e) => { e.target.select() }}
        onChange={(e) => { setRenameDraft(e.target.value); setRenameFailure(null) }}
        onCompositionStart={() => { composingRef.current = true }}
        onCompositionEnd={() => { composingRef.current = false }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !composingRef.current) {
            e.preventDefault()
            confirmRename()
          }
        }}
      />
      {renaming && renameTimedOut && <div className={css.deleteStatus} role="status">{t('wait.timeoutNotice')}</div>}
      {renameDuplicate && (
        <div className={css.renameError} role="alert">{t('conflict.named', { name: renameTrimmed })}</div>
      )}
      {renameFailure !== null && (
        <WorkspaceErrorNotice summary={t('rename.workspace.failed')} reason={renameFailure.reason} t={t} />
      )}
    </Modal>

    <Modal
      open={deleteTarget !== null}
      onClose={closeDelete}
      closeLabel={t('close')}
      title={t('delete.workspace')}
      {...deleteTarget === null
        ? {}
        : { description: t('delete.desc', { name: deleteTarget.displayTitle }) }}
      footer={(
        <>
          <Button variant="outline" disabled={deleting && !deleteTimedOut} onClick={closeDelete}>
            {t(deleting && deleteTimedOut ? 'wait.stopAndClose' : 'cancel')}
          </Button>
          <Button
            variant="outline"
            className={css.deleteAction}
            disabled={deleting}
            onClick={confirmDelete}
          >
            {t('delete.workspace')}
          </Button>
        </>
      )}
    >
      {deleting && <div className={css.deleteStatus} role="status">{t('delete.pending')}</div>}
      {deleting && deleteTimedOut && <div className={css.deleteStatus} role="status">{t('wait.timeoutNotice')}</div>}
      {deleteFailure !== null && (
        <WorkspaceErrorNotice summary={t('delete.workspace.failed')} reason={deleteFailure.reason} t={t} />
      )}
    </Modal>
  </>
}