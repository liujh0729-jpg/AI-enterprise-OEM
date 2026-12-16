import { describe, expect, it } from 'vitest'
import { RpaError, RPA_ERROR_CODES, type RpaAction } from '../src/browser/rpa/contracts.ts'
import {
  allowsVisualFallback,
  chooseChannel,
  isSensitiveAction,
  requireCurrentSnapshot,
} from '../src/browser/rpa/policy.ts'

const click: RpaAction = { name: 'click', selector: '#submit' }

describe('RPA channel policy', () => {
  it('keeps ordinary browser pages on DOM', () => {
    expect(chooseChannel({
      requested: 'auto', targetKind: 'browser', domElements: 4, desktopAvailable: true, sensitive: false,
    })).toBe('dom')
  })

  it('uses visual for an empty browser snapshot when desktop control exists', () => {
    expect(chooseChannel({
      requested: 'auto', targetKind: 'browser', domElements: 0, desktopAvailable: true, sensitive: false,
    })).toBe('visual')
  })

  it('uses visual for a desktop target', () => {
    expect(chooseChannel({
      requested: 'auto', targetKind: 'desktop', domElements: 0, desktopAvailable: true, sensitive: false,
    })).toBe('visual')
  })

  it('falls back only for an explicit DOM miss', () => {
    expect(allowsVisualFallback(RPA_ERROR_CODES.noMatch, false)).toBe(true)
    expect(allowsVisualFallback(RPA_ERROR_CODES.unsupported, false)).toBe(true)
    expect(allowsVisualFallback('BROWSER_ACTION_FAILED', false)).toBe(true)
    expect(allowsVisualFallback('RPA_UNKNOWN_OUTCOME', false)).toBe(false)
    expect(allowsVisualFallback(RPA_ERROR_CODES.noMatch, true)).toBe(false)
  })

  it('honours explicit channels', () => {
    expect(chooseChannel({
      requested: 'dom', targetKind: 'desktop', domElements: 0, desktopAvailable: true, sensitive: false,
    })).toBe('dom')
    expect(chooseChannel({
      requested: 'visual', targetKind: 'browser', domElements: 8, desktopAvailable: true, sensitive: false,
    })).toBe('visual')
  })
})

describe('RPA action policy', () => {
  it('marks destructive and payment targets as sensitive', () => {
    expect(isSensitiveAction({ name: 'click', selector: '#pay-now' })).toBe(true)
    expect(isSensitiveAction({ name: 'click', selector: '#submit', text: '确认下单' })).toBe(true)
    expect(isSensitiveAction({ name: 'click', selector: '#search' })).toBe(false)
    expect(isSensitiveAction({ name: 'click', selector: '#search', sensitive: true })).toBe(true)
  })

  it('rejects a stale snapshot id', () => {
    const observation = {
      channel: 'dom' as const,
      target: { kind: 'browser' as const, browser: 'managed' as const },
      snapshotId: 'fresh',
    }
    expect(() => { requireCurrentSnapshot(click, observation) }).not.toThrow()
    expect(() => { requireCurrentSnapshot({ ...click, snapshotId: 'fresh' }, observation) }).not.toThrow()
    expect(() => { requireCurrentSnapshot({ ...click, snapshotId: 'old' }, observation) }).toThrow(RpaError)
  })
})
