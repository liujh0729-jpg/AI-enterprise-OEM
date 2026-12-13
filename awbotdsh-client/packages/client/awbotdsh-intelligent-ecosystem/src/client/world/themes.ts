import { useEffect, useState, type CSSProperties } from 'react'

export type ThemeMode = 'light' | 'dark'
export type ThemePalette = {
  background: string
  surface: string
  mutedSurface: string
  foreground: string
  foregroundMuted: string
  border: string
  primary: string
  primarySoft: string
  success: string
  warning: string
  error: string
}
export type ThemePackage = {
  format: 'awbotdsh-small-world-theme'
  schemaVersion: 1
  id: string
  name: { zh: string; en: string }
  description: { zh: string; en: string }
  author: string
  modes: Record<ThemeMode, ThemePalette>
}
export type ThemeState = { themes: ThemePackage[]; activeId: string; theme: ThemePackage }

const UNIFIED_PALETTE: ThemePalette = {
  background: '#0a0c12',
  surface: '#15161d',
  mutedSurface: '#1a1c24',
  foreground: '#e8eaf0',
  foregroundMuted: '#8b8f9c',
  border: '#22232c',
  primary: '#5ba0ff',
  primarySoft: '#1d2b44',
  success: '#51bf6f',
  warning: '#efa831',
  error: '#ea4335',
}

/** 客户端浅色样式：白底、细边框、黑色主按钮，与宿主其他设置页一致。 */
const LIGHT_PALETTE: ThemePalette = {
  background: '#ffffff',
  surface: '#ffffff',
  mutedSurface: '#f5f6f7',
  foreground: '#0f1115',
  foregroundMuted: '#61666b',
  border: 'rgba(0, 0, 0, .12)',
  primary: '#0f1115',
  primarySoft: 'rgba(15, 17, 21, .06)',
  success: '#15803d',
  warning: '#b45309',
  error: '#dc2626',
}

export function useDarkMode(): boolean {
  const [dark, setDark] = useState(() => typeof document !== 'undefined'
    && (document.body.hasAttribute('data-ds-dark-theme') || document.documentElement.style.colorScheme === 'dark'))
  useEffect(() => {
    const update = () => { setDark(document.body.hasAttribute('data-ds-dark-theme') || document.documentElement.style.colorScheme === 'dark') }
    const observer = new MutationObserver(update)
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
    return () => { observer.disconnect() }
  }, [])
  return dark
}

function luminance(color: string): number {
  const [r = 0, g = 0, b = 0] = (color.slice(1).match(/../g) ?? [])
    .map(value => parseInt(value, 16) / 255)
  const channel = (value: number): number => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  return channel(r) * 0.2126 + channel(g) * 0.7152 + channel(b) * 0.0722
}

function contrast(a: string, b: string): number {
  const [light = 0, dark = 0] = [luminance(a), luminance(b)].sort((left, right) => right - left)
  return (light + 0.05) / (dark + 0.05)
}

export function projectPalette(theme: ThemePackage | undefined): ThemePalette {
  if (!theme || theme.id === 'indigo') return UNIFIED_PALETTE
  const accent = theme.modes.dark.primary
  if (contrast(accent, UNIFIED_PALETTE.surface) < 4.5 || contrast(accent, UNIFIED_PALETTE.primarySoft) < 4.5) {
    return UNIFIED_PALETTE
  }
  return { ...UNIFIED_PALETTE, primary: accent }
}

export function themeStyle(theme: ThemePackage | undefined, dark: boolean): CSSProperties {
  const palette = dark ? projectPalette(theme) : LIGHT_PALETTE
  const primaryHover = dark ? palette.primary : '#2b2f36'
  const shadowPanel = dark ? '0 1px 2px rgba(0, 0, 0, .3), 0 10px 30px rgba(0, 0, 0, .25)' : '0 1px 2px rgba(15, 17, 21, .06), 0 10px 30px rgba(15, 17, 21, .08)'
  const shadowProminent = dark ? '0 18px 50px rgba(0, 0, 0, .45)' : '0 18px 50px rgba(15, 17, 21, .16)'
  const values: Record<string, string> = {
    '--sw-background': palette.background,
    '--sw-surface': palette.surface,
    '--sw-muted-surface': palette.mutedSurface,
    '--sw-foreground': palette.foreground,
    '--sw-foreground-muted': palette.foregroundMuted,
    '--sw-border': palette.border,
    '--sw-primary': palette.primary,
    '--sw-primary-soft': palette.primarySoft,
    '--sw-success': palette.success,
    '--sw-warning': palette.warning,
    '--sw-error': palette.error,
    '--dsw-font-family': '"Inter", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    '--dsw-radius-sm': '8px',
    '--dsw-radius-md': '10px',
    '--dsw-radius-lg': '14px',
    '--dsw-radius-xl': '18px',
    '--dsw-elevation-panel': shadowPanel,
    '--dsw-elevation-prominent': shadowProminent,
    '--dsw-alias-bg-base': palette.background,
    '--dsw-alias-bg-layer-1': palette.background,
    '--dsw-alias-bg-layer-2': palette.mutedSurface,
    '--dsw-alias-bg-layer-3': palette.mutedSurface,
    '--dsw-alias-card-fill': palette.surface,
    '--dsw-alias-card-fill-hover': palette.mutedSurface,
    '--dsw-alias-settings-card-fill': palette.surface,
    '--dsw-alias-label-primary': palette.foreground,
    '--dsw-alias-label-secondary': palette.foregroundMuted,
    '--dsw-alias-label-tertiary': palette.foregroundMuted,
    '--dsw-alias-label-caption': palette.foregroundMuted,
    '--dsw-alias-label-primary-foreground': palette.surface,
    '--dsw-alias-link': palette.primary,
    '--dsw-alias-state-business-primary': palette.primary,
    '--dsw-alias-state-success-primary': palette.success,
    '--dsw-alias-state-warn-primary': palette.warning,
    '--dsw-alias-state-error-primary': palette.error,
    '--dsw-alias-border-l1': palette.border,
    '--dsw-alias-border-l2': palette.border,
    '--dsw-alias-border-l3': palette.border,
    '--dsw-alias-border-l4': palette.border,
    '--dsw-alias-button-primary-fill': palette.primary,
    '--dsw-alias-button-primary-hover': primaryHover,
    '--dsw-alias-button-primary-dimmed': palette.primarySoft,
    '--dsw-alias-interactive-bg-hover': palette.primarySoft,
    '--dsw-alias-interactive-bg-hover-solid': palette.mutedSurface,
  }
  return { ...values, colorScheme: luminance(palette.background) < 0.4 ? 'dark' : 'light' }
}
