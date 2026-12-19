/**
 * The review tab's view state: which listed file is shown, whether hunks are
 * drawn side by side, and whether long lines wrap. One bucket per tab, so two
 * reviews in one session keep their own choices; the bucket ends with the
 * tab record's signal.
 */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'

/** One inline note on a drawn diff line: which side, which line number, and the comment. */
export interface ReviewAnnotation {
  /** `old` for a deletion/context left side, `new` for an addition/context right side. */
  readonly side: 'old' | 'new'
  /** Line number on that side, as the diff shows it. */
  readonly line: number
  /** The user's comment (Markdown allowed). */
  readonly text: string
}

/** One review tab's choices. */
export interface ReviewTabState {
  /** Original index of the shown file in the summary's files array. */
  index: number
  /** Whether deletions and additions are drawn in two columns; new tabs start enabled. */
  split: boolean
  /** Whether long lines wrap instead of scrolling. */
  wrap: boolean
  /** The navigation revision whose file index was last applied. */
  navigated: number
  /** Inline notes keyed by file index, then by `side:line`. */
  annotations: Record<number, Record<string, ReviewAnnotation>>
  /** Keys of annotations currently collapsed (resolved) in the view. */
  resolved: Record<string, true>
}

/** Every review tab's choices, keyed by tab id. */
export interface ReviewState {
  byTab: Record<TabId, ReviewTabState>
}

function bucket(state: ReviewState, tabId: TabId): ReviewTabState {
  const tab = state.byTab[tabId]
  if (tab === undefined) throw new Error(`ui-deliverables: no review state for tab "${tabId}"`)
  return tab
}

/** The review store's write set; every action names the tab it writes. */
type ReviewActions = {
  navigated: (draft: ReviewState, tabId: TabId, revision: number, index: number) => void
  selected: (draft: ReviewState, tabId: TabId, index: number) => void
  toggledSplit: (draft: ReviewState, tabId: TabId) => void
  toggledWrap: (draft: ReviewState, tabId: TabId) => void
  annotated: (draft: ReviewState, tabId: TabId, fileIndex: number, annotation: ReviewAnnotation) => void
  unannotated: (draft: ReviewState, tabId: TabId, fileIndex: number, side: 'old' | 'new', line: number) => void
  batchSent: (draft: ReviewState, tabId: TabId, fileIndex: number) => void
  forget: (draft: ReviewState, tabId: TabId) => void
}

/** 一个批注在视图里的键：文件以内由 side:line 区分。 */
export function annotationKey(side: 'old' | 'new', line: number): string {
  return `${side}:${String(line)}`
}

/** `resolved` 里的键：文件前缀加上 {@link annotationKey}，读写两处共用。 */
export function resolvedKey(fileIndex: number, side: 'old' | 'new', line: number): string {
  return `${String(fileIndex)}:${annotationKey(side, line)}`
}

/** 某文件的全部批注，先按 side（old 在前），再按行号排序，供批量发送。 */
export function annotationsOf(tab: ReviewTabState, fileIndex: number): ReviewAnnotation[] {
  // fileIndex 已由参数固定，文件维度天然有序；同一文件内 old/new 混排会让清单顺序跳动。
  const rank = (side: 'old' | 'new'): number => side === 'old' ? 0 : 1
  return Object.values(tab.annotations[fileIndex] ?? {}).sort((left, right) =>
    rank(left.side) - rank(right.side) || left.line - right.line)
}

/**
 * Declare the review tab's store; the registration declares it as an
 * exclusive store, so the framework mints one instance per session.
 * @returns the store handle to declare on the registration.
 */
export function createReviewStore(): EngineStoreHandle<ReviewState, ReviewActions> {
  return defineStore({
    init: (): ReviewState => ({ byTab: {} }),
    actions: {
      /**
       * Apply a navigation: seed a side-by-side, unwrapped tab on its first one, then show the navigated file.
       * @param d - draft state.
       * @param tabId - the tab being drawn.
       * @param revision - the navigation revision being applied.
       * @param index - the file index the navigation named, or the current one.
       */
      navigated: (d, tabId: TabId, revision: number, index: number) => {
        const tab = d.byTab[tabId]
        if (tab === undefined) d.byTab[tabId] = { index, split: true, wrap: false, navigated: revision, annotations: {}, resolved: {} }
        else { tab.index = index; tab.navigated = revision }
      },
      /**
       * Show another listed file.
       * @param d - draft state.
       * @param tabId - the tab being drawn.
       * @param index - original index in the summary's files array.
       */
      selected: (d, tabId: TabId, index: number) => { bucket(d, tabId).index = index },
      /**
       * Switch between the unified and the side-by-side view.
       * @param d - draft state.
       * @param tabId - the tab being drawn.
       */
      toggledSplit: (d, tabId: TabId) => { const tab = bucket(d, tabId); tab.split = !tab.split },
      /**
       * Switch line wrapping.
       * @param d - draft state.
       * @param tabId - the tab being drawn.
       */
      toggledWrap: (d, tabId: TabId) => { const tab = bucket(d, tabId); tab.wrap = !tab.wrap },
      /**
       * Add or replace the note pinned to one drawn line.
       * @param d - draft state.
       * @param tabId - the tab being drawn.
       * @param fileIndex - original index in the summary's files array.
       * @param annotation - the note to keep.
       */
      annotated: (d, tabId: TabId, fileIndex: number, annotation: ReviewAnnotation) => {
        const tab = bucket(d, tabId)
        ;(tab.annotations[fileIndex] ??= {})[annotationKey(annotation.side, annotation.line)] = annotation
        delete tab.resolved[resolvedKey(fileIndex, annotation.side, annotation.line)]
      },
      /**
       * Drop one note.
       * @param d - draft state.
       * @param tabId - the tab being drawn.
       * @param fileIndex - original index in the summary's files array.
       * @param side - which side the note pinned.
       * @param line - the line number.
       */
      unannotated: (d, tabId: TabId, fileIndex: number, side: 'old' | 'new', line: number) => {
        delete bucket(d, tabId).annotations[fileIndex]?.[annotationKey(side, line)]
      },
      /**
       * Mark every note of one file as sent (collapsed) after a batch went to the agent.
       * @param d - draft state.
       * @param tabId - the tab being drawn.
       * @param fileIndex - original index in the summary's files array.
       */
      batchSent: (d, tabId: TabId, fileIndex: number) => {
        const tab = bucket(d, tabId)
        for (const annotation of Object.values(tab.annotations[fileIndex] ?? {})) {
          tab.resolved[resolvedKey(fileIndex, annotation.side, annotation.line)] = true
        }
      },
      /**
       * Drop a tab's bucket once its record is gone.
       * @param d - draft state.
       * @param tabId - the tab that ended.
       */
      forget: (d, tabId: TabId) => {
        d.byTab = Object.fromEntries(Object.entries(d.byTab).filter(([id]) => id !== tabId))
      },
    },
  })
}
