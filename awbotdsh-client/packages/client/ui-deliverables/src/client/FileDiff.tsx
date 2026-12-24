/** Shared file comparison for the turn-tail hover preview and Sidebar review. */
import { useMemo, useRef, useState } from 'react'
import type { ReactNode, UIEvent } from 'react'
import { annotationKey, annotationLabel, annotationRange, resolvedKey, type ReviewAnnotation } from './review-store.ts'
import { Button, languageForPath, useCodeHighlighter } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CodeHighlighter, HighlightSpan } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkspaceDiffHunk } from '@deepseek-ai/dsh-workspace-changes/types'
import type { ChangesDiff } from '../changes.ts'
import type { ChangesDiffState } from './changes-diff.ts'
import type { NS } from './locales.ts'
import css from './FileDiff.module.css'

/** Maximum rendered lines per comparison. */
export const MAX_RENDERED_LINES = 5000

/** One drawn line of a hunk with its line numbers on each side. */
export interface DiffRow {
  kind: 'add' | 'del' | 'context'
  old: number | undefined
  new: number | undefined
  text: string
}

/** One side-by-side row: the old side, the new side, or both. */
export interface SplitRow {
  left?: { no: number; text: string; kind: 'del' | 'context' }
  right?: { no: number; text: string; kind: 'add' | 'context' }
}

interface HunkHighlights {
  old: ReadonlyMap<number, readonly HighlightSpan[]> | undefined
  new: ReadonlyMap<number, readonly HighlightSpan[]> | undefined
}

function highlightedSide(rows: readonly DiffRow[], side: 'old' | 'new', highlighter: CodeHighlighter): HunkHighlights['old'] {
  const source = rows.flatMap((row) => {
    const no = row[side]
    return no === undefined ? [] : [{ no, text: row.text }]
  })
  if (source.length === 0) return new Map()
  const highlighted = highlighter(source.map(line => line.text).join('\n'))
  if (highlighted === undefined) return undefined
  return new Map(source.map((line, index) => {
    // Shiki omits one terminal empty token row; retain an aligned empty run for that source line.
    return [line.no, highlighted[index] ?? []]
  }))
}

function hunkHighlights(hunk: WorkspaceDiffHunk, highlighter: CodeHighlighter): HunkHighlights {
  const rows = hunkRows(hunk)
  return { old: highlightedSide(rows, 'old', highlighter), new: highlightedSide(rows, 'new', highlighter) }
}

function DiffText({ text, spans }: { text: string; spans: readonly HighlightSpan[] | undefined }): ReactNode {
  return <span className={css.text} data-diff-code={spans === undefined ? undefined : ''}>
    {spans === undefined ? text : spans.map((span, index) => <span key={index} style={span.style}>{span.text}</span>)}
  </span>
}

/**
 * Number a hunk's lines: context lines count on both sides, deletions on the
 * old side, additions on the new side.
 * @param hunk - a served hunk.
 * @returns the rows in order.
 */
export function hunkRows(hunk: WorkspaceDiffHunk): DiffRow[] {
  let oldNo = hunk.oldStart
  let newNo = hunk.newStart
  return hunk.lines.map((line) => {
    const text = line.slice(1)
    switch (line[0]) {
      case '+': return { kind: 'add', old: undefined, new: newNo++, text }
      case '-': return { kind: 'del', old: oldNo++, new: undefined, text }
      default: return { kind: 'context', old: oldNo++, new: newNo++, text }
    }
  })
}

/**
 * Pair a hunk's lines for the side-by-side view: each run of deletions is
 * aligned with the run of additions that follows it, row by row, and context
 * lines sit on both sides.
 * @param hunk - a served hunk.
 * @returns the rows in order.
 */
export function splitRows(hunk: WorkspaceDiffHunk): SplitRow[] {
  const rows: SplitRow[] = []
  let dels: NonNullable<SplitRow['left']>[] = []
  let adds: NonNullable<SplitRow['right']>[] = []
  const flush = (): void => {
    for (let at = 0; at < Math.max(dels.length, adds.length); at += 1) {
      const left = dels[at]
      const right = adds[at]
      rows.push({ ...left === undefined ? {} : { left }, ...right === undefined ? {} : { right } })
    }
    dels = []
    adds = []
  }
  for (const row of hunkRows(hunk)) {
    if (row.kind === 'del') dels.push({ no: row.old as number, text: row.text, kind: 'del' })
    else if (row.kind === 'add') adds.push({ no: row.new as number, text: row.text, kind: 'add' })
    else {
      flush()
      rows.push({ left: { no: row.old as number, text: row.text, kind: 'context' }, right: { no: row.new as number, text: row.text, kind: 'context' } })
    }
  }
  flush()
  return rows
}

/**
 * The hunks to draw, cut at {@link MAX_RENDERED_LINES} lines in total.
 * @param hunks - served hunks.
 * @returns the hunks with the last one shortened as needed, and whether anything was cut.
 */
export function renderedHunks(hunks: readonly WorkspaceDiffHunk[]): { hunks: WorkspaceDiffHunk[]; truncated: boolean } {
  let budget = MAX_RENDERED_LINES
  const kept: WorkspaceDiffHunk[] = []
  for (const hunk of hunks) {
    if (budget === 0) return { hunks: kept, truncated: true }
    kept.push(hunk.lines.length <= budget ? hunk : { ...hunk, lines: hunk.lines.slice(0, budget) })
    budget -= Math.min(budget, hunk.lines.length)
  }
  return { hunks: kept, truncated: hunks.some((hunk, at) => kept[at] !== hunk) }
}

/** The one-line fact about a text comparison worth stating above its hunks, if any. */
function noteOf(diff: Extract<ChangesDiff, { kind: 'text' }>): 'diff.created' | 'diff.deleted' | 'diff.unchanged' | undefined {
  if (!diff.before) return 'diff.created'
  if (!diff.after) return 'diff.deleted'
  if (diff.hunks.length === 0) return 'diff.unchanged'
  return undefined
}

/**
 * Render a file comparison with the same states and highlighting in previews and review tabs.
 * Addition-only and deletion-only comparisons use one column without changing the requested layout.
 * @param props - comparison state, layout choices, retry action, and localized copy.
 * @returns the comparison or its loading, unavailable, or error state.
 */
/** 行级批注面：只在 review 标签里提供，预览不传。 */
export interface DiffAnnotationFace {
  /** 当前文件在 summary 的 files 数组里的原始下标；`resolved` 的键带它作前缀。 */
  readonly fileIndex: number
  /** 当前文件的批注，键为 `side:line`。 */
  readonly notes: Readonly<Record<string, ReviewAnnotation>>
  /** 已发送（折叠）的键，由 {@link resolvedKey} 构造。 */
  readonly resolved: Readonly<Record<string, true>>
  /** 保存或更新一条批注。 */
  readonly save: (annotation: ReviewAnnotation) => void
  /** 删除一条批注。 */
  readonly remove: (side: 'old' | 'new', line: number) => void
}

export function FileDiff({ state, split, wrap, retry, t, annotation }: {
  state: ChangesDiffState | undefined
  split: boolean
  wrap: boolean
  retry: () => void
  annotation?: DiffAnnotationFace
} & PropsLocale<typeof NS>): ReactNode {
  if (state === undefined || state === 'loading') return <p className={css.status} role="status">{t('diff.loading')}</p>
  if (state === 'missing') return <p className={css.status}>{t('diff.missing')}</p>
  if (state === 'error') {
    return <div className={css.status}><span>{t('diff.error')}</span><Button size="sm" onClick={retry}>{t('presented.retry')}</Button></div>
  }
  if (state.kind === 'binary') return <p className={css.status}>{t('diff.binary')}</p>
  if (state.kind === 'oversized') return <p className={css.status}>{t('diff.oversized')}</p>
  const hasAdditions = state.hunks.some(hunk => hunk.lines.some(line => line.startsWith('+')))
  const hasDeletions = state.hunks.some(hunk => hunk.lines.some(line => line.startsWith('-')))
  const oneSided = hasAdditions !== hasDeletions
  // 有批注面时才开行级交互：预览（无批注面）保持只读。
  const annotatable = annotation !== undefined
  const live = annotatable && !oneSided && annotation !== undefined
  return <TextDiff diff={state} split={split && !oneSided} wrap={wrap} t={t} annotatable={live}
    {...live ? { annotation } : {}} />
}

/** The kind a paired row carries: a deletion or addition on either side, otherwise context. */
function splitRowKind(row: SplitRow): DiffRow['kind'] {
  return row.left?.kind === 'del' ? 'del' : row.right?.kind === 'add' ? 'add' : 'context'
}

function hunkHeader(hunk: WorkspaceDiffHunk): string {
  return `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`
}

/**
 * The side-by-side view without wrapping: two columns that clip their long
 * lines and scroll together on both axes, so a long line on one side never
 * runs under the other and both sides show the same rows and columns of text.
 * Every line is one fixed-height row, which keeps the sides aligned.
 * The columns suppress elastic overscroll while retaining native in-range scrolling.
 */
function SplitColumns({ hunks, highlights }: { hunks: readonly WorkspaceDiffHunk[]; highlights: readonly HunkHighlights[] }): ReactNode {
  const paired = useMemo(() => hunks.map(hunk => ({ header: hunkHeader(hunk), rows: splitRows(hunk) })), [hunks])
  const columns = useRef<Record<'left' | 'right', HTMLDivElement | null>>({ left: null, right: null })
  const offsets = useRef({ left: { scrollLeft: 0, scrollTop: 0 }, right: { scrollLeft: 0, scrollTop: 0 } })
  const follow = (side: 'left' | 'right') => (event: UIEvent<HTMLDivElement>): void => {
    const peer = side === 'left' ? 'right' : 'left'
    const other = columns.current[peer]
    /* v8 ignore next -- Both column refs are attached before browser scroll events can run. */
    if (other === null) return
    for (const axis of ['scrollLeft', 'scrollTop'] as const) {
      const value = event.currentTarget[axis]
      if (offsets.current[side][axis] === value) continue
      offsets.current[side][axis] = value
      other[axis] = value
      // Record the browser-clamped offset so its scroll event cannot pull the source back.
      offsets.current[peer][axis] = other[axis]
    }
  }
  return (
    <div className={css.columns}>
      {(['left', 'right'] as const).map(side => (
        <div key={side} className={css.column} data-diff-side={side}
          ref={(element) => { columns.current[side] = element }} onScroll={follow(side)}>
          {paired.map((hunk, position) => (
            <section key={position} className={css.hunk}>
              <div className={css.hunkHeader} data-diff-hunk-header>{hunk.header}</div>
              {hunk.rows.map((row, at) => {
                const cell = row[side]
                const spans = cell === undefined ? undefined : highlights[position]?.[side === 'left' ? 'old' : 'new']?.get(cell.no)
                return (
                  <div key={at} className={`${css.sideLine} ${cell === undefined ? css.empty : css[cell.kind]}`} data-diff-line={splitRowKind(row)}>
                    <span className={css.number}>{cell?.no ?? ''}</span>
                    <DiffText text={cell?.text ?? ''} spans={spans} />
                  </div>
                )
              })}
            </section>
          ))}
        </div>
      ))}
    </div>
  )
}

/** 选择批注范围时的行标识：与批注键一致，由 side 和行号组成。 */
interface LineRef {
  readonly side: 'old' | 'new'
  readonly line: number
}

/** 当前选区：锚点与焦点同侧时张成连续行区间。 */
interface LineSelection {
  readonly anchor: LineRef
  readonly focus: LineRef
}

interface SelectionBounds {
  readonly side: 'old' | 'new'
  readonly start: number
  readonly end: number
}

function selectionBounds(selection: LineSelection | null): SelectionBounds | undefined {
  if (selection === null || selection.anchor.side !== selection.focus.side) return undefined
  return {
    side: selection.anchor.side,
    start: Math.min(selection.anchor.line, selection.focus.line),
    end: Math.max(selection.anchor.line, selection.focus.line),
  }
}

function inSelection(selection: LineSelection | null, side: 'old' | 'new', line: number): boolean {
  const bounds = selectionBounds(selection)
  return bounds !== undefined && bounds.side === side && line >= bounds.start && line <= bounds.end
}

function sameLineRef(left: LineRef, right: LineRef): boolean {
  return left.side === right.side && left.line === right.line
}

/** 点击/键盘切换选区：同侧按住 Shift 扩展，再点一次单行选区取消。 */
function nextSelection(current: LineSelection | null, ref: LineRef, extend: boolean): LineSelection | null {
  if (extend && current !== null && current.anchor.side === ref.side) return { anchor: current.anchor, focus: ref }
  if (current !== null && sameLineRef(current.anchor, ref) && sameLineRef(current.focus, ref)) return null
  return { anchor: ref, focus: ref }
}

/**
 * One drawn line with its optional annotation controls: a `+` in the gutter on
 * hover opens the note editor, and a saved note renders pinned under the line.
 * @param props - line identity, content, and the annotation face.
 * @returns the line row plus any pinned note.
 */
function AnnotatedLine({ side, line, kind, children, annotation, t, selected, rangeEditor }: {
  side: 'old' | 'new'
  line: number | undefined
  kind: DiffRow['kind']
  children: ReactNode
  annotation: DiffAnnotationFace
  t: PropsLocale<typeof NS>['t']
  selected?: boolean
  rangeEditor?: ReactNode
}): ReactNode {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  if (line === undefined) return children
  const key = annotationKey(side, line)
  const note = annotation.notes[key]
  const resolved = annotation.resolved[resolvedKey(annotation.fileIndex, side, line)] === true
  const commit = (): void => {
    const value = text.trim()
    if (value === '') { setEditing(false); return }
    // 编辑已有区间批注时保留 endLine；单行批注不写范围字段。
    const endLine = note?.endLine
    annotation.save({
      side, line, text: value,
      ...(endLine !== undefined && endLine > line ? { endLine } : {}),
    })
    setText('')
    setEditing(false)
  }
  return (
    <>
      <div className={`${css.annotatedRow}${selected === true ? ` ${css.selected}` : ''}`} data-diff-annotatable={kind}
        data-review-line-selected={selected === true || undefined}>
        {children}
        <button type="button" className={css.annotateButton} aria-label={t('review.annotate')} title={t('review.annotateHint')} data-review-annotate={key}
          onClick={() => { setEditing(value => !value); setText(note?.text ?? '') }}>+</button>
      </div>
      {note !== undefined && (
        <div className={css.noteRow} data-review-note={key} data-review-note-resolved={resolved || undefined}>
          <span className={css.noteBadge}>{annotationLabel(note)}</span>
          <span className={css.noteText}>{note.text}</span>
          <button type="button" className={css.noteAction} title={t('review.noteEditHint')}
            onClick={() => { setEditing(true); setText(note.text) }}>{t('review.noteEdit')}</button>
          <button type="button" className={css.noteAction} onClick={() => { annotation.remove(side, line) }}>{t('review.noteRemove')}</button>
        </div>
      )}
      {editing && (
        <div className={css.noteEditor} data-review-note-editor={key}>
          <textarea className={css.noteInput} value={text} autoFocus rows={2} placeholder={t('review.notePlaceholder')}
            onChange={(event) => { setText(event.currentTarget.value) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); commit() }
              else if (event.key === 'Escape') { event.preventDefault(); setEditing(false) }
            }} />
          <span className={css.noteActions}>
            <button type="button" className={css.noteAction} onClick={() => { setEditing(false) }}>{t('review.noteCancel')}</button>
            <Button size="sm" onClick={commit}>{t('review.noteSave')}</Button>
          </span>
        </div>
      )}
      {rangeEditor}
    </>
  )
}

/** 多行选区的一条批注编辑器：固定钉在选区末行之后，复用单行编辑器的快捷键与样式。 */
function RangeNoteEditor({ side, start, end, text, onChange, onCommit, onCancel, t }: {
  side: 'old' | 'new'
  start: number
  end: number
  text: string
  onChange: (value: string) => void
  onCommit: () => void
  onCancel: () => void
  t: PropsLocale<typeof NS>['t']
}): ReactNode {
  const label = annotationLabel({ side, line: start, endLine: end, text: '' })
  return (
    <div className={css.noteEditor} data-review-range-editor={`${side}:${String(start)}-${String(end)}`}>
      <span className={css.noteBadge} data-review-range-badge>{label}</span>
      <textarea className={css.noteInput} value={text} autoFocus rows={2} placeholder={t('review.notePlaceholder')}
        onChange={(event) => { onChange(event.currentTarget.value) }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); onCommit() }
          else if (event.key === 'Escape') { event.preventDefault(); onCancel() }
        }} />
      <span className={css.noteActions}>
        <button type="button" className={css.noteAction} onClick={onCancel}>{t('review.noteCancel')}</button>
        <Button size="sm" onClick={onCommit}>{t('review.noteSave')}</Button>
      </span>
    </div>
  )
}

/** The hunks of a text comparison with their line numbers, unified or side by side. */
function TextDiff({ diff, split, wrap, t, annotation, annotatable }: {
  diff: Extract<ChangesDiff, { kind: 'text' }>
  split: boolean
  wrap: boolean
  annotatable: boolean
  annotation?: DiffAnnotationFace
} & PropsLocale<typeof NS>): ReactNode {
  const note = noteOf(diff)
  const { hunks, truncated } = useMemo(() => renderedHunks(diff.hunks), [diff.hunks])
  const highlighter = useCodeHighlighter(languageForPath(diff.path))
  const highlights = useMemo(() => hunks.map(hunk => hunkHighlights(hunk, highlighter)), [hunks, highlighter])
  // 仅在单栏批注视图里支持点选行号（或 Shift+Enter）选多行，再一次性生成一条区间批注。
  const selectable = annotatable && annotation !== undefined && !split
  const [selection, setSelection] = useState<LineSelection | null>(null)
  const [rangeDraft, setRangeDraft] = useState<{ side: 'old' | 'new'; start: number; end: number; text: string } | null>(null)
  const onSelectLine = (ref: LineRef, extend: boolean): void => {
    setSelection(current => nextSelection(current, ref, extend))
  }
  const bounds = selectable ? selectionBounds(selection) : undefined
  let selectedCount = 0
  if (bounds !== undefined) {
    for (const hunk of hunks) {
      for (const row of hunkRows(hunk)) {
        const side: 'old' | 'new' = row.kind === 'del' ? 'old' : 'new'
        const line = side === 'old' ? row.old : row.new
        if (line !== undefined && side === bounds.side && line >= bounds.start && line <= bounds.end) selectedCount += 1
      }
    }
  }
  const openRangeEditor = (): void => {
    if (bounds === undefined || annotation === undefined) return
    const existing = annotation.notes[annotationKey(bounds.side, bounds.start)]
    const existingRange = existing === undefined ? undefined : annotationRange(existing)
    const text = existing !== undefined && existingRange?.start === bounds.start && existingRange.end === bounds.end ? existing.text : ''
    setRangeDraft({ side: bounds.side, start: bounds.start, end: bounds.end, text })
  }
  const commitRange = (): void => {
    if (rangeDraft === null || annotation === undefined) return
    const value = rangeDraft.text.trim()
    const { side, start, end } = rangeDraft
    setRangeDraft(null)
    setSelection(null)
    if (value === '') return
    annotation.save({ side, line: start, ...(end > start ? { endLine: end } : {}), text: value })
  }
  return (
    <div className={css.body} data-review-view={split ? 'split' : 'unified'} data-review-wrap={wrap || undefined} data-review-annotatable={annotatable || undefined}>
      {note !== undefined && <p className={css.note} data-diff-note={hunks.length === 0 ? 'empty' : 'metadata'}>{t(note)}</p>}
      {diff.coarse && <p className={css.note} data-diff-coarse>{t('diff.coarse')}</p>}
      {truncated && <p className={css.note} data-diff-truncated>{t('diff.truncated', { count: String(MAX_RENDERED_LINES) })}</p>}
      {selectable && selectedCount > 0 && rangeDraft === null && (
        <div className={css.selectionBar} data-review-selection-bar>
          <span className={css.selectionCount}>{t('review.selectionCount', { count: String(selectedCount) })}</span>
          <button type="button" className={css.selectionAction} title={t('review.annotateSelectionHint')} data-review-annotate-selection
            onClick={openRangeEditor}>{t('review.annotateSelection', { count: String(selectedCount) })}</button>
          <button type="button" className={css.selectionAction} onClick={() => { setSelection(null); setRangeDraft(null) }}>{t('review.noteCancel')}</button>
        </div>
      )}
      {split && !wrap ? <SplitColumns hunks={hunks} highlights={highlights} /> : hunks.map((hunk, position) => {
        const highlighted = highlights[position]
        return <section key={position} className={css.hunk}>
          <div className={css.hunkHeader} data-diff-hunk-header>{hunkHeader(hunk)}</div>
          {split ? splitRows(hunk).map((row, at) => (
            <div key={at} className={css.splitLine} data-diff-line={splitRowKind(row)}>
              <span className={`${css.cell} ${row.left === undefined ? css.empty : css[row.left.kind]}`}>
                <span className={css.number}>{row.left?.no ?? ''}</span>
                <DiffText text={row.left?.text ?? ''} spans={row.left === undefined ? undefined : highlighted?.old?.get(row.left.no)} />
              </span>
              <span className={`${css.cell} ${row.right === undefined ? css.empty : css[row.right.kind]}`}>
                <span className={css.number}>{row.right?.no ?? ''}</span>
                <DiffText text={row.right?.text ?? ''} spans={row.right === undefined ? undefined : highlighted?.new?.get(row.right.no)} />
              </span>
            </div>
          )) : hunkRows(hunk).map((row, at) => {
            // 上下文行两侧行号相同：批注优先钉在右侧（新文件行号），与 agent 看到的当前文件一致。
            const side: 'old' | 'new' = row.kind === 'del' ? 'old' : 'new'
            const lineNo = side === 'old' ? row.old : row.new
            const selected = selectable && lineNo !== undefined && inSelection(selection, side, lineNo)
            const numberCell = (cellSide: 'old' | 'new', no: number | undefined): ReactNode => {
              if (no === undefined) return <span className={css.number} />
              if (!selectable || cellSide !== side) return <span className={css.number}>{no}</span>
              return (
                <button type="button" className={`${css.number} ${css.numberSelect}`} aria-pressed={selected}
                  aria-label={t('review.selectLine', { line: String(no) })} title={t('review.selectLineHint')}
                  data-review-line-select={`${cellSide}:${String(no)}`}
                  onClick={(event) => { onSelectLine({ side: cellSide, line: no }, event.shiftKey) }}
                  onKeyDown={(event) => {
                    if ((event.key === 'Enter' || event.key === ' ') && event.shiftKey) {
                      event.preventDefault()
                      onSelectLine({ side: cellSide, line: no }, true)
                    }
                  }}>{no}</button>
              )
            }
            const line = (
              <div className={`${css.line} ${css[row.kind]}`} data-diff-line={row.kind}>
                {numberCell('old', row.old)}
                {numberCell('new', row.new)}
                <span className={css.sign}>{row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' '}</span>
                <DiffText text={row.text} spans={row.kind === 'add' ? highlighted?.new?.get(row.new as number) : highlighted?.old?.get(row.old as number)} />
              </div>
            )
            const rangeEditor = rangeDraft !== null && side === rangeDraft.side && lineNo === rangeDraft.end
              ? <RangeNoteEditor side={rangeDraft.side} start={rangeDraft.start} end={rangeDraft.end} text={rangeDraft.text} t={t}
                onChange={(value) => { setRangeDraft(current => current === null ? null : { ...current, text: value }) }}
                onCommit={commitRange}
                onCancel={() => { setRangeDraft(null) }} />
              : undefined
            return annotation === undefined
              ? <div key={at}>{line}</div>
              // 键带文件维度：切换文件时行组件重挂，编辑器状态不残留到上一文件的行号上。
              : <AnnotatedLine key={`${String(annotation.fileIndex)}:${String(at)}`} side={side} line={lineNo} kind={row.kind}
                annotation={annotation} t={t} selected={selected} rangeEditor={rangeEditor}>{line}</AnnotatedLine>
          })}
        </section>
      })}
    </div>
  )
}
