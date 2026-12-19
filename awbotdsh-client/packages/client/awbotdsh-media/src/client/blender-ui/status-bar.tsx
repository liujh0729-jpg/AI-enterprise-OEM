/**
 * Status bar and toast notifications.
 *
 * Both are pure presentations: the status bar shows whatever items the owner
 * passes, and the toast stack renders a list the owner controls (including
 * auto-dismiss timers, which belong to the owner, not the view).
 */

import { createElement, type ReactNode } from 'react'
import styles from './blender-ui.module.css'
import { cx } from './shared.ts'

export interface StatusItem {
  readonly id: string
  readonly text: ReactNode
  /** Optional shortcut hint shown in a mono face. */
  readonly hint?: string
}

export interface StatusBarProps {
  readonly items: readonly StatusItem[]
  /** Right-aligned content, e.g. version or selection counts. */
  readonly right?: ReactNode
}

/** Bottom strip of the screen: left-aligned context items, right-aligned extras. */
export function StatusBar({ items, right }: StatusBarProps): ReturnType<typeof createElement> {
  return createElement('div', { className: cx(styles, 'status-bar'), role: 'status' },
    items.map(item => createElement('span', { key: item.id, className: cx(styles, 'status-item') },
      item.text,
      item.hint ? createElement('span', { className: cx(styles, 'menu-shortcut'), style: { marginLeft: 4 } }, item.hint) : null)),
    right ? createElement('span', { className: cx(styles, 'status-right') }, right) : null)
}

export type ToastLevel = 'info' | 'success' | 'warning' | 'error'

export interface ToastItem {
  readonly id: string
  readonly message: ReactNode
  readonly level?: ToastLevel
}

export interface ToastStackProps {
  readonly toasts: readonly ToastItem[]
  readonly onDismiss: (id: string) => void
}

const TOAST_CLASS: Record<ToastLevel, string> = {
  info: 'toast-info',
  success: 'toast-success',
  warning: 'toast-warning',
  error: 'toast-error',
}

/** Fixed bottom-right stack; each toast has a dismiss button. */
export function ToastStack({ toasts, onDismiss }: ToastStackProps): ReturnType<typeof createElement> | null {
  if (toasts.length === 0) return null
  return createElement('div', { className: cx(styles, 'toast-stack'), role: 'log', 'aria-live': 'polite' },
    toasts.map(toast => createElement('div', {
      key: toast.id,
      className: cx(styles, 'toast', TOAST_CLASS[toast.level ?? 'info']),
      role: toast.level === 'error' ? 'alert' : 'status',
    },
    createElement('span', { className: cx(styles, 'toast-message') }, toast.message),
    createElement('button', {
      type: 'button',
      className: cx(styles, 'toast-close'),
      'aria-label': 'Dismiss',
      onClick: () => { onDismiss(toast.id) },
    }, '\u00d7'))))
}
