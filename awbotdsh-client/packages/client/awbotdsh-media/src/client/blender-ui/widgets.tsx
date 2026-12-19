/**
 * Basic controls: drag number field, color field, slider, toggle, select,
 * search box, and tooltip.
 *
 * Every control is controlled (`value` + `onChange`) and takes no framework
 * context; pointer drags are local state only.
 */

import { createElement, useId, useRef, useState, type ReactNode } from 'react'
import styles from './blender-ui.module.css'
import { clamp, cx, formatNumber, normalizeHexColor, snap } from './shared.ts'

/** Shared prop block for a labeled form row. */
export interface FieldProps {
  readonly label?: string
  readonly className?: string
}

export interface DragNumberFieldProps extends FieldProps {
  readonly value: number
  readonly onChange: (value: number) => void
  readonly min?: number
  readonly max?: number
  readonly step?: number
  /** Multiplier when Shift is held; Blender uses fine adjustment here. */
  readonly fineStep?: number
  readonly precision?: number
  readonly disabled?: boolean
  readonly unit?: string
}

/** Pixels of drag per step unit. */
const DRAG_PIXELS_PER_STEP = 2

/**
 * Blender-style number field: drag the handle to scrub (Shift for fine
 * adjustment), or click the value to type it. Enter/blur commits.
 */
export function DragNumberField(props: DragNumberFieldProps): ReturnType<typeof createElement> {
  const {
    value, onChange, min = -Infinity, max = Infinity, step = 1, fineStep = 0.1,
    precision = 3, disabled, unit, label, className,
  } = props
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{ x: number; value: number } | null>(null)

  const commit = (raw: string): void => {
    const parsed = Number(raw)
    if (raw.trim() !== '' && Number.isFinite(parsed)) onChange(snap(clamp(parsed, min, max), fineStep))
    setEditing(false)
  }

  const onPointerDown = (event: {
    button: number
    clientX: number
    pointerId: number
    currentTarget: HTMLElement
    preventDefault: () => void
  }): void => {
    if (disabled || event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { x: event.clientX, value }
    setDragging(true)
  }
  const onPointerMove = (event: { clientX: number; shiftKey: boolean }): void => {
    const start = drag.current
    if (!start) return
    const delta = (event.clientX - start.x) / DRAG_PIXELS_PER_STEP
    const increment = event.shiftKey ? fineStep : step
    onChange(snap(clamp(start.value + delta * increment, min, max), event.shiftKey ? fineStep : step))
  }
  const onPointerUp = (event: { pointerId: number; currentTarget: HTMLElement }): void => {
    drag.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const control = createElement('span', {
    className: cx(styles, 'drag-field', dragging && 'drag-field-dragging'),
  },
  createElement('span', {
    className: cx(styles, 'drag-handle'),
    role: 'slider',
    tabIndex: disabled ? -1 : 0,
    'aria-label': label ? `${label} (drag to adjust)` : 'Drag to adjust',
    'aria-valuenow': value,
    'aria-valuemin': Number.isFinite(min) ? min : undefined,
    'aria-valuemax': Number.isFinite(max) ? max : undefined,
    'aria-disabled': disabled,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: onPointerUp,
    onKeyDown: (event: { key: string; shiftKey: boolean; preventDefault: () => void }) => {
      if (disabled) return
      const increment = event.shiftKey ? fineStep : step
      if (event.key === 'ArrowUp' || event.key === 'ArrowRight') {
        event.preventDefault()
        onChange(snap(clamp(value + increment, min, max), increment))
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') {
        event.preventDefault()
        onChange(snap(clamp(value - increment, min, max), increment))
      }
    },
  }),
  editing
    ? createElement('input', {
      className: cx(styles, 'drag-input'),
      autoFocus: true,
      value: draft,
      disabled,
      onChange: (event: { target: { value: string } }) => { setDraft(event.target.value) },
      onBlur: () => { commit(draft) },
      onKeyDown: (event: { key: string; preventDefault: () => void }) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          commit(draft)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          setEditing(false)
        }
      },
    })
    : createElement('span', {
      className: cx(styles, 'drag-input'),
      role: 'spinbutton',
      tabIndex: disabled ? -1 : 0,
      'aria-valuenow': value,
      title: 'Click to type',
      onClick: () => {
        if (disabled) return
        setDraft(formatNumber(value, precision))
        setEditing(true)
      },
    }, `${formatNumber(value, precision)}${unit ?? ''}`))

  if (!label) return control
  return createElement('div', { className: cx(styles, 'field-row', className) },
    createElement('span', { className: cx(styles, 'field-label') }, label),
    createElement('span', { className: cx(styles, 'field-control') }, control))
}

export interface ColorFieldProps extends FieldProps {
  readonly value: string
  readonly onChange: (value: string) => void
  readonly disabled?: boolean
}

/** Swatch plus hex text; the native picker opens from the swatch. */
export function ColorField({ value, onChange, disabled, label, className }: ColorFieldProps): ReturnType<typeof createElement> {
  const normalized = normalizeHexColor(value) ?? '#000000'
  // The text input is uncontrolled while typing: `draft` overrides the prop
  // until Enter/blur commits or discards it.
  const [draft, setDraft] = useState<string | null>(null)
  const commit = (raw: string): void => {
    const parsed = normalizeHexColor(raw)
    if (parsed && parsed !== normalized) onChange(parsed)
    setDraft(null)
  }
  const control = createElement('span', { className: cx(styles, 'color-field') },
    createElement('label', { className: cx(styles, 'color-swatch'), title: normalized },
      createElement('span', { className: cx(styles, 'color-swatch-chip'), style: { background: normalized } }),
      createElement('input', {
        type: 'color',
        value: normalized,
        disabled,
        hidden: true,
        onChange: (event: { target: { value: string } }) => { onChange(event.target.value.toLowerCase()) },
      })),
    createElement('input', {
      className: cx(styles, 'color-text'),
      value: draft ?? normalized,
      disabled,
      spellCheck: false,
      onChange: (event: { target: { value: string } }) => { setDraft(event.target.value) },
      onBlur: () => { commit(draft ?? normalized) },
      onKeyDown: (event: { key: string; preventDefault: () => void }) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          commit(draft ?? normalized)
        }
      },
    }))
  if (!label) return control
  return createElement('div', { className: cx(styles, 'field-row', className) },
    createElement('span', { className: cx(styles, 'field-label') }, label),
    createElement('span', { className: cx(styles, 'field-control') }, control))
}

export interface SliderProps extends FieldProps {
  readonly value: number
  readonly onChange: (value: number) => void
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly disabled?: boolean
}

/** Track slider: press or drag anywhere on the track, arrows nudge the value. */
export function Slider(props: SliderProps): ReturnType<typeof createElement> {
  const { value, onChange, min = 0, max = 1, step = 0.01, disabled, label, className } = props
  const track = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const ratio = max > min ? clamp((value - min) / (max - min), 0, 1) : 0
  const setFromX = (clientX: number, shiftKey: boolean): void => {
    const element = track.current
    if (!element || disabled) return
    const bounds = element.getBoundingClientRect()
    if (bounds.width <= 0) return
    const next = min + clamp((clientX - bounds.left) / bounds.width, 0, 1) * (max - min)
    onChange(snap(next, shiftKey ? step / 10 : step))
  }
  const control = createElement('span', { className: cx(styles, 'slider') },
    createElement('div', {
      ref: track,
      className: cx(styles, 'slider-track'),
      role: 'slider',
      tabIndex: disabled ? -1 : 0,
      'aria-label': label,
      'aria-valuenow': value,
      'aria-valuemin': min,
      'aria-valuemax': max,
      'aria-disabled': disabled,
      onPointerDown: (event: { button: number; clientX: number; shiftKey: boolean; pointerId: number; currentTarget: HTMLElement }) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        dragging.current = true
        setFromX(event.clientX, event.shiftKey)
      },
      onPointerMove: (event: { clientX: number; shiftKey: boolean }) => {
        if (dragging.current) setFromX(event.clientX, event.shiftKey)
      },
      onPointerUp: (event: { pointerId: number; currentTarget: HTMLElement }) => {
        dragging.current = false
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
      },
      onPointerCancel: () => { dragging.current = false },
      onKeyDown: (event: { key: string; shiftKey: boolean; preventDefault: () => void }) => {
        const increment = event.shiftKey ? step / 10 : step
        if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
          event.preventDefault()
          onChange(clamp(value + increment, min, max))
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
          event.preventDefault()
          onChange(clamp(value - increment, min, max))
        }
      },
    },
    createElement('span', { className: cx(styles, 'slider-fill'), style: { width: `${ratio * 100}%` } })),
    createElement('span', { className: cx(styles, 'slider-value') }, formatNumber(value, 2)))
  if (!label) return control
  return createElement('div', { className: cx(styles, 'field-row', className) },
    createElement('span', { className: cx(styles, 'field-label') }, label),
    createElement('span', { className: cx(styles, 'field-control') }, control))
}

export interface ToggleProps extends FieldProps {
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
  readonly disabled?: boolean
  readonly children?: ReactNode
}

/** Checkbox rendered as a switch. */
export function Toggle({ checked, onChange, disabled, label, className, children }: ToggleProps): ReturnType<typeof createElement> {
  return createElement('label', {
    className: cx(styles, 'toggle', checked && 'toggle-on', className),
    'aria-disabled': disabled,
  },
  createElement('input', {
    type: 'checkbox',
    checked,
    disabled,
    hidden: true,
    onChange: (event: { target: { checked: boolean } }) => { onChange(event.target.checked) },
  }),
  createElement('span', { className: cx(styles, 'toggle-track') }, createElement('span', { className: cx(styles, 'toggle-knob') })),
  children ?? label ? createElement('span', null, children ?? label) : null)
}

export interface SelectOption {
  readonly value: string
  readonly label: string
  readonly disabled?: boolean
}

export interface SelectProps extends FieldProps {
  readonly value: string
  readonly options: readonly SelectOption[]
  readonly onChange: (value: string) => void
  readonly disabled?: boolean
}

/** Native select styled to match the theme. */
export function Select({ value, options, onChange, disabled, label, className }: SelectProps): ReturnType<typeof createElement> {
  const id = useId()
  const select = createElement('select', {
    id,
    className: cx(styles, 'select'),
    value,
    disabled,
    onChange: (event: { target: { value: string } }) => { onChange(event.target.value) },
  }, options.map(option => createElement('option', {
    key: option.value,
    value: option.value,
    disabled: option.disabled,
  }, option.label)))
  if (!label) return select
  return createElement('div', { className: cx(styles, 'field-row', className) },
    createElement('label', { className: cx(styles, 'field-label'), htmlFor: id }, label),
    createElement('span', { className: cx(styles, 'field-control') }, select))
}

export interface SearchBoxProps extends FieldProps {
  readonly value: string
  readonly onChange: (value: string) => void
  readonly placeholder?: string
  readonly onKeyDown?: (event: { key: string }) => void
}

/** Magnifier input with a clear button. */
export function SearchBox({ value, onChange, placeholder, onKeyDown, className }: SearchBoxProps): ReturnType<typeof createElement> {
  return createElement('span', { className: cx(styles, 'search-box', className) },
    createElement('span', { className: cx(styles, 'search-box-icon'), 'aria-hidden': true },
      createElement('svg', { width: 10, height: 10, viewBox: '0 0 10 10' },
        createElement('circle', { cx: 4, cy: 4, r: 3, fill: 'none', stroke: 'currentColor' }),
        createElement('path', { d: 'M6.5 6.5L9 9', stroke: 'currentColor' }))),
    createElement('input', {
      className: cx(styles, 'search-box-input'),
      placeholder: placeholder ?? 'Search',
      value,
      onChange: (event: { target: { value: string } }) => { onChange(event.target.value) },
      onKeyDown: (event: { key: string }) => { onKeyDown?.(event) },
    }),
    value
      ? createElement('button', {
        type: 'button',
        className: cx(styles, 'search-box-clear'),
        'aria-label': 'Clear',
        onClick: () => { onChange('') },
      }, '\u00d7')
      : null)
}

export interface TooltipProps {
  readonly text: string
  /** Show only while hovered or focused. */
  readonly children: ReactNode
  readonly disabled?: boolean
}

/** Hover/focus tooltip above its child. */
export function Tooltip({ text, children, disabled }: TooltipProps): ReturnType<typeof createElement> {
  const [open, setOpen] = useState(false)
  const show = disabled ? false : open
  return createElement('span', {
    className: cx(styles, 'tooltip-host'),
    onMouseEnter: () => { setOpen(true) },
    onMouseLeave: () => { setOpen(false) },
    onFocus: () => { setOpen(true) },
    onBlur: () => { setOpen(false) },
  },
  children,
  show ? createElement('span', { role: 'tooltip', className: cx(styles, 'tooltip') }, text) : null)
}
