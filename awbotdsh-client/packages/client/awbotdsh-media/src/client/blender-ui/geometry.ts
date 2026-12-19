/**
 * Area geometry for the Blender-style screen model.
 *
 * A screen is a tree: leaves are areas, split nodes arrange their children
 * horizontally (side by side) or vertically (stacked) with relative sizes.
 * Everything here is pure; the AreaSplit component owns only the drag state
 * and reports a new tree through `onChange`.
 */

/** A rectangle in container pixels. */
export interface AreaRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** A leaf: one editor area. */
export interface AreaLeaf {
  readonly kind: 'area'
  readonly id: string
}

/** Split direction: horizontal puts children side by side, vertical stacks them. */
export type AreaOrientation = 'horizontal' | 'vertical'

/** An internal node with one relative size per child. */
export interface AreaSplit {
  readonly kind: 'split'
  readonly id: string
  readonly orientation: AreaOrientation
  readonly children: readonly AreaNode[]
  readonly sizes: readonly number[]
}

export type AreaNode = AreaLeaf | AreaSplit

/** One laid-out area: the leaf id plus where it lands inside the container. */
export interface AreaPlacement {
  readonly id: string
  readonly rect: AreaRect
}

/** Smallest weight a child may keep when a separator is dragged. */
export const MIN_AREA_SIZE = 0.25

export function createAreaLeaf(id: string): AreaLeaf {
  return { kind: 'area', id }
}

export function isAreaSplit(node: AreaNode): node is AreaSplit {
  return node.kind === 'split'
}

/** Depth-first leaf ids in layout order. */
export function collectAreaIds(node: AreaNode): string[] {
  if (!isAreaSplit(node)) return [node.id]
  return node.children.flatMap(child => collectAreaIds(child))
}

export function findArea(node: AreaNode, id: string): AreaLeaf | undefined {
  if (!isAreaSplit(node)) return node.id === id ? node : undefined
  for (const child of node.children) {
    const found = findArea(child, id)
    if (found) return found
  }
  return undefined
}

export function findSplit(node: AreaNode, id: string): AreaSplit | undefined {
  if (!isAreaSplit(node)) return undefined
  if (node.id === id) return node
  for (const child of node.children) {
    const found = findSplit(child, id)
    if (found) return found
  }
  return undefined
}

/** Replace one node by id, rebuilding only the path to it. */
function replaceNode(node: AreaNode, id: string, replacement: AreaNode): AreaNode {
  if (node.id === id) return replacement
  if (!isAreaSplit(node)) return node
  const children = node.children.map(child => replaceNode(child, id, replacement))
  const changed = children.some((child, index) => child !== node.children[index])
  return changed ? { ...node, children } : node
}

/**
 * Split a leaf in two. The original leaf keeps its id; the new area gets
 * `newAreaId`. Returns the same tree when the target is missing or the new id
 * already exists.
 */
export function splitArea(
  node: AreaNode,
  areaId: string,
  orientation: AreaOrientation,
  splitId: string,
  newAreaId: string,
): AreaNode {
  if (!findArea(node, areaId) || findArea(node, newAreaId)) return node
  const replacement: AreaSplit = {
    kind: 'split',
    id: splitId,
    orientation,
    children: [createAreaLeaf(areaId), createAreaLeaf(newAreaId)],
    sizes: [1, 1],
  }
  return replaceNode(node, areaId, replacement)
}

/**
 * Remove a leaf and collapse splits that fall back to a single child.
 * Returns null when the whole screen is gone.
 */
export function removeArea(node: AreaNode, areaId: string): AreaNode | null {
  if (!findArea(node, areaId)) return node
  const remove = (current: AreaNode): AreaNode | null => {
    if (!isAreaSplit(current)) return current.id === areaId ? null : current
    const children: AreaNode[] = []
    const sizes: number[] = []
    current.children.forEach((child, index) => {
      const next = remove(child)
      if (next !== null) {
        children.push(next)
        sizes.push(current.sizes[index] ?? 1)
      }
    })
    if (children.length === 0) return null
    if (children.length === 1) return children[0] as AreaNode
    return { ...current, children, sizes }
  }
  return remove(node)
}

/** Clamp every weight to at least `minSize`, keeping the relative order. */
export function normalizeSizes(sizes: readonly number[], minSize = MIN_AREA_SIZE): number[] {
  return sizes.map(size => (Number.isFinite(size) ? Math.max(minSize, size) : minSize))
}

/**
 * Move a separator by `delta` weight units: the child before it grows and the
 * one after it shrinks (or the reverse for a negative delta), both clamped.
 * Returns the same tree when the split or index is invalid.
 */
export function resizeSplit(node: AreaNode, splitId: string, index: number, delta: number): AreaNode {
  const split = findSplit(node, splitId)
  if (!split || index < 0 || index >= split.children.length - 1) return node
  const sizes = normalizeSizes(split.sizes)
  const before = sizes[index] ?? 1
  const after = sizes[index + 1] ?? 1
  const applied = Math.max(-(before - MIN_AREA_SIZE), Math.min(after - MIN_AREA_SIZE, delta))
  if (applied === 0) return node
  sizes[index] = before + applied
  sizes[index + 1] = after - applied
  return replaceNode(node, splitId, { ...split, sizes })
}

/** Lay the tree out over a container rect, distributing each split's extent by weight. */
export function areaRects(node: AreaNode, rect: AreaRect = { x: 0, y: 0, width: 1, height: 1 }): AreaPlacement[] {
  if (!isAreaSplit(node)) return [{ id: node.id, rect }]
  const sizes = normalizeSizes(node.sizes.length === node.children.length ? node.sizes : node.children.map(() => 1))
  const total = sizes.reduce((sum, size) => sum + size, 0) || 1
  const along = node.orientation === 'horizontal' ? rect.width : rect.height
  const placements: AreaPlacement[] = []
  let offset = 0
  node.children.forEach((child, index) => {
    const extent = (along * (sizes[index] ?? 1)) / total
    const childRect: AreaRect = node.orientation === 'horizontal'
      ? { x: rect.x + offset, y: rect.y, width: extent, height: rect.height }
      : { x: rect.x, y: rect.y + offset, width: rect.width, height: extent }
    placements.push(...areaRects(child, childRect))
    offset += extent
  })
  return placements
}

/** Convert a pointer delta in pixels into the weight delta a split understands. */
export function pixelsToWeight(deltaPx: number, split: AreaSplit, containerExtent: number): number {
  const total = split.sizes.reduce((sum, size) => sum + size, 0) || 1
  if (containerExtent <= 0) return 0
  return (deltaPx / containerExtent) * total
}
