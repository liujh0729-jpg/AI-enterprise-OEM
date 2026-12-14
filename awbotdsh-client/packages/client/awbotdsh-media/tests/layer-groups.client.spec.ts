import { describe, expect, it } from 'vitest'
import {
  canMoveGroup,
  descendantGroupIds,
  effectiveGroupOpacity,
  effectiveGroupVisibility,
  flattenGroups,
  groupChildren,
  groupDepth,
  moveGroup,
  visibleGroupRows,
  type GroupNode,
} from '../src/client/editor/layer-groups.ts'

function group(id: string, parentId: string | null = null, overrides: Partial<GroupNode> = {}): GroupNode {
  return { id, name: id, parentId, visible: true, opacity: 100, expanded: true, ...overrides }
}

// Input order deliberately differs from render order.
const rootA = group('root-a')
const rootB = group('root-b')
const childA1 = group('child-a1', 'root-a')
const grandA1x = group('grand-a1x', 'child-a1')
const childA2 = group('child-a2', 'root-a')
const childB1 = group('child-b1', 'root-b')

const tree: GroupNode[] = [rootA, childA1, grandA1x, childA2, rootB, childB1]
const shuffled: GroupNode[] = [childA1, rootA, grandA1x, rootB, childA2, childB1]

describe('groupChildren', () => {
  it('returns direct children in input order and the roots for null', () => {
    expect(groupChildren(tree, null)).toEqual([rootA, rootB])
    expect(groupChildren(tree, 'root-a')).toEqual([childA1, childA2])
    expect(groupChildren(tree, 'child-a1')).toEqual([grandA1x])
  })

  it('returns a new array holding the input nodes, and empty for a leaf or missing parent', () => {
    const children = groupChildren(tree, 'root-a')
    expect(children).not.toBe(tree)
    expect(children[0]).toBe(childA1)
    expect(groupChildren(tree, 'child-a2')).toEqual([])
    expect(groupChildren(tree, 'missing')).toEqual([])
    expect(groupChildren([], null)).toEqual([])
  })
})

describe('visibleGroupRows', () => {
  it('hides descendants of a collapsed group while keeping the group itself', () => {
    const collapsed = [
      group('root-a', null, { expanded: false }),
      childA1,
      grandA1x,
      childA2,
      rootB,
      childB1,
    ]
    expect(visibleGroupRows(collapsed).map(item => item.id))
      .toEqual(['root-a', 'root-b', 'child-b1'])
  })

  it('keeps every row when ancestors are expanded', () => {
    expect(visibleGroupRows(tree).map(item => item.id))
      .toEqual(['root-a', 'child-a1', 'grand-a1x', 'child-a2', 'root-b', 'child-b1'])
  })

  it('hides rows below a collapsed intermediate group and handles empty input', () => {
    const collapsedChild = [
      rootA,
      group('child-a1', 'root-a', { expanded: false }),
      grandA1x,
      childA2,
      rootB,
      childB1,
    ]
    expect(visibleGroupRows(collapsedChild).map(item => item.id))
      .toEqual(['root-a', 'child-a1', 'child-a2', 'root-b', 'child-b1'])
    expect(visibleGroupRows([])).toEqual([])
  })
})

describe('groupDepth', () => {  it('counts hops to a root', () => {
    expect(groupDepth(tree, 'root-a')).toBe(0)
    expect(groupDepth(tree, 'root-b')).toBe(0)
    expect(groupDepth(tree, 'child-b1')).toBe(1)
    expect(groupDepth(tree, 'child-a1')).toBe(1)
    expect(groupDepth(tree, 'grand-a1x')).toBe(2)
  })

  it('returns -1 for a missing id, a cycle, or a dangling ancestor', () => {
    expect(groupDepth(tree, 'missing')).toBe(-1)
    const cycle = [group('c1', 'c2'), group('c2', 'c1')]
    expect(groupDepth(cycle, 'c1')).toBe(-1)
    expect(groupDepth([group('self', 'self')], 'self')).toBe(-1)
    expect(groupDepth([group('orphan', 'ghost')], 'orphan')).toBe(-1)
  })
})

describe('descendantGroupIds', () => {
  it('walks depth-first in input order and excludes the group itself', () => {
    expect(descendantGroupIds(tree, 'root-a')).toEqual(['child-a1', 'grand-a1x', 'child-a2'])
    expect(descendantGroupIds(tree, 'child-a1')).toEqual(['grand-a1x'])
  })

  it('returns empty for a leaf or a missing id', () => {
    expect(descendantGroupIds(tree, 'grand-a1x')).toEqual([])
    expect(descendantGroupIds(tree, 'child-b1')).toEqual([])
    expect(descendantGroupIds(tree, 'missing')).toEqual([])
  })

  it('terminates on cycles and self-parenting', () => {
    expect(descendantGroupIds([group('c1', 'c2'), group('c2', 'c1')], 'c1')).toEqual(['c2'])
    // c1's child is c3 (whose parentId is c1), then c3's child is c2.
    expect(descendantGroupIds([group('c1', 'c2'), group('c2', 'c3'), group('c3', 'c1')], 'c1'))
      .toEqual(['c3', 'c2'])
    expect(descendantGroupIds([group('self', 'self')], 'self')).toEqual([])
  })
})

describe('canMoveGroup', () => {
  it('allows a valid move to a root, a sibling parent, or the current parent', () => {
    expect(canMoveGroup(tree, 'grand-a1x', null)).toBe(true)
    expect(canMoveGroup(tree, 'child-a2', 'root-b')).toBe(true)
    expect(canMoveGroup(tree, 'root-b', 'root-a')).toBe(true)
    expect(canMoveGroup(tree, 'child-a1', 'root-a')).toBe(true)
  })

  it('rejects self and descendant targets', () => {
    expect(canMoveGroup(tree, 'root-a', 'root-a')).toBe(false)
    expect(canMoveGroup(tree, 'root-a', 'grand-a1x')).toBe(false)
    expect(canMoveGroup(tree, 'child-a1', 'grand-a1x')).toBe(false)
  })

  it('rejects missing ids and missing targets', () => {
    expect(canMoveGroup(tree, 'missing', null)).toBe(false)
    expect(canMoveGroup(tree, 'root-a', 'missing')).toBe(false)
  })

  it('rejects a target inside an existing cycle but allows breaking it', () => {
    const cycle = [group('c1', 'c2'), group('c2', 'c1')]
    expect(canMoveGroup(cycle, 'c1', 'c2')).toBe(false)
    expect(canMoveGroup(cycle, 'c1', null)).toBe(true)
  })
})

describe('moveGroup', () => {
  it('reparents one node in a new array and shares the untouched nodes', () => {
    const moved = moveGroup(tree, 'grand-a1x', 'root-b')
    expect(moved).not.toBe(tree)
    expect(moved).toHaveLength(tree.length)
    expect(moved[2]).toEqual({ ...grandA1x, parentId: 'root-b' })
    expect(moved[2]).not.toBe(grandA1x)
    expect(moved[0]).toBe(rootA)
    expect(moved[4]).toBe(rootB)
    expect(grandA1x.parentId).toBe('child-a1')
  })

  it('returns an unchanged copy for self, descendant, missing id, and missing target', () => {
    for (const [id, parentId] of [
      ['root-a', 'root-a'],
      ['root-a', 'grand-a1x'],
      ['missing', null],
      ['root-a', 'missing'],
    ] as const) {
      const copy = moveGroup(tree, id, parentId)
      expect(copy).not.toBe(tree)
      expect(copy).toEqual(tree)
      expect(copy[0]).toBe(rootA)
    }
  })
})

describe('flattenGroups', () => {
  it('renders parents immediately before their children', () => {
    expect(flattenGroups(tree)).toEqual([rootA, childA1, grandA1x, childA2, rootB, childB1])
  })

  it('uses sibling input order, not input block order', () => {
    expect(flattenGroups(shuffled)).toEqual([rootA, childA1, grandA1x, childA2, rootB, childB1])
  })

  it('treats an orphan as a root and emits cycle members once', () => {
    const orphan = group('orphan', 'ghost')
    expect(flattenGroups([...tree, orphan])).toEqual([
      rootA, childA1, grandA1x, childA2, rootB, childB1, orphan,
    ])
    const cycle = [group('c1', 'c2'), group('c2', 'c1'), rootA]
    expect(flattenGroups(cycle)).toEqual([rootA, cycle[0], cycle[1]])
    expect(flattenGroups([group('self', 'self')])).toEqual([group('self', 'self')])
  })

  it('returns an empty array for no groups', () => {
    expect(flattenGroups([])).toEqual([])
  })
})

describe('effectiveGroupVisibility', () => {
  const groups = [
    group('root'),
    group('parent', 'root', { visible: false }),
    group('leaf', 'parent'),
    group('hidden-leaf', 'root', { visible: false }),
    group('sibling', 'root'),
  ]

  it('is true only when the group and every ancestor are visible', () => {
    expect(effectiveGroupVisibility(groups, 'root')).toBe(true)
    expect(effectiveGroupVisibility(groups, 'sibling')).toBe(true)
    expect(effectiveGroupVisibility(groups, 'leaf')).toBe(false)
    expect(effectiveGroupVisibility(groups, 'hidden-leaf')).toBe(false)
  })

  it('is false for a missing id, a cycle, or a dangling ancestor', () => {
    expect(effectiveGroupVisibility(groups, 'missing')).toBe(false)
    expect(effectiveGroupVisibility([group('c1', 'c2'), group('c2', 'c1')], 'c1')).toBe(false)
    expect(effectiveGroupVisibility([group('orphan', 'ghost')], 'orphan')).toBe(false)
  })
})

describe('effectiveGroupOpacity', () => {
  it('multiplies the group and ancestor opacity as percentages', () => {
    const groups = [
      group('root', null, { opacity: 50 }),
      group('mid', 'root', { opacity: 50 }),
      group('leaf', 'mid', { opacity: 80 }),
      group('opaque', 'root', { opacity: 100 }),
      group('zero', 'root', { opacity: 0 }),
    ]
    expect(effectiveGroupOpacity(groups, 'root')).toBeCloseTo(0.5)
    expect(effectiveGroupOpacity(groups, 'mid')).toBeCloseTo(0.25)
    expect(effectiveGroupOpacity(groups, 'leaf')).toBeCloseTo(0.2)
    expect(effectiveGroupOpacity(groups, 'opaque')).toBeCloseTo(0.5)
    expect(effectiveGroupOpacity(groups, 'zero')).toBe(0)
  })

  it('clamps each percentage to 0..100 and the product to 0..1', () => {
    expect(effectiveGroupOpacity([group('full')], 'full')).toBe(1)
    expect(effectiveGroupOpacity([group('over', null, { opacity: 150 })], 'over')).toBe(1)
    expect(effectiveGroupOpacity([group('negative', null, { opacity: -20 })], 'negative')).toBe(0)
  })

  it('is 0 for a missing id, a cycle, or a dangling ancestor', () => {
    expect(effectiveGroupOpacity([group('root')], 'missing')).toBe(0)
    expect(effectiveGroupOpacity([group('c1', 'c2'), group('c2', 'c1')], 'c1')).toBe(0)
    expect(effectiveGroupOpacity([group('orphan', 'ghost')], 'orphan')).toBe(0)
  })
})

describe('input immutability', () => {
  it('leaves every input array and node untouched', () => {
    const snapshot = structuredClone(tree)
    groupChildren(tree, 'root-a')
    groupDepth(tree, 'grand-a1x')
    descendantGroupIds(tree, 'root-a')
    canMoveGroup(tree, 'child-a2', 'root-b')
    flattenGroups(tree)
    effectiveGroupVisibility(tree, 'grand-a1x')
    effectiveGroupOpacity(tree, 'grand-a1x')
    moveGroup(tree, 'grand-a1x', 'root-b')
    expect(tree).toEqual(snapshot)
    expect(grandA1x.parentId).toBe('child-a1')
  })
})
