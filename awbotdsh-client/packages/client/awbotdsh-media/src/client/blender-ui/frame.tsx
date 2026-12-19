/**
 * Editor frame and tab strip.
 *
 * An area's chrome: the editor-type switcher on the left, optional header
 * actions, an optional tab strip, and the editor body. All state is props.
 */

import { createElement, type ReactNode } from 'react'
import styles from './blender-ui.module.css'
import { cx } from './shared.ts'

export interface TabItem {
  readonly id: string
  readonly label: ReactNode
  readonly closable?: boolean
}

export interface TabStripProps {
  readonly tabs: readonly TabItem[]
  readonly activeId?: string
  readonly onActivate: (id: string) => void
  readonly onClose?: (id: string) => void
  /** Renders a `+` button when provided. */
  readonly onAdd?: () => void
}

export interface EditorTypeOption {
  readonly id: string
  readonly label: string
}

export interface EditorFrameProps {
  /** Current editor type id; shown in the header switcher. */
  readonly type: string
  readonly types?: readonly EditorTypeOption[]
  readonly onTypeChange?: (id: string) => void
  /** Extra header controls, rendered after the type switcher. */
  readonly header?: ReactNode
  /** Tab strip items; omit for a tab-less editor. */
  readonly tabs?: readonly TabItem[]
  readonly activeTab?: string
  readonly onActivateTab?: (id: string) => void
  readonly onCloseTab?: (id: string) => void
  readonly onAddTab?: () => void
  readonly children?: ReactNode
}

/** Horizontal tab strip with optional close and add buttons. */
export function TabStrip({ tabs, activeId, onActivate, onClose, onAdd }: TabStripProps): ReturnType<typeof createElement> {
  return createElement('div', { className: cx(styles, 'tab-strip'), role: 'tablist' },
    tabs.map(tab => createElement('div', {
      key: tab.id,
      role: 'tab',
      'aria-selected': tab.id === activeId,
      tabIndex: 0,
      className: cx(styles, 'tab', tab.id === activeId && 'tab-active'),
      onClick: () => { onActivate(tab.id) },
      onKeyDown: (event: { key: string }) => {
        if (event.key === 'Enter' || event.key === ' ') onActivate(tab.id)
      },
    },
    createElement('span', { className: cx(styles, 'tab-label') }, tab.label),
    tab.closable && onClose
      ? createElement('span', {
        role: 'button',
        'aria-label': 'Close tab',
        className: cx(styles, 'tab-close'),
        onClick: (event: { stopPropagation: () => void }) => {
          event.stopPropagation()
          onClose(tab.id)
        },
      }, '\u00d7')
      : null)),
    onAdd
      ? createElement('button', { type: 'button', className: cx(styles, 'tab-add'), 'aria-label': 'New tab', onClick: onAdd }, '+')
      : null)
}

/**
 * Editor frame: header (type switcher, actions), optional tabs, and body.
 * Blender's area header lives here; the area tree supplies the geometry.
 */
export function EditorFrame({
  type, types, onTypeChange, header, tabs, activeTab, onActivateTab, onCloseTab, onAddTab, children,
}: EditorFrameProps): ReturnType<typeof createElement> {
  const currentType = types?.find(option => option.id === type)
  return createElement('div', { className: cx(styles, 'editor-frame') },
    createElement('div', { className: cx(styles, 'editor-header') },
      types && types.length > 0 && onTypeChange
        ? createElement('button', {
          type: 'button',
          className: cx(styles, 'editor-type'),
          'aria-haspopup': 'menu',
          title: 'Change editor type',
          onClick: () => { onTypeChange('') },
        }, currentType?.label ?? type, createElement('span', { className: cx(styles, 'editor-type-caret') }, '\u25BE'))
        : createElement('span', { className: cx(styles, 'editor-type') }, currentType?.label ?? type),
      createElement('span', { className: cx(styles, 'editor-spacer') }),
      header ?? null),
    tabs && tabs.length > 0
      ? createElement(TabStrip, {
        tabs,
        ...(activeTab ? { activeId: activeTab } : {}),
        onActivate: (id) => { onActivateTab?.(id) },
        ...(onCloseTab ? { onClose: onCloseTab } : {}),
        ...(onAddTab ? { onAdd: onAddTab } : {}),
      })
      : null,
    createElement('div', { className: cx(styles, 'editor-body') }, children))
}
