/**
 * Collapsible property panel blocks and an outliner-style tree list.
 *
 * Both are controlled: open ids, selection, and expansion come from props.
 */

import { createElement, type ReactNode } from 'react'
import styles from './blender-ui.module.css'
import { cx } from './shared.ts'

export interface PanelBlockProps {
  readonly id: string
  readonly title: ReactNode
  readonly open: boolean
  readonly onToggle: (id: string) => void
  /** Extra header content after the title, e.g. a reset button. */
  readonly headerActions?: ReactNode
  readonly children?: ReactNode
}

/** One collapsible section of a properties editor. */
export function PanelBlock({ id, title, open, onToggle, headerActions, children }: PanelBlockProps): ReturnType<typeof createElement> {
  return createElement('div', { className: cx(styles, 'panel-block'), 'data-panel': id },
    createElement('button', {
      type: 'button',
      className: cx(styles, 'panel-header'),
      'aria-expanded': open,
      onClick: () => { onToggle(id) },
    },
    createElement('span', { className: cx(styles, 'panel-caret', open && 'panel-caret-open'), 'aria-hidden': true }, '\u25B8'),
    createElement('span', { className: cx(styles, 'panel-title') }, title),
    headerActions ?? null),
    open ? createElement('div', { className: cx(styles, 'panel-body') }, children) : null)
}

export interface TreeNode {
  readonly id: string
  readonly label: ReactNode
  readonly children?: readonly TreeNode[]
  /** Initial visibility icon state; omit to hide the icon. */
  readonly visible?: boolean
  /** Initial lock icon state; omit to hide the icon. */
  readonly locked?: boolean
}

export interface TreeListProps {
  readonly nodes: readonly TreeNode[]
  readonly expanded: ReadonlySet<string>
  readonly selected: ReadonlySet<string>
  readonly onToggleExpand: (id: string) => void
  readonly onSelect: (id: string, options: { readonly additive: boolean; readonly range: boolean }) => void
  readonly onToggleVisible?: (id: string) => void
  readonly onToggleLocked?: (id: string) => void
  readonly emptyText?: string
}

interface RowProps extends Omit<TreeListProps, 'nodes' | 'emptyText'> {
  readonly node: TreeNode
  readonly depth: number
}

function EyeIcon({ open }: { open: boolean }): ReturnType<typeof createElement> {
  return createElement('svg', { width: 11, height: 11, viewBox: '0 0 12 12', 'aria-hidden': true },
    open
      ? [createElement('path', { key: 'eye', d: 'M1 6s2-3.5 5-3.5S11 6 11 6s-2 3.5-5 3.5S1 6 1 6z', fill: 'none', stroke: 'currentColor' }),
        createElement('circle', { key: 'pupil', cx: 6, cy: 6, r: 1.6, fill: 'currentColor' })]
      : createElement('path', { d: 'M2 2l8 8M1 6s2-3.5 5-3.5c1 0 1.9.4 2.6.9M11 6s-2 3.5-5 3.5c-1 0-1.9-.4-2.6-.9', fill: 'none', stroke: 'currentColor' }))
}

function LockIcon({ locked }: { locked: boolean }): ReturnType<typeof createElement> {
  return createElement('svg', { width: 10, height: 11, viewBox: '0 0 10 11', 'aria-hidden': true },
    createElement('rect', { x: 1, y: 5, width: 8, height: 5, rx: 1, fill: 'none', stroke: 'currentColor' }),
    createElement('path', {
      d: locked ? 'M3 5V3.5a2 2 0 014 0V5' : 'M3 5V3.5a2 2 0 014 0',
      fill: 'none',
      stroke: 'currentColor',
    }))
}

function Row(props: RowProps): ReturnType<typeof createElement> {
  const { node, depth, expanded, selected, onToggleExpand, onSelect, onToggleVisible, onToggleLocked } = props
  const hasChildren = node.children !== undefined && node.children.length > 0
  const open = expanded.has(node.id)
  const isSelected = selected.has(node.id)
  // Narrow once: `hasChildren` guarantees the array at render time.
  const children = node.children ?? []
  return createElement('div', { role: 'none' },
    createElement('div', {
      role: 'treeitem',
      'aria-level': depth + 1,
      'aria-selected': isSelected,
      'aria-expanded': hasChildren ? open : undefined,
      tabIndex: -1,
      className: cx(styles, 'tree-row', isSelected && 'tree-row-selected'),
      style: { paddingLeft: depth * 12 + 4 },
      onClick: (event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
        onSelect(node.id, { additive: event.ctrlKey || event.metaKey, range: event.shiftKey })
      },
      onDoubleClick: () => { if (hasChildren) onToggleExpand(node.id) },
    },
    createElement('span', {
      className: cx(styles, 'tree-caret', open && 'tree-caret-open', !hasChildren && 'tree-caret-empty'),
      'aria-hidden': true,
      onClick: (event: { stopPropagation: () => void }) => {
        event.stopPropagation()
        if (hasChildren) onToggleExpand(node.id)
      },
    }, '\u25B8'),
    createElement('span', { className: cx(styles, 'tree-label') }, node.label),
    node.visible !== undefined && onToggleVisible
      ? createElement('button', {
        type: 'button',
        className: cx(styles, 'tree-icon', node.visible ? 'tree-icon-on' : 'tree-icon-off'),
        'aria-label': node.visible ? 'Hide' : 'Show',
        onClick: (event: { stopPropagation: () => void }) => {
          event.stopPropagation()
          onToggleVisible(node.id)
        },
      }, createElement(EyeIcon, { open: node.visible }))
      : null,
    node.locked !== undefined && onToggleLocked
      ? createElement('button', {
        type: 'button',
        className: cx(styles, 'tree-icon', node.locked ? 'tree-icon-on' : 'tree-icon-off'),
        'aria-label': node.locked ? 'Unlock' : 'Lock',
        onClick: (event: { stopPropagation: () => void }) => {
          event.stopPropagation()
          onToggleLocked(node.id)
        },
      }, createElement(LockIcon, { locked: node.locked }))
      : null),
    hasChildren && open
      ? createElement('div', { role: 'group' },
        children.map(child => createElement(Row, {
          key: child.id,
          node: child,
          depth: depth + 1,
          expanded,
          selected,
          onToggleExpand,
          onSelect,
          ...(onToggleVisible ? { onToggleVisible } : {}),
          ...(onToggleLocked ? { onToggleLocked } : {}),
        })))
      : null)
}

/** Outliner: expandable rows, multi-select, and per-row visibility/lock slots. */
export function TreeList(props: TreeListProps): ReturnType<typeof createElement> {
  const { nodes, emptyText, ...row } = props
  return createElement('div', { className: cx(styles, 'tree-list'), role: 'tree', 'aria-multiselectable': true },
    nodes.length === 0
      ? createElement('div', { className: cx(styles, 'area-empty') }, emptyText ?? 'No items')
      : nodes.map(node => createElement(Row, { key: node.id, node, depth: 0, ...row })))
}
