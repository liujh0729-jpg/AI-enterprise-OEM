/**
 * Small pure helpers shared by the blender-ui components.
 */

/** Join truthy class names, keeping the CSS-module mapping in one place. */
export function cx(map: Record<string, string>, ...names: readonly (string | false | null | undefined)[]): string {
  return names.map(name => (name ? map[name] ?? '' : '')).filter(Boolean).join(' ')
}

/** Clamp a number into [min, max]; NaN falls back to min. */
export function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min
  return Math.min(max, Math.max(min, value))
}

/** Round to a step multiple and trim floating-point noise. */
export function snap(value: number, step: number): number {
  if (!Number.isFinite(step) || step <= 0) return value
  const snapped = Math.round(value / step) * step
  // Remove 0.1 + 0.2 style tails without assuming a fixed precision.
  return Number(snapped.toPrecision(12))
}

/** Format a number for a drag field: at most `decimals` places, no trailing zeros. */
export function formatNumber(value: number, decimals = 3): string {
  if (!Number.isFinite(value)) return '0'
  return String(Number(value.toFixed(decimals)))
}

/** `#rrggbb` (or `#rgb`) to an `{r, g, b}` triple of 0-255 values; null when invalid. */
export function parseHexColor(hex: string): { r: number; g: number; b: number } | null {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())
  if (!match) return null
  let digits = match[1] as string
  if (digits.length === 3) digits = digits.split('').map(char => char + char).join('')
  return {
    r: Number.parseInt(digits.slice(0, 2), 16),
    g: Number.parseInt(digits.slice(2, 4), 16),
    b: Number.parseInt(digits.slice(4, 6), 16),
  }
}

/** Normalize any hex spelling to lowercase `#rrggbb`, or null when invalid. */
export function normalizeHexColor(hex: string): string | null {
  const parsed = parseHexColor(hex)
  if (!parsed) return null
  const hex2 = (value: number): string => value.toString(16).padStart(2, '0')
  return `#${hex2(parsed.r)}${hex2(parsed.g)}${hex2(parsed.b)}`
}

/** Recursively expand/collapse a tree: ids of every node and its descendants. */
export function descendantIds(
  nodes: readonly { id: string; children?: readonly unknown[] }[],
): string[] {
  const ids: string[] = []
  const walk = (list: readonly { id: string; children?: readonly unknown[] }[]): void => {
    for (const node of list) {
      ids.push(node.id)
      if (node.children) walk(node.children as readonly { id: string; children?: readonly unknown[] }[])
    }
  }
  walk(nodes)
  return ids
}
