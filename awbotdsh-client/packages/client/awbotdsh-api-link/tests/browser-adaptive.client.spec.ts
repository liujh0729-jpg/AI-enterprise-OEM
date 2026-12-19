import { describe, expect, it } from 'vitest'
import {
  RELOCATION_THRESHOLD,
  parseCandidates,
  parseFingerprint,
  rankRelocation,
  similarity,
  type ElementFingerprint,
} from '../src/browser/adaptive.ts'

const original: ElementFingerprint = {
  tag: 'button',
  attributes: { 'aria-label': 'Buy now', class: 'btn primary' },
  text: 'Buy now',
  path: ['main', 'div', 'button'],
  parentTag: 'div',
}

describe('adaptive element fingerprints', () => {
  it('scores an unchanged element at 100 and a distant one far below the threshold', () => {
    expect(similarity(original, original)).toBe(100)
    expect(similarity(original, {
      tag: 'input',
      attributes: { type: 'text' },
      text: 'Search',
      path: ['form', 'input'],
      parentTag: 'form',
    })).toBeLessThan(RELOCATION_THRESHOLD)
  })

  it('ranks candidates by descending score and drops those under the threshold', () => {
    const ranked = rankRelocation(original, [
      { selector: '#weak', fingerprint: { ...original, tag: 'a', text: 'Buy', path: ['footer', 'a'], parentTag: 'footer' } },
      { selector: '#exact', fingerprint: original },
      { selector: '#exact', fingerprint: original },
      { selector: '#changed', fingerprint: { ...original, attributes: { class: 'btn' }, path: ['main', 'section', 'button'], parentTag: 'section' } },
    ])
    expect(ranked[0]).toEqual({ selector: '#exact', score: 100 })
    expect(ranked.filter(item => item.selector === '#exact')).toHaveLength(1)
    expect(ranked.map(item => item.score)).toEqual([...ranked.map(item => item.score)].sort((left, right) => right - left))
    expect(ranked.some(item => item.selector === '#weak')).toBe(false)
  })

  it('bounds untrusted page payloads and rejects malformed ones', () => {
    expect(parseFingerprint(null)).toBeUndefined()
    expect(parseFingerprint({ attributes: {} })).toBeUndefined()
    const fingerprint = parseFingerprint({
      tag: 'BUTTON',
      attributes: { 'aria-label': 'x'.repeat(500), count: 3 },
      text: '  a\n b  ',
      path: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
      parentTag: 'DIV',
    })
    expect(fingerprint).toMatchObject({ tag: 'button', text: 'a b', parentTag: 'div' })
    expect(fingerprint?.attributes['aria-label']).toHaveLength(200)
    expect(fingerprint?.attributes.count).toBeUndefined()
    expect(fingerprint?.path).toEqual(['c', 'd', 'e', 'f', 'g', 'h'])

    expect(parseCandidates('nope')).toEqual([])
    expect(parseCandidates([{ selector: '' , fingerprint: { tag: 'a' } }, { selector: '#ok', fingerprint: { tag: 'a' } }, 7]))
      .toEqual([{ selector: '#ok', fingerprint: { tag: 'a', attributes: {}, text: '', path: [], parentTag: '' } }])
  })
})
