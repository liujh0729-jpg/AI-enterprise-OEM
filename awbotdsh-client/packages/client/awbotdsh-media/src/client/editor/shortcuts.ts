/**
 * Keyboard reference shown by the editor's shortcut panel.
 *
 * The tool letter map lives here so the global key handler and the help panel
 * read one list; a key can never switch one tool while the panel advertises
 * another, and adding a hint cannot add a second binding.
 */

import type { ToolId } from './types.js'

/** Single-letter tool shortcuts, in the order the help panel lists them. */
export const TOOL_SHORTCUTS: Readonly<Record<string, ToolId>> = {
  v: 'move',
  m: 'marquee',
  l: 'lasso',
  w: 'wand',
  c: 'crop',
  b: 'brush',
  e: 'eraser',
  s: 'clone',
  g: 'gradient',
  u: 'shape',
  t: 'text',
  i: 'eyedropper',
  h: 'hand',
  z: 'zoom',
  j: 'heal',
  p: 'pen',
}

/** 工具栏标签表；调用方可以只提供部分工具，缺失的键回落到工具 id。 */
export type ToolLabels = Readonly<Partial<Record<ToolId, { readonly zh: string; readonly en: string }>>>

/** One row of the shortcut panel. `keys` is display text, not a parsed binding. */
export interface ShortcutItem {
  readonly keys: string
  readonly zh: string
  readonly en: string
}

export interface ShortcutSection {
  readonly id: string
  readonly zh: string
  readonly en: string
  readonly items: readonly ShortcutItem[]
}

/**
 * Tool rows derived from {@link TOOL_SHORTCUTS} and the editor's own labels.
 * @param labels - the localized tool names the toolbar already shows.
 */
export function toolShortcutItems(labels: ToolLabels): ShortcutItem[] {
  return Object.entries(TOOL_SHORTCUTS).map(([key, tool]) => ({
    keys: key.toUpperCase(),
    zh: labels[tool]?.zh ?? tool,
    en: labels[tool]?.en ?? tool,
  }))
}

/**
 * Non-tool bindings, each one present in the editor's single window-level
 * key handler (or its menu, where the menu is the only entry point).
 */
export const SHORTCUT_SECTIONS: readonly ShortcutSection[] = [
  {
    id: 'file',
    zh: '文件与保存',
    en: 'File and saving',
    items: [
      { keys: 'Mod+O', zh: '打开图片 / PSD', en: 'Open image / PSD' },
      { keys: 'Mod+Shift+O', zh: '打开项目文件', en: 'Open project file' },
      { keys: 'Mod+Shift+S', zh: '保存项目', en: 'Save project' },
      { keys: 'Mod+S', zh: '快速导出 PNG', en: 'Quick export PNG' },
      { keys: 'Mod+F', zh: '命令面板', en: 'Command palette' },
      { keys: 'Mod+I', zh: '打开 AI 图像工具', en: 'Open AI image tools' },
      { keys: 'Mod+Shift+I', zh: 'AI 文生图', en: 'AI text to image' },
      { keys: '?', zh: '键盘快捷键', en: 'Keyboard shortcuts' },
      { keys: 'Esc', zh: '取消当前操作 / 关闭浮层', en: 'Cancel or close an overlay' },
    ],
  },
  {
    id: 'view',
    zh: '视图与缩放',
    en: 'View and zoom',
    items: [
      { keys: 'Mod++', zh: '放大', en: 'Zoom in' },
      { keys: 'Mod+-', zh: '缩小', en: 'Zoom out' },
      { keys: 'Mod+R', zh: '显示 / 隐藏标尺', en: 'Toggle rulers' },
      { keys: 'F', zh: '专注画布（隐藏界面）', en: 'Focus canvas (hide chrome)' },
      { keys: 'Space', zh: '临时抓手', en: 'Temporary hand tool' },
      { keys: '滚轮', zh: '以光标为中心缩放', en: 'Zoom around the cursor' },
    ],
  },
  {
    id: 'edit',
    zh: '编辑与选区',
    en: 'Edit and selection',
    items: [
      { keys: 'Mod+Z', zh: '撤销', en: 'Undo' },
      { keys: 'Mod+Shift+Z', zh: '重做', en: 'Redo' },
      { keys: 'Mod+A', zh: '全选', en: 'Select all' },
      { keys: 'Mod+D', zh: '取消选择', en: 'Deselect' },
      { keys: 'Shift / Alt', zh: '选区加选 / 减选', en: 'Add / subtract from selection' },
      { keys: 'Delete', zh: '删除当前图层', en: 'Delete the active layer' },
    ],
  },
  {
    id: 'layers',
    zh: '图层',
    en: 'Layers',
    items: [
      { keys: 'Mod+J', zh: '复制图层', en: 'Duplicate layer' },
      { keys: 'Mod+C', zh: '拷贝图层', en: 'Copy layer' },
      { keys: 'Mod+V', zh: '粘贴图层', en: 'Paste layer' },
      { keys: 'Mod+E', zh: '向下合并', en: 'Merge down' },
      { keys: 'Mod+Shift+E', zh: '合并可见图层', en: 'Merge visible' },
    ],
  },
]

/** Every binding the panel advertises, for duplicate checks. */
export function advertisedKeys(): string[] {
  return [
    ...Object.keys(TOOL_SHORTCUTS),
    ...SHORTCUT_SECTIONS.flatMap(section => section.items.map(item => item.keys)),
  ]
}
