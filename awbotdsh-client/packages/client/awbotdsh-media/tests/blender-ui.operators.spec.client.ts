/**
 * Operator fuzzy search ranking and registry.
 */
import { describe, expect, it } from 'vitest'
import {
  fuzzyPositions,
  fuzzyScore,
  groupByCategory,
  registerOperator,
  searchOperators,
  type OperatorDefinition,
} from '../src/client/blender-ui/operators.ts'

const operators: OperatorDefinition[] = [
  { id: 'view.front', label: 'View Front', category: 'View' },
  { id: 'view.top', label: 'View Top', category: 'View' },
  { id: 'object.duplicate', label: 'Duplicate Objects', category: 'Object' },
  { id: 'object.delete', label: 'Delete Objects', category: 'Object' },
  { id: 'render.frame', label: 'Render Frame', category: 'Render', description: 'Render the current frame' },
]

describe('fuzzy matching', () => {
  it('matches subsequences case-insensitively and reports positions', () => {
    expect(fuzzyPositions('vtop', 'View Top')).toEqual([0, 5, 6, 7])
    expect(fuzzyPositions('', 'anything')).toEqual([])
    expect(fuzzyPositions('xyz', 'View Top')).toBeNull()
  })

  it('ranks prefix and consecutive matches above scattered ones', () => {
    const prefix = fuzzyScore('view', 'View Front')!
    const scattered = fuzzyScore('view', 'Very Important Edit Window')!
    expect(prefix).toBeGreaterThan(scattered)
    expect(fuzzyScore('zzz', 'View')).toBeNull()
  })
})

describe('operator search', () => {
  it('ranks label matches first and returns highlight positions', () => {
    const matches = searchOperators(operators, 'dup')
    expect(matches[0]?.operator.id).toBe('object.duplicate')
    expect(matches[0]?.positions.length).toBe(3)
  })

  it('falls back to category and description matches behind label matches', () => {
    const byCategory = searchOperators(operators, 'render')
    expect(byCategory[0]?.operator.id).toBe('render.frame')
    const byDescription = searchOperators(operators, 'current frame')
    expect(byDescription.some(match => match.operator.id === 'render.frame')).toBe(true)
  })

  it('returns every operator for an empty query and honors the limit', () => {
    expect(searchOperators(operators, '')).toHaveLength(operators.length)
    expect(searchOperators(operators, '', 2)).toHaveLength(2)
    expect(searchOperators(operators, 'qqq')).toEqual([])
  })

  it('groups matches by category in rank order', () => {
    const groups = groupByCategory(searchOperators(operators, 'view'))
    expect(groups[0]?.category).toBe('View')
    expect(groups.flatMap(group => group.items).length).toBeGreaterThan(0)
  })

  it('registers operators immutably and replaces duplicates', () => {
    const base: OperatorDefinition[] = [{ id: 'a', label: 'A' }]
    const added = registerOperator(base, { id: 'b', label: 'B' })
    expect(base).toHaveLength(1)
    expect(added).toHaveLength(2)
    const replaced = registerOperator(added, { id: 'a', label: 'A2' })
    expect(replaced.find(item => item.id === 'a')?.label).toBe('A2')
  })
})
