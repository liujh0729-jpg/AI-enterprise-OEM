/**
 * F3 operator search panel.
 *
 * A modal-style popup over the screen: query box, ranked results grouped by
 * category, arrow-key navigation, Enter/Escape handling. The ranking lives in
 * `operators.ts`; this file is presentation plus the highlighted index.
 */

import { createElement, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import styles from './blender-ui.module.css'
import { groupByCategory, searchOperators, type OperatorDefinition, type OperatorMatch } from './operators.ts'
import { shortcutOf, type KeyBinding } from './keymap.ts'
import { cx } from './shared.ts'

export interface OperatorSearchProps {
  readonly operators: readonly OperatorDefinition[]
  /** Key bindings, used only for shortcut hints in the result rows. */
  readonly bindings?: readonly KeyBinding[]
  /** Run an operator; the owner decides what happens (usually closes the panel). */
  readonly onExecute: (operator: OperatorDefinition) => void
  readonly onClose: () => void
  readonly placeholder?: string
}

/** Highlight matched characters of the label. */
function Highlight({ text, positions }: { text: string; positions: readonly number[] }): ReturnType<typeof createElement> {
  const marks = new Set(positions)
  const parts: ReactNode[] = []
  let buffer = ''
  let bufferMarked = false
  const flush = (): void => {
    if (!buffer) return
    const key = `${parts.length}-${bufferMarked}`
    parts.push(bufferMarked ? createElement('mark', { key }, buffer) : buffer)
    buffer = ''
  }
  for (let index = 0; index < text.length; index += 1) {
    const marked = marks.has(index)
    if (marked !== bufferMarked) {
      flush()
      bufferMarked = marked
    }
    buffer += text.charAt(index)
  }
  flush()
  return createElement('span', null, ...parts)
}

/** The operator palette: type to filter, arrows to move, Enter to run. */
export function OperatorSearch(props: OperatorSearchProps): ReturnType<typeof createElement> {
  const { operators, bindings = [], onExecute, onClose, placeholder } = props
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const matches = useMemo(() => searchOperators(operators, query), [operators, query])
  const groups = useMemo(() => groupByCategory(matches), [matches])
  const flat = useMemo(() => groups.flatMap(group => group.items), [groups])
  const activeMatch: OperatorMatch | undefined = flat[Math.min(active, Math.max(0, flat.length - 1))]

  useEffect(() => {
    input.current?.focus()
  }, [])

  const execute = (match: OperatorMatch | undefined): void => {
    if (!match) return
    match.operator.run?.()
    onExecute(match.operator)
  }

  const itemRow = (match: OperatorMatch): ReturnType<typeof createElement> => {
    const index = flat.indexOf(match)
    const shortcut = shortcutOf(bindings, match.operator.id)
    return createElement('button', {
      key: match.operator.id,
      type: 'button',
      role: 'option',
      'aria-selected': index === active,
      className: cx(styles, 'search-item', index === active && 'search-item-active'),
      onMouseEnter: () => { setActive(index) },
      onClick: () => { execute(match) },
    },
    createElement('span', { className: cx(styles, 'search-item-label') },
      createElement(Highlight, { text: match.operator.label, positions: match.positions })),
    shortcut ? createElement('span', { className: cx(styles, 'search-item-shortcut') }, shortcut) : null)
  }

  const groupBlock = (group: { category: string; items: OperatorMatch[] }): ReturnType<typeof createElement> =>
    createElement('div', { key: group.category || 'uncategorized' },
      group.category ? createElement('div', { className: cx(styles, 'search-group') }, group.category) : null,
      group.items.map(itemRow))

  const searchInput = createElement('input', {
    ref: input,
    className: cx(styles, 'search-input'),
    placeholder: placeholder ?? 'Search operators\u2026',
    value: query,
    onChange: (event: { target: { value: string } }) => {
      setQuery(event.target.value)
      setActive(0)
    },
    onKeyDown: (event: { key: string; preventDefault: () => void }) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActive(current => Math.min(flat.length - 1, current + 1))
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActive(current => Math.max(0, current - 1))
      } else if (event.key === 'Enter') {
        event.preventDefault()
        execute(activeMatch)
      } else if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    },
  })

  const resultList = createElement('div', { className: cx(styles, 'search-list'), role: 'listbox' },
    flat.length === 0
      ? createElement('div', { className: cx(styles, 'search-empty') }, 'No matching operators')
      : groups.map(groupBlock))

  return createElement('div', {
    className: cx(styles, 'menu-layer'),
    style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'center', paddingTop: '12vh' },
    onPointerDown: (event: { target: EventTarget | null; currentTarget: EventTarget | null }) => {
      if (event.target === event.currentTarget) onClose()
    },
  },
  createElement('div', {
    className: cx(styles, 'search-panel'),
    role: 'dialog',
    'aria-label': 'Operator search',
  }, searchInput, resultList))
}
