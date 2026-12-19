/**
 * Risk classification and provenance ledger: pure units, no host.
 */
import { describe, expect, it } from 'vitest'
import { classifyToolRisk, isConsequential, RISK_CLASSES } from '../../src/approval/risk.ts'
import { createProvenanceLedger, normalizePath } from '../../src/approval/provenance.ts'

describe('classifyToolRisk', () => {
  it('maps built-in families to their side-effect classes', () => {
    expect(classifyToolRisk('write')).toBe('write_local')
    expect(classifyToolRisk('apply_patch')).toBe('write_local')
    expect(classifyToolRisk('bash')).toBe('exec')
    expect(classifyToolRisk('web_fetch')).toBe('egress')
    expect(classifyToolRisk('read_file')).toBe('read')
  })

  it('never relaxes a third-party tool below external', () => {
    expect(classifyToolRisk('mcp__github__create_issue')).toBe('external')
    expect(classifyToolRisk('anything', { category: 'mcp' })).toBe('external')
    // requiresApproval lifts an unknown tool to external but cannot demote a by-name class.
    expect(classifyToolRisk('custom', { requiresApproval: true })).toBe('external')
    expect(classifyToolRisk('write', { requiresApproval: false })).toBe('write_local')
  })

  it('only a pure read skips the permission decision', () => {
    expect(RISK_CLASSES.filter(risk => !isConsequential(risk))).toEqual(['read'])
  })
})

describe('provenance ledger', () => {
  it('records per session and normalises paths to one key', () => {
    const ledger = createProvenanceLedger()
    ledger.record('s1', './src/../src/a.ts', 'written')
    expect(ledger.has('s1', 'src/a.ts')).toBe(true)
    expect(ledger.has('s2', 'src/a.ts')).toBe(false)
    expect(ledger.list('s1')).toEqual([{ path: 'src/a.ts', kind: 'written' }])
    expect(ledger.list('s2')).toEqual([])
  })

  it('a later record for the same path wins and moves to the end', () => {
    const ledger = createProvenanceLedger()
    ledger.record('s', 'a.ts', 'downloaded')
    ledger.record('s', 'b.ts', 'written')
    ledger.record('s', 'a.ts', 'written')
    expect(ledger.list('s')).toEqual([{ path: 'b.ts', kind: 'written' }, { path: 'a.ts', kind: 'written' }])
  })

  it('keeps Windows drives and ignores empty input', () => {
    expect(normalizePath('c:\\work\\x\\..\\y\\a.ts')).toBe('C:/work/y/a.ts')
    expect(normalizePath('')).toBe('')
    const ledger = createProvenanceLedger()
    ledger.record('s', '', 'written')
    ledger.record('', 'a.ts', 'written')
    expect(ledger.list('s')).toEqual([])
    expect(ledger.list('')).toEqual([])
  })

  it('instances share nothing (no singleton)', () => {
    const first = createProvenanceLedger()
    first.record('s', 'a.ts', 'written')
    expect(createProvenanceLedger().has('s', 'a.ts')).toBe(false)
  })
})
