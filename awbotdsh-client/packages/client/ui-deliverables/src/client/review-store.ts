/**
 * The review tab's view state: which listed file is shown, whether hunks are
 * drawn side by side, and whether long lines wrap, plus the inline notes left
 * on drawn lines. One bucket per review address (`tab.contentId`), so closing
 * and reopening one review keeps its unsent notes for the Session store's
 * lifetime, while two different turn reviews keep their own choices.
 */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'

/** One inline note on a drawn diff line or line range: which side, which line numbers, and the comment. */
export interface ReviewAnnotation {
  /** `old` for a deletion/context left side, `new` for an addition/context right side. */
  readonly side: 'old' | 'new'
  /** First line number on that side, as the diff shows it; also the note's key. */
  readonly line: number
  /** Inclusive last line number when the note covers a multi-line range; absent for a single-line note. */
  readonly endLine?: number
  /** The user's comment (Markdown allowed). */
  readonly text: string
}

/** One review's choices. */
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

/** Every review's choices, keyed by the review address (`tab.contentId`). */
export interface ReviewState {
  byReview: Record<string, ReviewTabState>
}

function bucket(state: ReviewState, reviewKey: string): ReviewTabState {
  const review = state.byReview[reviewKey]
  if (review === undefined) throw new Error(`ui-deliverables: no review state for tab "${reviewKey}"`)
  return review
}

/** The review store's write set; every action names the review address it writes. */
type ReviewActions = {
  navigated: (draft: ReviewState, reviewKey: string, revision: number, index: number) => void
  selected: (draft: ReviewState, reviewKey: string, index: number) => void
  toggledSplit: (draft: ReviewState, reviewKey: string) => void
  toggledWrap: (draft: ReviewState, reviewKey: string) => void
  annotated: (draft: ReviewState, reviewKey: string, fileIndex: number, annotation: ReviewAnnotation) => void
  unannotated: (draft: ReviewState, reviewKey: string, fileIndex: number, side: 'old' | 'new', line: number) => void
  batchSent: (draft: ReviewState, reviewKey: string, fileIndex: number) => void
  detached: (draft: ReviewState, reviewKey: string) => void
}

/** 一个批注在视图里的键：文件以内由 side:line 区分。 */
export function annotationKey(side: 'old' | 'new', line: number): string {
  return `${side}:${String(line)}`
}

/** `resolved` 里的键：文件前缀加上 {@link annotationKey}，读写两处共用。 */
export function resolvedKey(fileIndex: number, side: 'old' | 'new', line: number): string {
  return `${String(fileIndex)}:${annotationKey(side, line)}`
}

/** 一条批注覆盖的闭区间行范围；单行批注的起止相同。 */
export function annotationRange(annotation: ReviewAnnotation): { start: number; end: number } {
  const end = annotation.endLine
  return { start: annotation.line, end: end !== undefined && end > annotation.line ? end : annotation.line }
}

/** 批注在界面和发送提示词里的位置标签：单行 `+12`，行区间 `+2..4`，旧侧用 `-`。 */
export function annotationLabel(annotation: ReviewAnnotation): string {
  const { start, end } = annotationRange(annotation)
  const prefix = annotation.side === 'new' ? '+' : '-'
  return end === start ? `${prefix}${String(start)}` : `${prefix}${String(start)}..${String(end)}`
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
    init: (): ReviewState => ({ byReview: {} }),
    actions: {
      /**
       * Apply a navigation: seed a side-by-side, unwrapped tab on its first one, then show the navigated file.
       * @param d - draft state.
       * @param reviewKey - the review address being drawn.
       * @param revision - the navigation revision being applied.
       * @param index - the file index the navigation named, or the current one.
       */
      navigated: (d, reviewKey: string, revision: number, index: number) => {
        const review = d.byReview[reviewKey]
        if (review === undefined) d.byReview[reviewKey] = { index, split: true, wrap: false, navigated: revision, annotations: {}, resolved: {} }
        else { review.index = index; review.navigated = revision }
      },
      /**
       * Show another listed file.
       * @param d - draft state.
       * @param reviewKey - the review address being drawn.
       * @param index - original index in the summary's files array.
       */
      selected: (d, reviewKey: string, index: number) => { bucket(d, reviewKey).index = index },
      /**
       * Switch between the unified and the side-by-side view.
       * @param d - draft state.
       * @param reviewKey - the review address being drawn.
       */
      toggledSplit: (d, reviewKey: string) => { const review = bucket(d, reviewKey); review.split = !review.split },
      /**
       * Switch line wrapping.
       * @param d - draft state.
       * @param reviewKey - the review address being drawn.
       */
      toggledWrap: (d, reviewKey: string) => { const review = bucket(d, reviewKey); review.wrap = !review.wrap },
      /**
       * Add or replace the note pinned to one drawn line.
       * @param d - draft state.
       * @param reviewKey - the review address being drawn.
       * @param fileIndex - original index in the summary's files array.
       * @param annotation - the note to keep.
       */
      annotated: (d, reviewKey: string, fileIndex: number, annotation: ReviewAnnotation) => {
        const review = bucket(d, reviewKey)
        const { start, end } = annotationRange(annotation)
        // 单行批注不写 endLine，保持旧快照形状与按 side:line 的键完全兼容。
        const stored: ReviewAnnotation = end === start
          ? { side: annotation.side, line: start, text: annotation.text }
          : { side: annotation.side, line: start, endLine: end, text: annotation.text }
        ;(review.annotations[fileIndex] ??= {})[annotationKey(stored.side, stored.line)] = stored
        delete review.resolved[resolvedKey(fileIndex, stored.side, stored.line)]
      },
      /**
       * Drop one note.
       * @param d - draft state.
       * @param reviewKey - the review address being drawn.
       * @param fileIndex - original index in the summary's files array.
       * @param side - which side the note pinned.
       * @param line - the line number.
       */
      unannotated: (d, reviewKey: string, fileIndex: number, side: 'old' | 'new', line: number) => {
        delete bucket(d, reviewKey).annotations[fileIndex]?.[annotationKey(side, line)]
      },
      /**
       * Mark every note of one file as sent (collapsed) after a batch went to the agent.
       * @param d - draft state.
       * @param reviewKey - the review address being drawn.
       * @param fileIndex - original index in the summary's files array.
       */
      batchSent: (d, reviewKey: string, fileIndex: number) => {
        const review = bucket(d, reviewKey)
        for (const annotation of Object.values(review.annotations[fileIndex] ?? {})) {
          review.resolved[resolvedKey(fileIndex, annotation.side, annotation.line)] = true
        }
      },
      /**
       * Keep the notes after the tab record closes; only the next occurrence
       * must apply its navigation again, and every occurrence restarts at a
       * low revision.
       * @param d - draft state.
       * @param reviewKey - the review address whose tab closed.
       */
      detached: (d, reviewKey: string) => {
        const review = d.byReview[reviewKey]
        if (review !== undefined) review.navigated = -1
      },
    },
  })
}
