/**
 * The review tab: one turn's changed files behind a file selector, with the
 * selected file's turn-start and turn-end comparison drawn unified or side by
 * side, wrapped or scrolling, and controls to open the file itself.
 */
import { selectSessionDirectory } from '@deepseek-ai/dsh-api-session-controller/client/directories'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  IconChevronDownOutlineRegular, IconCompareSplitOutlineRegular, IconInspectOutlineRegular,
  IconNowrapFillRegular, IconWrapFillRegular, Menu, PathLabel, Toast, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { fileAddressFor, resolveWorkspacePath } from '@deepseek-ai/dsh-util-workspace-path'
import type { WorkspaceChangedFile } from '@deepseek-ai/dsh-workspace-changes/types'
import { changedFileUrl, changesDiffUrl, changesSummaryUrl, parseChangesReviewAddress } from '../changes.ts'
import type { ChangesDiffStore } from './changes-diff.ts'
import type { ChangesSummaryStore } from './changes-summary.ts'
import type { PresentedOpenController } from './present-open.ts'
import type { ChangesReviewParams } from './review-definition.ts'
import { annotationKey, annotationLabel, annotationsOf, resolvedKey, type ReviewAnnotation, type createReviewStore } from './review-store.ts'
import type { NS } from './locales.ts'
import { FileDiff, type DiffAnnotationFace } from './FileDiff.tsx'
import diffCss from './FileDiff.module.css'
import css from './ReviewTab.module.css'

const GROUPED = new Intl.NumberFormat('en-US')

/** Summary and comparison reads, desktop metadata, and the native open supplied by the plugin. */
export interface ReviewInjected {
  hooks: {
    changesSummary: ObservableSnapshot<ReturnType<ChangesSummaryStore['state']['getSnapshot']>>
    changesDiff: ObservableSnapshot<ReturnType<ChangesDiffStore['state']['getSnapshot']>>
    presentedOpen: ObservableSnapshot<ReturnType<PresentedOpenController['state']['getSnapshot']>>
    presentedHost: ObservableSnapshot<ReturnType<PresentedOpenController['host']['getSnapshot']>>
  }
  loadChangesSummary: ChangesSummaryStore['load']
  loadChangesDiff: ChangesDiffStore['load']
  reloadPresentedHost: PresentedOpenController['loadHost']
  openChanged: PresentedOpenController['openChanged']
}

/** The body's composed props: the tab it draws, its store, its injected face, and its copy. */
export type ReviewTabProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsStore<ReturnType<typeof createReviewStore>>
  & InjectFace<ReviewInjected> & PropsLocale<typeof NS> & PropsRenderSlots<'deliverables.review.file.actions'>

/** The file index a navigation names, when it names one. */
function navigatedIndex(params: unknown): number | undefined {
  const index = (params as ChangesReviewParams | undefined)?.index
  return typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 ? index : undefined
}

/** Added and deleted line counts in the card's colors. */
function Counts({ file, t }: { file: WorkspaceChangedFile } & PropsLocale<typeof NS>): ReactNode {
  if (file.binary === true) return <span className={css.label}>{t('changes.binary')}</span>
  if (file.oversized === true) return <span className={css.label}>{t('changes.oversized')}</span>
  return <>
    <span className={css.added}>{t('changes.added', { count: GROUPED.format(file.added) })}</span>
    <span className={css.deleted}>{t('changes.deleted', { count: GROUPED.format(file.deleted) })}</span>
  </>
}

/**
 * The review type's body, registered under `sidebar.right.pane.tab` as `changes-review`.
 * @param props - composed slot props.
 * @returns the selected file's comparison behind the file selector, or the state that stands in for it.
 */
export function ReviewTab({
  useTabInfo, sessionId, useSessions, useStore, actions, useChangesSummary, useChangesDiff, usePresentedOpen, usePresentedHost,
  loadChangesSummary, loadChangesDiff, reloadPresentedHost, openChanged, inputActions, t, renderSlot,
}: ReviewTabProps): ReactNode {
  const { tab } = useTabInfo()
  const { navigation, signal } = tab
  const reviewKey = tab.contentId
  const coordinates = useMemo(() => parseChangesReviewAddress(reviewKey), [reviewKey])
  if (coordinates === undefined) throw new Error(`ui-deliverables: not a review address "${reviewKey}"`)
  const { seq } = coordinates
  const cwd = useSessions(sessions => selectSessionDirectory(sessions, sessionId))
  const summary = useChangesSummary(value => value[changesSummaryUrl(sessionId, seq)])
  const state = useStore(store => store.byReview[reviewKey])
  const host = usePresentedHost(value => value)
  // Every navigation to this tab applies its file index once; the first one seeds the tab's choices.
  useEffect(() => {
    if (state?.navigated === navigation.revision) return
    actions.navigated(reviewKey, navigation.revision, navigatedIndex(navigation.params) ?? state?.index ?? 0)
  }, [state, navigation.revision, navigation.params, actions, reviewKey])
  // Closing the tab keeps its bucket (and unsent notes) for the Session store; only the next
  // occurrence must apply its own navigation revision again.
  useEffect(() => {
    const detached = (): void => { actions.detached(reviewKey) }
    signal.addEventListener('abort', detached, { once: true })
    return () => { signal.removeEventListener('abort', detached) }
  }, [signal, actions, reviewKey])
  useEffect(() => {
    if (summary === undefined) void loadChangesSummary(sessionId, seq)
  }, [summary, sessionId, seq, loadChangesSummary])
  useEffect(() => {
    if (host === null) void reloadPresentedHost()
  }, [host, reloadPresentedHost])
  const files = typeof summary === 'object' ? summary.files : []
  // Listed paths are relative to the directory the turn started in, which the Session may have left since.
  const turnCwd = typeof summary === 'object' ? summary.cwd : undefined
  // A navigated index the summary does not list falls back to the first file.
  const index = state !== undefined && files[state.index] !== undefined ? state.index : 0
  const file = files[index]
  const diffState = useChangesDiff(value => file === undefined ? undefined : value[changesDiffUrl(sessionId, seq, index)])
  useEffect(() => {
    if (file !== undefined && diffState === undefined) void loadChangesDiff(sessionId, seq, index)
  }, [file, diffState, sessionId, seq, index, loadChangesDiff])
  const phase = usePresentedOpen(value => file === undefined ? undefined : value[changedFileUrl(sessionId, seq, index)])
  const [menuOpen, setMenuOpen] = useState(false)
  const [undo, setUndo] = useState<{ seq: number; fileIndex: number; annotation: ReviewAnnotation } | null>(null)
  const undoSeq = useRef(0)
  const split = state?.split === true
  const wrap = state?.wrap === true
  const native = host !== null && host !== 'error' && host.available && phase !== 'nativeUnavailable'
  const summaryState = summary === undefined || summary === 'loading' ? 'loading' : summary === 'missing' ? 'missing' : 'ready'
  const closeMenu = useCallback((): void => { setMenuOpen(false) }, [])
  const selectFile = useCallback((id: string): void => {
    actions.selected(reviewKey, Number(id))
    setMenuOpen(false)
  }, [actions, reviewKey])
  const retryDiff = useCallback((): void => { void loadChangesDiff(sessionId, seq, index) }, [loadChangesDiff, sessionId, seq, index])
  // 批注面：行级备注按 review 地址存在会话级 store 里；「发送给 Agent」把整批按行锚定组成一条提示词写进对话草稿。
  const notes = state?.annotations[index] ?? {}
  const resolved = state?.resolved ?? {}
  const annotation: DiffAnnotationFace | undefined = state === undefined ? undefined : {
    fileIndex: index,
    notes,
    resolved,
    save: (entry) => { actions.annotated(reviewKey, index, entry) },
    remove: (side, line) => {
      const removed = notes[annotationKey(side, line)]
      actions.unannotated(reviewKey, index, side, line)
      if (removed === undefined) return
      undoSeq.current += 1
      setUndo({ seq: undoSeq.current, fileIndex: index, annotation: removed })
    },
  }
  const unsent = state === undefined ? [] : annotationsOf(state, index).filter(entry => resolved[resolvedKey(index, entry.side, entry.line)] !== true)
  const sendNotes = useCallback((): void => {
    if (unsent.length === 0 || file === undefined) return
    const lines = unsent.map(entry => `- ${file.display}:${annotationLabel(entry)} ${entry.text}`)
    // 在光标处追加而不是整体替换草稿，保留用户已写内容；插入失败（草稿已变或被提交锁住）时不标记已发送。
    const block = [
      t('review.sendPromptHeader', { name: file.display }),
      ...lines,
      '',
      t('review.sendPromptFooter'),
    ].join('\n')
    if (!inputActions.insertText(block, inputActions.captureInsertion())) return
    actions.batchSent(reviewKey, index)
  }, [unsent, file, inputActions, actions, reviewKey, index, t])
  return (
    <div className={`${diffCss.root} ${css.root}`} data-changes-review data-review-state={summaryState}>
      <div className={diffCss.header}>
        {file === undefined
          ? <span className={css.selectorLabel}>{t('review.title', { turn: String(coordinates.turn) })}</span>
          : <Menu className={css.selector} open={menuOpen} autoFocus portal align="start" dense onClose={closeMenu}
            anchor={<button type="button" className={css.selectorButton} aria-haspopup="menu" aria-expanded={menuOpen}
              aria-label={t('review.selectFile')} title={file.display} data-review-file={file.path}
              onClick={() => { setMenuOpen(value => !value) }}>
              <PathLabel path={file.display} />
              <IconChevronDownOutlineRegular size={12} />
            </button>}
            items={files.map((entry, at) => ({ id: String(at), label: <span className={css.item}>
              <span className={css.itemPath}>{entry.display}</span>
              <span className={css.itemCounts}><Counts file={entry} t={t} /></span>
            </span> }))}
            selectedId={String(index)}
            onSelect={selectFile} />}
        {file !== undefined && <span className={css.counts}><Counts file={file} t={t} /></span>}
        <span className={css.tools}>
          <Tooltip label={t(split ? 'review.unified' : 'review.split')} side="bottom" delayMs={500}>
            <button type="button" className={css.tool} aria-pressed={split} aria-label={t('review.splitAria')} data-review-tool="split"
              onClick={() => { actions.toggledSplit(reviewKey) }}>
              <IconCompareSplitOutlineRegular className={css.compareIcon} />
            </button>
          </Tooltip>
          <Tooltip label={t(wrap ? 'review.nowrap' : 'review.wrap')} side="bottom" delayMs={500}>
            <button type="button" className={css.tool} aria-pressed={wrap} aria-label={t('review.wrapAria')} data-review-tool="wrap"
              onClick={() => { actions.toggledWrap(reviewKey) }}>
              {wrap ? <IconNowrapFillRegular /> : <IconWrapFillRegular />}
            </button>
          </Tooltip>
          {file !== undefined && <Tooltip label={t('review.openFile')} side="bottom" delayMs={500}>
            <button type="button" className={css.tool} aria-label={t('review.openFileAria', { name: file.display })} data-review-tool="open-file"
              onClick={() => { tab.actions.openResource(fileAddressFor(sessionId, cwd, resolveWorkspacePath(turnCwd, file.path))) }}>
              <IconInspectOutlineRegular />
            </button>
          </Tooltip>}
          {unsent.length > 0 && <button type="button" className={css.sendNotes} data-review-send-notes
            aria-label={t('review.sendNotesAria', { count: String(unsent.length) })}
            onClick={sendNotes}>{t('review.sendNotes', { count: String(unsent.length) })}</button>}
          {file !== undefined && renderSlot('deliverables.review.file.actions', {
            actionUrl: changedFileUrl(sessionId, seq, index), available: native,
            pending: phase === 'opening' || phase === 'revealing',
            onAction: (action, application) => openChanged(sessionId, seq, index, action, application),
          })}
        </span>
      </div>
      {summaryState === 'loading' && <p className={diffCss.status} role="status">{t('diff.loading')}</p>}
      {summaryState === 'missing' && <p className={diffCss.status}>{t('diff.missing')}</p>}
      {file !== undefined && <FileDiff state={diffState} split={split} wrap={wrap} t={t}
        retry={retryDiff} {...annotation === undefined ? {} : { annotation }} />}
      {undo !== null && <Toast key={undo.seq} text={t('review.noteRemoved')}
        actions={[{ label: t('review.noteUndo'), onClick: () => {
          actions.annotated(reviewKey, undo.fileIndex, undo.annotation)
          setUndo(null)
        } }]} onDone={() => { setUndo(null) }} />}
    </div>
  )
}
