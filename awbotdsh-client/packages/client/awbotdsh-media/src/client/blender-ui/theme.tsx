/**
 * Theme root: one element carries every design token.
 *
 * The palette lives in `blender-ui.module.css` as custom properties on
 * `.theme`; `data-bui-theme='light'` swaps them. Components never read a
 * color, so adding a theme is a stylesheet change only.
 */

import { createElement, type CSSProperties, type ReactNode } from 'react'
import styles from './blender-ui.module.css'
import { cx } from './shared.ts'

export type BlenderTheme = 'dark' | 'light'

export interface ThemeRootProps {
  readonly theme?: BlenderTheme
  /** Extra class names for the host layout. */
  readonly className?: string
  /** Inline styles for the host layout (e.g. explicit full height). */
  readonly style?: CSSProperties
  readonly children?: ReactNode
}

/** Wrap a subtree in the Blender-style token scope. */
export function ThemeRoot({ theme = 'dark', className, style, children }: ThemeRootProps): ReturnType<typeof createElement> {
  // className 来自调用方自己的 CSS 模块，不能过 cx 查本模块的映射表（查不到会被丢掉）。
  const themeClass = cx(styles, 'theme')
  return createElement('div', {
    className: className ? `${themeClass} ${className}` : themeClass,
    style,
    'data-bui-theme': theme,
  }, children)
}
