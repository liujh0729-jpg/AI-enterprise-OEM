import { describe, expect, it } from 'vitest'
import { EXECUTORS } from '../src/toolbox/registry.js'
import { TOOLS, TOOL_NAV } from '../src/toolbox/spec.js'

describe('native toolbox registry', () => {
  it('has a native executor for every declared tool', () => {
    const declared = TOOLS.map(tool => tool.kind).sort()
    const registered = Object.keys(EXECUTORS).sort()
    expect(registered).toEqual(declared)
    expect(registered).toHaveLength(53)
  })

  it('derives menu entries from the tool list and keeps group members together', () => {
    expect(TOOL_NAV).toHaveLength(51)
    const groups = TOOL_NAV.filter(entry => entry.type === 'group')
    expect(groups).toHaveLength(2)
    for (const group of groups) {
      if (group.type !== 'group') continue
      expect(group.members.length).toBeGreaterThan(1)
    }
  })

  it('gives every executor unique field keys with bilingual labels', () => {
    for (const tool of TOOLS) {
      const executor = EXECUTORS[tool.kind]
      expect(executor, tool.kind).toBeDefined()
      if (executor === undefined) continue
      const keys = executor.fields.map(field => field.key)
      expect(new Set(keys).size, tool.kind).toBe(keys.length)
      for (const field of executor.fields) {
        expect(field.label.zh, `${tool.kind}.${field.key}`).toBeTruthy()
        expect(field.label.en, `${tool.kind}.${field.key}`).toBeTruthy()
      }
    }
  })
})
