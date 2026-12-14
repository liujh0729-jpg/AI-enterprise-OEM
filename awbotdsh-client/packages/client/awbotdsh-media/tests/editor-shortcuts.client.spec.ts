import { describe, expect, it } from 'vitest'
import {
  SHORTCUT_SECTIONS,
  TOOL_SHORTCUTS,
  advertisedKeys,
  toolShortcutItems,
} from '../src/client/editor/shortcuts.ts'
import { TOOL_IDS, type ToolId } from '../src/client/editor/types.ts'

const LABELS = Object.fromEntries(
  TOOL_IDS.map(id => [id, { zh: `工具-${id}`, en: `Tool ${id}` }]),
) as Record<ToolId, { zh: string; en: string }>

describe('editor shortcut reference', () => {
  it('maps every letter to a real tool with no duplicate key', () => {
    for (const tool of Object.values(TOOL_SHORTCUTS)) expect(TOOL_IDS).toContain(tool)
    for (const key of Object.keys(TOOL_SHORTCUTS)) expect(key).toMatch(/^[a-z]$/)
    expect(new Set(Object.keys(TOOL_SHORTCUTS)).size).toBe(Object.keys(TOOL_SHORTCUTS).length)
    // The panel and the key handler read the same map, so it must not be empty.
    expect(Object.keys(TOOL_SHORTCUTS).length).toBeGreaterThan(10)
  })

  it('derives tool rows from the shared map and the toolbar labels', () => {
    const items = toolShortcutItems(LABELS)
    expect(items).toHaveLength(Object.keys(TOOL_SHORTCUTS).length)
    const move = items.find(item => item.keys === 'V')
    expect(move).toEqual({ keys: 'V', zh: '工具-move', en: 'Tool move' })
    expect(items[0]?.keys).toBe('V')
  })

  it('lists the actions the editor actually binds', () => {
    const keys = advertisedKeys()
    for (const expected of ['Mod+S', 'Mod+Shift+S', 'Mod+Z', 'Mod+Shift+Z', 'Mod+E', 'Mod+Shift+E', '?', 'Esc']) {
      expect(keys).toContain(expected)
    }
    expect(SHORTCUT_SECTIONS.map(section => section.id)).toEqual(['file', 'view', 'edit', 'layers'])
    for (const section of SHORTCUT_SECTIONS) expect(section.items.length).toBeGreaterThan(0)
  })

  it('advertises each action once', () => {
    const actions = SHORTCUT_SECTIONS.flatMap(section => section.items.map(item => item.keys))
    expect(new Set(actions).size).toBe(actions.length)
  })
})
