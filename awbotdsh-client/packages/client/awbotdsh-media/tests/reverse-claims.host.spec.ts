/** 证据台账：结构校验（不管真伪）、整批写入、查询、结论与计数。 */
import { describe, expect, it } from 'vitest'
import { createClaimLedger, parseClaims, serializeClaim, validateClaim } from '../src/reverse/claims.ts'

const base = { id: 'C1', proposition: '镜头在 0:12 硬切', kind: 'measured' as const, spans: [{ start: 12, end: 13 }], citations: ['measures/shots.json'] }

describe('validateClaim', () => {
  it('accepts a well-formed measured claim', () => {
    expect(validateClaim(base)).toEqual([])
  })

  it('rejects an empty proposition, a bad kind and a bad id', () => {
    expect(validateClaim({ ...base, proposition: '  ' })).toContain('proposition 不能为空：一条命题只写一个事实')
    expect(validateClaim({ ...base, kind: 'guess' }).join(' ')).toMatch(/kind 必须是/)
    expect(validateClaim({ ...base, id: '1C' }).join(' ')).toMatch(/id 必须以字母开头/)
  })

  it('requires citations for measured and seen, but not for inferred', () => {
    expect(validateClaim({ ...base, citations: [] }).join(' ')).toMatch(/measured 命题必须引用证据/)
    expect(validateClaim({ ...base, kind: 'seen', citations: [] }).join(' ')).toMatch(/seen 命题必须引用证据/)
    expect(validateClaim({ ...base, kind: 'inferred', citations: [] })).toEqual([])
  })

  it('rejects spans that are negative, empty or out of order', () => {
    expect(validateClaim({ ...base, spans: [{ start: 5, end: 5 }] }).join(' ')).toMatch(/end > start/)
    expect(validateClaim({ ...base, spans: [{ start: -1, end: 3 }] }).join(' ')).toMatch(/start 不能为负/)
    expect(validateClaim({ ...base, spans: [{ start: 4, end: 9 }, { start: 8, end: 10 }] }).join(' ')).toMatch(/重叠或未按时间排序/)
    // Touching spans are ordered, not overlapping.
    expect(validateClaim({ ...base, spans: [{ start: 1, end: 2 }, { start: 2, end: 3 }] })).toEqual([])
  })

  it('rejects citations that escape the evidence directory', () => {
    expect(validateClaim({ ...base, citations: ['../secret.txt'] }).join(' ')).toMatch(/不能含 \.\./)
    expect(validateClaim({ ...base, citations: ['/etc/passwd'] }).join(' ')).toMatch(/必须是相对 E 的路径/)
    expect(validateClaim({ ...base, citations: ['sheets/a.jpg'] })).toEqual([])
  })

  it('rejects a claim over the 32 KiB line budget', () => {
    expect(validateClaim({ ...base, why: 'x'.repeat(40_000) }).join(' ')).toMatch(/拆成更小的命题/)
  })

  it('rejects unknown fields instead of silently dropping them', () => {
    expect(validateClaim({ ...base, verdict: 'supported' }).join(' ')).toMatch(/未知字段 verdict/)
  })
})

describe('createClaimLedger', () => {
  it('keeps ids unique across batches', () => {
    const ledger = createClaimLedger([base])
    expect(() => ledger.add({ ...base, proposition: '另一条' })).toThrow(/重复 id C1/)
  })

  it('writes a batch whole or not at all, naming the row that stopped it', () => {
    const ledger = createClaimLedger()
    expect(() => ledger.add([
      { ...base, id: 'C1' },
      { ...base, id: 'C2', citations: [] },
    ])).toThrow(/第 2 条（C2）/)
    expect(ledger.size).toBe(0)
    expect(ledger.get('C1')).toBeUndefined()
  })

  it('records verdicts and counts kinds and verdicts, including zeros', () => {
    const ledger = createClaimLedger([
      base,
      { ...base, id: 'C2', kind: 'seen' },
      { ...base, id: 'C3', kind: 'inferred' },
    ])
    ledger.verdict('C1', 'supported')
    ledger.verdict('C2', 'contradicted')
    const tallies = ledger.tallies()
    expect(tallies.total).toBe(3)
    expect(tallies.byKind).toEqual({ measured: 1, seen: 1, inferred: 1, unknown: 0 })
    expect(tallies.byVerdict).toEqual({ supported: 1, contradicted: 1, 'not shown': 0 })
    expect(tallies.unaudited).toBe(1)
    expect(() => ledger.verdict('C9', 'supported')).toThrow(/未知的命题 id/)
  })

  it('filters by kind, verdict, unaudited and id prefix', () => {
    const ledger = createClaimLedger([
      { ...base, id: 'C1' },
      { ...base, id: 'C2', kind: 'seen' },
      { ...base, id: 'D1', kind: 'unknown', citations: [] },
    ])
    ledger.verdict('C2', 'not shown')
    expect(ledger.list({ kind: 'seen' }).map(r => r.claim.id)).toEqual(['C2'])
    expect(ledger.list({ verdict: 'not shown' }).map(r => r.claim.id)).toEqual(['C2'])
    expect(ledger.list({ verdict: 'unaudited' }).map(r => r.claim.id)).toEqual(['C1', 'D1'])
    expect(ledger.list({ idPrefix: 'C' }).map(r => r.claim.id)).toEqual(['C1', 'C2'])
  })

  it('parses the upstream line shape: tuple spans and an audit field', () => {
    const records = parseClaims([
      '{"id":"C1","proposition":"一句命题","kind":"seen","spans":[[1.5,3]],"citations":["sheets/a.jpg"],"audit":"supported"}',
      '',
      '{"id":"C2","proposition":"另一句","kind":"unknown","citations":[]}',
      '',
    ].join('\n'))
    expect(records).toHaveLength(2)
    expect(records[0]?.claim.spans).toEqual([{ start: 1.5, end: 3 }])
    expect(records[0]?.verdict).toBe('supported')
    expect(records[1]?.verdict).toBeUndefined()
  })

  it('names the line of a broken ledger', () => {
    expect(() => parseClaims('{"id":"C1","proposition":"x","kind":"unknown","citations":[]}\n{oops\n')).toThrow(/第 2 行不是合法 JSON/)
    expect(() => parseClaims('{"id":"C1","proposition":"x","kind":"seen","citations":[]}\n')).toThrow(/第 1 行.*必须引用证据/)
  })

  it('round-trips through JSONL with the verdict kept as audit', () => {
    const ledger = createClaimLedger([base])
    ledger.verdict('C1', 'supported')
    const text = ledger.toJsonl()
    expect(text.endsWith('\n')).toBe(true)
    expect(JSON.parse(text.trim())).toMatchObject({ id: 'C1', audit: 'supported' })
    expect(createClaimLedger(parseClaims(text)).tallies().byVerdict.supported).toBe(1)
    expect(serializeClaim(ledger.get('C1')!)).not.toMatch(/\n/)
  })
})
