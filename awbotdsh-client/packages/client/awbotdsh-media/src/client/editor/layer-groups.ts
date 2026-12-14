/**
 * Dependency-free, DOM-free tree helpers for layer groups in the image
 * editor. Groups form a forest through `parentId`; every function reads the
 * input array without mutating it and never touches a canvas or the DOM.
 *
 * Ids are expected to be unique; when they are not, lookups see the last node
 * with that id and a move reparents every node carrying it. A `parentId` that names no group is a broken chain: an
 * orphan renders as a root, while depth, visibility, and opacity across that
 * chain resolve to their "missing" value. A cycle never loops: lookups return
 * their "missing" value and flattening emits each node at most once.
 */

/** One group in the layer tree. `opacity` is a percentage (0..100). */
export interface GroupNode {
  id: string
  name: string
  parentId: string | null
  visible: boolean
  opacity: number
  expanded: boolean
  /** Canvas globalCompositeOperation; defaults to source-over when absent. */
  blendMode?: string
}

function indexById(groups: GroupNode[]): Map<string, GroupNode> {
  return new Map(groups.map(group => [group.id, group] as const))
}

function childrenIndex(groups: GroupNode[]): Map<string, GroupNode[]> {
  const children = new Map<string, GroupNode[]>()
  for (const group of groups) {
    if (group.parentId === null) continue
    const siblings = children.get(group.parentId)
    if (siblings === undefined) children.set(group.parentId, [group])
    else siblings.push(group)
  }
  return children
}

/** Opacity percentage as a 0..1 factor, clamped to the valid range. */
function opacityFactor(opacity: number): number {
  return Math.min(1, Math.max(0, opacity / 100))
}

/**
 * Direct children of `parentId` in input order. Pass null for the roots.
 * The returned array is new; its entries are the input nodes themselves, not
 * copies, and a missing parent yields an empty array.
 */
export function groupChildren(groups: GroupNode[], parentId: string | null): GroupNode[] {
  return groups.filter(group => group.parentId === parentId)
}

/**
 * Number of `parentId` hops up to a root, so a root group is 0. Returns -1
 * for a missing id, a broken ancestor chain (dangling parent), or a cycle.
 */
export function groupDepth(groups: GroupNode[], id: string): number {
  const byId = indexById(groups)
  const seen = new Set<string>()
  let current = id
  let depth = 0
  for (;;) {
    if (seen.has(current)) return -1
    seen.add(current)
    const node = byId.get(current)
    if (node === undefined) return -1
    if (node.parentId === null) return depth
    depth += 1
    current = node.parentId
  }
}

/**
 * Ids below `id` in depth-first pre-order, excluding the group itself and
 * visiting siblings in input order. A missing id or a cycle yields only what
 * is reachable exactly once; a self-parenting group yields an empty array.
 */
export function descendantGroupIds(groups: GroupNode[], id: string): string[] {
  const byId = indexById(groups)
  if (!byId.has(id)) return []
  const children = childrenIndex(groups)
  const seen = new Set<string>([id])
  const order: string[] = []
  const visit = (parentId: string): void => {
    for (const child of children.get(parentId) ?? []) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      order.push(child.id)
      visit(child.id)
    }
  }
  visit(id)
  return order
}

/**
 * Rows to render in a layers panel: depth-first order with every descendant
 * of a collapsed group omitted. A group itself stays visible even when
 * collapsed; ancestors that are missing or cyclic hide the row.
 */
export function visibleGroupRows(groups: GroupNode[]): GroupNode[] {
  const byId = indexById(groups)
  return flattenGroups(groups).filter((group) => {
    const seen = new Set<string>()
    let parentId = group.parentId
    while (parentId !== null) {
      if (seen.has(parentId)) return false
      seen.add(parentId)
      const parent = byId.get(parentId)
      if (parent === undefined || !parent.expanded) return false
      parentId = parent.parentId
    }
    return true
  })
}

/**
 * Whether `id` can be reparented to `newParentId` (null = root without
 * cycling or orphaning the subtree). False when `id` is missing, when
 * `newParentId` names the group itself or one of its descendants, and when
 * `newParentId` names no group. A no-op move to the current parent is valid.
 */
export function canMoveGroup(groups: GroupNode[], id: string, newParentId: string | null): boolean {
  const byId = indexById(groups)
  if (!byId.has(id)) return false
  if (newParentId === null) return true
  if (newParentId === id || !byId.has(newParentId)) return false
  return !descendantGroupIds(groups, id).includes(newParentId)
}

/**
 * Reparents `id` to `newParentId`, returning a new array in the input order.
 * Unchanged nodes are shared by reference and the moved node is replaced by a
 * shallow copy; the input is never mutated. An invalid or cycle-creating move
 * returns a new array with the same nodes.
 */
export function moveGroup(groups: GroupNode[], id: string, newParentId: string | null): GroupNode[] {
  if (!canMoveGroup(groups, id, newParentId)) return groups.slice()
  return groups.map(group => (group.id === id ? { ...group, parentId: newParentId } : group))
}

/**
 * Render order: depth-first, each parent immediately followed by its children
 * and siblings in input order. Orphans (dangling `parentId`) join the roots in
 * input order; groups reachable only through a cycle follow afterwards. Each
 * node appears at most once, and the entries are the input nodes themselves.
 */
export function flattenGroups(groups: GroupNode[]): GroupNode[] {
  const byId = indexById(groups)
  const children = childrenIndex(groups)
  const visited = new Set<string>()
  const ordered: GroupNode[] = []
  const visit = (group: GroupNode): void => {
    if (visited.has(group.id)) return
    visited.add(group.id)
    ordered.push(group)
    for (const child of children.get(group.id) ?? []) visit(child)
  }
  for (const group of groups) {
    if (group.parentId === null || !byId.has(group.parentId)) visit(group)
  }
  for (const group of groups) visit(group)
  return ordered
}

/**
 * Whether the group and all its ancestors are visible. A missing id, a broken
 * ancestor chain, or a cycle is false; the group's own flag counts.
 */
export function effectiveGroupVisibility(groups: GroupNode[], id: string): boolean {
  const byId = indexById(groups)
  const seen = new Set<string>()
  let current: string | null = id
  while (current !== null) {
    if (seen.has(current)) return false
    seen.add(current)
    const node = byId.get(current)
    if (node === undefined || !node.visible) return false
    current = node.parentId
  }
  return true
}

/**
 * Product of the group's and its ancestors' `opacity / 100`, clamped to
 * 0..1. Each percentage is clamped to 0..100 before multiplying. A missing
 * id, a broken ancestor chain, or a cycle is 0.
 */
export function effectiveGroupOpacity(groups: GroupNode[], id: string): number {
  const byId = indexById(groups)
  const seen = new Set<string>()
  let current: string | null = id
  let product = 1
  while (current !== null) {
    if (seen.has(current)) return 0
    seen.add(current)
    const node = byId.get(current)
    if (node === undefined) return 0
    product *= opacityFactor(node.opacity)
    current = node.parentId
  }
  return Math.min(1, Math.max(0, product))
}
