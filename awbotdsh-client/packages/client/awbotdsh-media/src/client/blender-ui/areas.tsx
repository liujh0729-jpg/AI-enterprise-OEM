/**
 * Recursive area layout, modeled on Blender's screen/area split.
 *
 * The tree is a value: this component renders it and reports a new tree
 * through `onChange`. Sizes live in the tree, so whoever owns it (a store or
 * local state) also owns size memory across renders.
 */

import { createElement, useRef, useState, type PointerEvent, type KeyboardEvent, type ReactNode } from 'react'
import styles from './blender-ui.module.css'
import {
  isAreaSplit,
  normalizeSizes,
  pixelsToWeight,
  resizeSplit,
  type AreaNode,
  type AreaOrientation,
  type AreaSplit,
} from './geometry.ts'
import { cx } from './shared.ts'

export interface AreaTreeProps {
  readonly node: AreaNode
  /** Render one area by id; the caller supplies the editor frame. */
  readonly renderArea: (id: string) => ReactNode
  /** Receives the resized tree (drag, keyboard nudge, or double-click reset). */
  readonly onChange?: (node: AreaNode) => void
  /** Message for an empty screen. */
  readonly emptyText?: string
}

interface SplitViewProps extends Omit<AreaTreeProps, 'node' | 'emptyText'> {
  readonly node: AreaSplit
}

interface DragState {
  readonly index: number
  readonly last: number
}

const ORIENTATION_CLASS: Record<AreaOrientation, string> = {
  horizontal: 'area-tree-horizontal',
  vertical: 'area-tree-vertical',
}

/** Separator thickness in pixels; keep in sync with the CSS `.area-separator` size. */
const SEPARATOR_PX = 5

function SplitView({ node, renderArea, onChange }: SplitViewProps): ReturnType<typeof createElement> {
  const container = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<DragState | null>(null)
  const sizes = normalizeSizes(node.sizes.length === node.children.length ? node.sizes : node.children.map(() => 1))
  const extent = (): number => {
    const element = container.current
    if (!element) return 0
    return node.orientation === 'horizontal' ? element.clientWidth : element.clientHeight
  }
  const beginDrag = (index: number) => (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({ index, last: node.orientation === 'horizontal' ? event.clientX : event.clientY })
  }
  const moveDrag = (event: PointerEvent<HTMLDivElement>): void => {
    if (!drag) return
    const position = node.orientation === 'horizontal' ? event.clientX : event.clientY
    const delta = position - drag.last
    setDrag({ index: drag.index, last: position })
    if (delta === 0 || !onChange) return
    onChange(resizeSplit(node, node.id, drag.index, pixelsToWeight(delta, node, extent())))
  }
  const endDrag = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    setDrag(null)
  }
  const nudge = (index: number) => (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!onChange) return
    const step = event.shiftKey ? 0.05 : 0.25
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault()
      onChange(resizeSplit(node, node.id, index, -step))
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault()
      onChange(resizeSplit(node, node.id, index, step))
    }
  }
  const reset = (): void => {
    if (onChange) onChange({ ...node, sizes: node.children.map(() => 1) })
  }

  const children: ReactNode[] = []
  node.children.forEach((child, index) => {
    if (index > 0) {
      children.push(createElement('div', {
        key: `separator-${index}`,
        role: 'separator',
        'aria-orientation': node.orientation === 'horizontal' ? 'vertical' : 'horizontal',
        'aria-label': 'Resize areas',
        tabIndex: 0,
        className: cx(styles, 'area-separator', `area-separator-${node.orientation}`, drag?.index === index - 1 && 'area-separator-dragging'),
        onPointerDown: beginDrag(index - 1),
        onPointerMove: moveDrag,
        onPointerUp: endDrag,
        onPointerCancel: endDrag,
        onKeyDown: nudge(index - 1),
        onDoubleClick: reset,
      }))
    }
    children.push(createElement('div', {
      key: child.id,
      className: cx(styles, 'area-slot'),
      style: { flex: `${sizes[index] ?? 1} 1 0px` },
    }, isAreaSplit(child)
      ? createElement(SplitView, { node: child, renderArea, ...(onChange ? { onChange } : {}) })
      : renderArea(child.id)))
  })

  return createElement('div', {
    ref: container,
    className: cx(styles, 'area-tree', ORIENTATION_CLASS[node.orientation]),
    style: { gap: SEPARATOR_PX },
    'data-area-split': node.id,
  }, ...children)
}

/** Render an area tree; leaves are drawn by `renderArea`. */
export function AreaTree({ node, renderArea, onChange, emptyText }: AreaTreeProps): ReturnType<typeof createElement> {
  if (!isAreaSplit(node)) {
    return createElement('div', { className: cx(styles, 'area-tree') },
      createElement('div', { className: cx(styles, 'area-slot') }, renderArea(node.id)))
  }
  return createElement(SplitView, { node, renderArea, ...(onChange ? { onChange } : {}), ...(emptyText ? { emptyText } : {}) })
}
