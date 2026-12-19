/**
 * Keymap matching for the Blender-style UI.
 *
 * A keymap is a list of bindings, each with a chord (modifiers + key), a
 * context scope, and an operator id. Matching returns the highest-priority
 * binding inside the active context stack, so a focused editor's binding wins
 * over a screen-wide one.
 */

/** Modifier state of a keyboard event, normalized. */
export interface KeyModifiers {
  readonly ctrl?: boolean
  readonly shift?: boolean
  readonly alt?: boolean
  readonly meta?: boolean
}

/** One chord: a key plus its modifiers. Modifiers are exact unless left undefined. */
export interface KeyChord extends KeyModifiers {
  readonly key: string
}

/** A keymap binding. `when` lists context scopes; the first matching one sets its priority. */
export interface KeyBinding {
  readonly id: string
  readonly chord: KeyChord
  readonly operator: string
  readonly when?: readonly string[]
  readonly label?: string
}

/** Context stack, innermost last (e.g. ['screen:stage', 'area:view3d']). */
export type ContextStack = readonly string[]

/** Normalize a `KeyboardEvent.key` for comparison. */
export function normalizeKey(key: string): string {
  if (key.length === 1) return key.toLowerCase()
  return key
}

function modifiersMatch(chord: KeyChord, event: KeyModifiers): boolean {
  return (chord.ctrl ?? false) === (event.ctrl ?? false)
    && (chord.shift ?? false) === (event.shift ?? false)
    && (chord.alt ?? false) === (event.alt ?? false)
    && (chord.meta ?? false) === (event.meta ?? false)
}

/** Human-readable chord text, e.g. `Ctrl+Shift+K`. */
export function formatChord(chord: KeyChord): string {
  const parts: string[] = []
  if (chord.ctrl) parts.push('Ctrl')
  if (chord.shift) parts.push('Shift')
  if (chord.alt) parts.push('Alt')
  if (chord.meta) parts.push('Meta')
  const key = chord.key.length === 1 ? chord.key.toUpperCase() : chord.key
  parts.push(key === ' ' ? 'Space' : key)
  return parts.join('+')
}

/**
 * Priority of a binding in the given context stack: the index of its deepest
 * matching scope, or -1 when it applies nowhere. A binding without `when`
 * applies everywhere at priority 0.
 */
export function bindingPriority(binding: KeyBinding, contexts: ContextStack): number {
  if (!binding.when || binding.when.length === 0) return 0
  let best = -1
  for (const scope of binding.when) {
    const index = contexts.lastIndexOf(scope)
    if (index > best) best = index
  }
  return best
}

/** The winning binding for an event, or undefined. Ties keep the earlier binding. */
export function matchKey(
  bindings: readonly KeyBinding[],
  event: KeyChord,
  contexts: ContextStack,
): KeyBinding | undefined {
  let winner: KeyBinding | undefined
  let winnerPriority = -1
  for (const binding of bindings) {
    if (binding.chord.key !== event.key) continue
    if (!modifiersMatch(binding.chord, event)) continue
    const priority = bindingPriority(binding, contexts)
    if (priority < 0 || priority <= winnerPriority) continue
    winner = binding
    winnerPriority = priority
  }
  return winner
}

/** Add a binding, replacing an existing one with the same id. */
export function upsertBinding(bindings: readonly KeyBinding[], binding: KeyBinding): KeyBinding[] {
  const index = bindings.findIndex(item => item.id === binding.id)
  if (index < 0) return [...bindings, binding]
  const next = bindings.slice()
  next[index] = binding
  return next
}

/** Bindings that can fire in the given context stack, deepest scope first. */
export function activeBindings(bindings: readonly KeyBinding[], contexts: ContextStack): KeyBinding[] {
  return bindings
    .map(binding => ({ binding, priority: bindingPriority(binding, contexts) }))
    .filter(entry => entry.priority >= 0)
    .sort((a, b) => b.priority - a.priority)
    .map(entry => entry.binding)
}

/** Shortcut hint for an operator, if any binding invokes it. */
export function shortcutOf(bindings: readonly KeyBinding[], operator: string): string | undefined {
  const binding = bindings.find(item => item.operator === operator)
  return binding ? formatChord(binding.chord) : undefined
}
