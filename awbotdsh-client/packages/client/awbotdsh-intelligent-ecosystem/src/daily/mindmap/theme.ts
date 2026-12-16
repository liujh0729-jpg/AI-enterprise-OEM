/**
 * 内置主题：只定义颜色与字体，不包含任何 XMind 资产。
 * 导入的 XMind 主题在适配层做近似映射，不进入这里。
 */
import type { MindMapTheme } from './types.ts'

export interface RenderTheme {
  id: MindMapTheme
  background: string
  panel: string
  text: string
  muted: string
  line: string
  rootFill: string
  rootText: string
  nodeFill: string
  nodeStroke: string
  palette: string[]
  fontFamily: string
}

const FONT = 'system-ui, "Microsoft YaHei", "Noto Sans SC", "PingFang SC", sans-serif'

const THEMES: Record<MindMapTheme, RenderTheme> = {
  dawn: {
    id: 'dawn',
    background: '#ffffff',
    panel: '#f7f8fa',
    text: '#1f2329',
    muted: '#8a919e',
    line: '#c9ced8',
    rootFill: '#2f6fed',
    rootText: '#ffffff',
    nodeFill: '#f2f5fb',
    nodeStroke: '#dce3f2',
    palette: ['#ff6b6b', '#ff9f69', '#4fb286', '#3fa9c9', '#6f8ef2', '#b07be0'],
    fontFamily: FONT,
  },
  classic: {
    id: 'classic',
    background: '#ffffff',
    panel: '#faf8f4',
    text: '#2b2b2b',
    muted: '#8c8578',
    line: '#cfc7b8',
    rootFill: '#3c3c3c',
    rootText: '#ffffff',
    nodeFill: '#f6f1e8',
    nodeStroke: '#e4d9c7',
    palette: ['#b5651d', '#6b8e23', '#4682b4', '#8b5a9e', '#c0392b', '#2e8b57'],
    fontFamily: FONT,
  },
  forest: {
    id: 'forest',
    background: '#fbfdf9',
    panel: '#f2f7ee',
    text: '#1f2a1c',
    muted: '#7e8c77',
    line: '#c8d5c1',
    rootFill: '#2f7d4f',
    rootText: '#ffffff',
    nodeFill: '#eef6ea',
    nodeStroke: '#d3e3cc',
    palette: ['#2f7d4f', '#7aa63b', '#3f8f7a', '#a3b545', '#558b2f', '#8bc34a'],
    fontFamily: FONT,
  },
  ocean: {
    id: 'ocean',
    background: '#f8fbfe',
    panel: '#eef5fb',
    text: '#17232e',
    muted: '#7b8b9a',
    line: '#c4d4e2',
    rootFill: '#0f6b8f',
    rootText: '#ffffff',
    nodeFill: '#eaf4fa',
    nodeStroke: '#cfe2ee',
    palette: ['#0f6b8f', '#2e93b5', '#46b3a9', '#3f7fbf', '#6aa7d8', '#7fc8c0'],
    fontFamily: FONT,
  },
  mono: {
    id: 'mono',
    background: '#ffffff',
    panel: '#f6f6f6',
    text: '#202020',
    muted: '#8c8c8c',
    line: '#cfcfcf',
    rootFill: '#333333',
    rootText: '#ffffff',
    nodeFill: '#f1f1f1',
    nodeStroke: '#d8d8d8',
    palette: ['#4a4a4a', '#6a6a6a', '#8a8a8a', '#a5a5a5', '#bfbfbf', '#d5d5d5'],
    fontFamily: FONT,
  },
  dark: {
    id: 'dark',
    background: '#16181d',
    panel: '#1d2027',
    text: '#e7e9ee',
    muted: '#9aa1ad',
    line: '#3a3f4a',
    rootFill: '#5b8def',
    rootText: '#ffffff',
    nodeFill: '#232833',
    nodeStroke: '#333a47',
    palette: ['#ff7a7a', '#ffb36b', '#5fd1a0', '#62c8e8', '#8d9cf5', '#c58cf0'],
    fontFamily: FONT,
  },
}

/**
 * 选择器预览用的最小色表：id -> 背景 / 根节点 / 普通节点 / 文字 / 调色板。
 *
 * 面板（`panel/daily-views.ts`）是独立浏览器脚本，拿不到本模块，所以那里有一份镜像
 * `MAP_THEME_SWATCHES`；`tests/panel-canvas-e2e.host.spec.ts` 会比对两份表。改这里时必须
 * 同步改面板里的镜像，否则测试失败。
 */
export interface ThemeSwatch {
  background: string
  rootFill: string
  nodeFill: string
  text: string
  palette: readonly string[]
}

export const THEME_SWATCHES: Record<MindMapTheme, ThemeSwatch> = Object.fromEntries(
  (Object.keys(THEMES) as MindMapTheme[]).map((id) => {
    const theme = THEMES[id]
    return [id, {
      background: theme.background,
      rootFill: theme.rootFill,
      nodeFill: theme.nodeFill,
      text: theme.text,
      palette: theme.palette,
    }]
  }),
) as unknown as Record<MindMapTheme, ThemeSwatch>

export function themeOf(value: string | undefined): RenderTheme {
  const theme = value === undefined ? undefined : THEMES[(value as MindMapTheme)]
  return theme ?? THEMES.dawn
}

export function paletteColor(theme: RenderTheme, index: number): string {
  return theme.palette[((index % theme.palette.length) + theme.palette.length) % theme.palette.length] as string
}
