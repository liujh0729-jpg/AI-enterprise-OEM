/**
 * Menus: a menubar with drop-downs, a floating dropdown, and a context menu.
 *
 * Entries are plain data; selection is a callback. Opening state is local to
 * each component, and nothing here knows what an entry does.
 */

import { createElement, useEffect, useRef, useState, type ReactNode } from 'react'
import styles from './blender-ui.module.css'
import { cx } from './shared.ts'

/** One row of a menu: an action, a checkable item, a submenu parent, or a separator. */
export type MenuEntry =
  | {
    readonly kind: 'item'
    readonly id: string
    readonly label: string
    readonly shortcut?: string
    readonly checked?: boolean
    readonly disabled?: boolean
    readonly submenu?: readonly MenuEntry[]
    readonly onSelect?: () => void
  }
  | { readonly kind: 'separator'; readonly id: string }

/** A menu attached to a menubar label. */
export interface MenuDefinition {
  readonly id: string
  readonly label: string
  readonly entries: readonly MenuEntry[]
}

export interface MenuBarProps {
  readonly menus: readonly MenuDefinition[]
  /** Right-aligned content, e.g. a search trigger. */
  readonly trailing?: ReactNode
}

export interface DropdownMenuProps {
  readonly entries: readonly MenuEntry[]
  /** Viewport position of the menu's top-left corner. */
  readonly x: number
  readonly y: number
  /** Called after an item runs, on Escape, or on an outside click. */
  readonly onClose: () => void
  /** Accessible name for the popup. */
  readonly label?: string
}

function CheckMark(): ReturnType<typeof createElement> {
  return createElement('svg', {
    width: 10, height: 10, viewBox: '0 0 10 10', 'aria-hidden': true,
  }, createElement('path', { d: 'M1 5l3 3 5-6', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 }))
}

function Caret(): ReturnType<typeof createElement> {
  return createElement('span', { className: cx(styles, 'menu-submenu') }, '\u25B8')
}

/** One menu list; submenus render nested in place with a small offset. */
function MenuList({ entries, onClose, x, y, label }: DropdownMenuProps): ReturnType<typeof createElement> {
  const [openSubmenu, setOpenSubmenu] = useState<string | null>(null)
  const rows: ReactNode[] = entries.map((entry) => {
    if (entry.kind === 'separator') {
      return createElement('div', { key: entry.id, role: 'separator', className: cx(styles, 'menu-separator') })
    }
    const hasSubmenu = entry.submenu !== undefined && entry.submenu.length > 0
    const active = openSubmenu === entry.id
    return createElement('div', { key: entry.id, style: { position: 'relative' } },
      createElement('button', {
        type: 'button',
        role: entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox',
        'aria-checked': entry.checked,
        'aria-haspopup': hasSubmenu ? 'menu' : undefined,
        'aria-expanded': hasSubmenu ? active : undefined,
        disabled: entry.disabled,
        className: cx(styles, 'menu-item', entry.disabled && 'menu-item-disabled', active && 'menu-item-active'),
        onMouseEnter: () => { setOpenSubmenu(hasSubmenu ? entry.id : null) },
        onClick: () => {
          if (hasSubmenu) {
            setOpenSubmenu(active ? null : entry.id)
            return
          }
          entry.onSelect?.()
          onClose()
        },
      },
      createElement('span', { className: cx(styles, 'menu-check') }, entry.checked ? createElement(CheckMark, null) : null),
      createElement('span', { className: cx(styles, 'menu-label') }, entry.label),
      entry.shortcut ? createElement('span', { className: cx(styles, 'menu-shortcut') }, entry.shortcut) : null,
      hasSubmenu ? createElement(Caret, null) : null),
      hasSubmenu && active
        ? createElement('div', {
          style: { position: 'absolute', left: '100%', top: -5, zIndex: 62 },
        }, createElement(MenuList, { entries: entry.submenu, onClose, x: 0, y: 0, ...(label ? { label } : {}) }))
        : null)
  })
  return createElement('div', {
    role: 'menu',
    'aria-label': label,
    className: cx(styles, 'menu'),
    style: { left: x, top: y },
    onMouseLeave: () => { setOpenSubmenu(null) },
  }, ...rows)
}

/** A floating menu anchored at a viewport point; closes on Escape or an outside press. */
export function DropdownMenu(props: DropdownMenuProps): ReturnType<typeof createElement> {
  const { onClose } = props
  const layer = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKey = (event: { key: string }): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [onClose])
  return createElement('div', {
    ref: layer,
    className: cx(styles, 'menu-layer'),
    onPointerDown: (event: { target: EventTarget | null; currentTarget: EventTarget | null }) => {
      if (event.target === event.currentTarget) onClose()
    },
    onContextMenu: (event: { preventDefault: () => void }) => { event.preventDefault() },
  }, createElement(MenuList, props))
}

export interface ContextMenuProps {
  readonly entries: readonly MenuEntry[]
  /** Pointer position in viewport coordinates; null keeps the menu closed. */
  readonly position: { readonly x: number; readonly y: number } | null
  readonly onClose: () => void
}

/** Right-click menu: render the owner's `position` state, close on any dismissal. */
export function ContextMenu({ entries, position, onClose }: ContextMenuProps): ReturnType<typeof createElement> | null {
  if (!position || entries.length === 0) return null
  return createElement(DropdownMenu, { entries, x: position.x, y: position.y, onClose, label: 'Context menu' })
}

/** Horizontal menubar whose items open a dropdown below themselves. */
export function MenuBar({ menus, trailing }: MenuBarProps): ReturnType<typeof createElement> {
  const [open, setOpen] = useState<{ id: string; x: number; y: number } | null>(null)
  const current = open ? menus.find(menu => menu.id === open.id) : undefined
  return createElement('div', { className: cx(styles, 'menubar'), role: 'menubar' },
    menus.map(menu => createElement('button', {
      key: menu.id,
      type: 'button',
      role: 'menuitem',
      'aria-haspopup': 'menu',
      'aria-expanded': open?.id === menu.id,
      className: cx(styles, 'menubar-item', open?.id === menu.id && 'menubar-item-open'),
      onMouseEnter: (event: { currentTarget: HTMLButtonElement }) => {
        // Blender-style: once a menu is open, hovering another label switches to it.
        if (!open) return
        const bounds = event.currentTarget.getBoundingClientRect()
        setOpen({ id: menu.id, x: bounds.left, y: bounds.bottom })
      },
      onClick: (event: { currentTarget: HTMLButtonElement }) => {
        const bounds = event.currentTarget.getBoundingClientRect()
        setOpen(open?.id === menu.id ? null : { id: menu.id, x: bounds.left, y: bounds.bottom })
      },
    }, menu.label)),
    createElement('span', { className: cx(styles, 'menubar-spacer') }),
    trailing ?? null,
    current
      ? createElement(DropdownMenu, {
        entries: current.entries,
        x: open?.x ?? 0,
        y: open?.y ?? 0,
        onClose: () => { setOpen(null) },
        label: current.label,
      })
      : null)
}
