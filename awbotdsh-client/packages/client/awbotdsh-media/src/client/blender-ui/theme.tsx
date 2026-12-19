/**
 * Theme root: one element carries every design token.
 *
 * The palette lives in `blender-ui.module.css` as custom properties on
 * `.theme`; `data-bui-theme='light'` swaps them. Components never read a
 * color, so adding a theme is a stylesheet change only.
 */

import { createElement, type ReactNode } from 'react'
import styles from './blender-ui.module.css'
import { cx } from './shared.ts'

export type BlenderTheme = 'dark' | 'light'

export interface ThemeRootProps {
  readonly theme?: BlenderTheme
  /** Extra class names for the host layout. */
  readonly className?: string
  readonly children?: ReactNode
}

/** Wrap a subtree in the Blender-style token scope. */
export function ThemeRoot({ theme = 'dark', className, children }: ThemeRootProps): ReturnType<typeof createElement> {
  return createElement('div', {
    className: cx(styles, 'theme', className),
    'data-bui-theme': theme,
  }, children)
}
