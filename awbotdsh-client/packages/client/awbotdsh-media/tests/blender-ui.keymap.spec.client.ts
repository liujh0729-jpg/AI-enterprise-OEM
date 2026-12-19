/**
 * Keymap matching: chord normalization, context priority, and hints.
 */
import { describe, expect, it } from 'vitest'
import {
  activeBindings,
  bindingPriority,
  formatChord,
  matchKey,
  normalizeKey,
  shortcutOf,
  upsertBinding,
  type KeyBinding,
} from '../src/client/blender-ui/keymap.ts'

const bindings: KeyBinding[] = [
  { id: 'global.undo', chord: { key: 'z', ctrl: true }, operator: 'undo', when: ['screen'] },
  { id: 'area.delete', chord: { key: 'Delete' }, operator: 'delete', when: ['area:outliner'] },
  { id: 'screen.delete', chord: { key: 'Delete' }, operator: 'delete-all', when: ['screen'] },
  { id: 'plain.f3', chord: { key: 'F3' }, operator: 'search' },
]

describe('keymap', () => {
  it('normalizes single characters but keeps named keys', () => {
    expect(normalizeKey('A')).toBe('a')
    expect(normalizeKey('ArrowUp')).toBe('ArrowUp')
  })

  it('formats chords with modifiers in a stable order', () => {
    expect(formatChord({ key: 'k', ctrl: true, shift: true })).toBe('Ctrl+Shift+K')
    expect(formatChord({ key: ' ' })).toBe('Space')
  })

  it('requires exact modifier state', () => {
    expect(matchKey(bindings, { key: 'z', ctrl: true }, ['screen'])?.operator).toBe('undo')
    expect(matchKey(bindings, { key: 'z', ctrl: true }, [])).toBeUndefined()
    expect(matchKey(bindings, { key: 'z' }, ['screen'])).toBeUndefined()
    expect(matchKey(bindings, { key: 'z', ctrl: true, shift: true }, ['screen'])).toBeUndefined()
  })

  it('prefers the binding in the deepest context', () => {
    expect(matchKey(bindings, { key: 'Delete' }, ['screen'])?.operator).toBe('delete-all')
    expect(matchKey(bindings, { key: 'Delete' }, ['screen', 'area:outliner'])?.operator).toBe('delete')
    expect(matchKey(bindings, { key: 'Delete' }, [])).toBeUndefined()
  })

  it('scores binding priority by deepest matching scope', () => {
    expect(bindingPriority(bindings[0]!, ['screen', 'area:outliner'])).toBe(0)
    expect(bindingPriority(bindings[1]!, ['screen', 'area:outliner'])).toBe(1)
    expect(bindingPriority(bindings[1]!, ['screen'])).toBe(-1)
    expect(bindingPriority(bindings[3]!, [])).toBe(0)
  })

  it('orders active bindings deepest first and drops inactive ones', () => {
    const active = activeBindings(bindings, ['screen', 'area:outliner']).map(item => item.id)
    expect(active[0]).toBe('area.delete')
    expect(active).toHaveLength(4)
    expect(activeBindings(bindings, ['area:outliner']).map(item => item.id)).toEqual(['area.delete', 'plain.f3'])
  })

  it('upserts by id and reports shortcut hints', () => {
    const updated = upsertBinding(bindings, { id: 'global.undo', chord: { key: 'z', ctrl: true, shift: true }, operator: 'redo' })
    expect(updated).toHaveLength(bindings.length)
    expect(shortcutOf(updated, 'redo')).toBe('Ctrl+Shift+Z')
    expect(shortcutOf(updated, 'missing')).toBeUndefined()
  })
})
