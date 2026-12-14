import { describe, expect, it } from 'vitest'
import { MemoryNonceStore, TicketService, createTicketService, type NonceStore } from '../../src/core/tickets.ts'

const KEY = 'ticket-key-for-tests-0123456789'

function service(overrides: { key?: string; nonces?: NonceStore; now?: () => number } = {}) {
  const clock = { ms: 1_700_000_000_000 }
  const tickets = createTicketService({
    key: overrides.key ?? KEY,
    now: overrides.now ?? (() => clock.ms),
    ...(overrides.nonces ? { nonces: overrides.nonces } : {}),
  })
  return { tickets, clock }
}

/** 改写令牌声明并原样保留（失效的）MAC：用于证明 MAC 覆盖了每个字段。 */
function rewrite(token: string, patch: (row: Record<string, unknown>) => void): string {
  const row = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as Record<string, unknown>
  patch(row)
  return Buffer.from(JSON.stringify(row), 'utf8').toString('base64url')
}

describe('ticket service: issue / verify', () => {
  it('issues a base64url token that verifies for the same scope and target', async () => {
    const { tickets } = service()
    const token = tickets.issue('room', 'room1', 600)
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/)
    const verdict = await tickets.verify(token, 'room', 'room1')
    expect(verdict.ok).toBe(true)
    if (!verdict.ok) return
    expect(verdict.claims).toMatchObject({ scope: 'room', target: 'room1', epoch: 0 })
    expect(verdict.claims.expiresAt - verdict.claims.issuedAt).toBe(600)
    expect(verdict.claims.nonce).not.toBe('')
  })

  it('covers all four scopes and gives each ticket a distinct nonce', async () => {
    const { tickets } = service()
    const scopes = ['visitor', 'download', 'room', 'invite'] as const
    const tokens: string[] = []
    for (const scope of scopes) {
      const token = tickets.issue(scope, 'target-1', 60)
      tokens.push(token)
      expect((await tickets.verify(token, scope, 'target-1')).ok).toBe(true)
    }
    expect(new Set(tokens).size).toBe(scopes.length)
  })

  it('rejects a foreign scope and a foreign target, without burning the nonce', async () => {
    const { tickets } = service()
    const token = tickets.issue('download', 'sha256:asset-1', 60)
    expect(await tickets.verify(token, 'room', 'sha256:asset-1')).toEqual({ ok: false, code: 'SCOPE' })
    expect(await tickets.verify(token, 'download', 'sha256:asset-2')).toEqual({ ok: false, code: 'TARGET' })
    // 错目标的尝试不消费 nonce：合法调用仍可成功一次
    expect((await tickets.verify(token, 'download', 'sha256:asset-1')).ok).toBe(true)
  })

  it('expires at the issued TTL', async () => {
    const { tickets, clock } = service()
    const token = tickets.issue('visitor', 'world-1', 30)
    clock.ms += 29_000
    expect((await tickets.verify(token, 'visitor', 'world-1')).ok).toBe(true)
    clock.ms += 1_000
    expect(await tickets.verify(tickets.issue('visitor', 'world-2', 30), 'visitor', 'world-2')).toMatchObject({ ok: true })
    const expired = tickets.issue('visitor', 'world-3', 1)
    clock.ms += 1_000
    expect(await tickets.verify(expired, 'visitor', 'world-3')).toEqual({ ok: false, code: 'EXPIRED' })
  })

  it('is single-use: the second verify of the same token is a replay', async () => {
    const { tickets } = service()
    const token = tickets.issue('invite', 'invite-1', 300)
    expect((await tickets.verify(token, 'invite', 'invite-1')).ok).toBe(true)
    expect(await tickets.verify(token, 'invite', 'invite-1')).toEqual({ ok: false, code: 'REPLAY' })
  })
})

describe('ticket service: revocation and tampering', () => {
  it('revokeEpoch invalidates every previously issued ticket', async () => {
    const { tickets } = service()
    const before = tickets.issue('room', 'room-1', 600)
    expect(tickets.epoch).toBe(0)
    expect(tickets.revokeEpoch()).toBe(1)
    expect(await tickets.verify(before, 'room', 'room-1')).toEqual({ ok: false, code: 'EPOCH' })
    const after = tickets.issue('room', 'room-1', 600)
    expect((await tickets.verify(after, 'room', 'room-1')).ok).toBe(true)
  })

  it('rejects tampered claims and tokens signed with another key', async () => {
    const { tickets } = service()
    const token = tickets.issue('room', 'room-1', 600)
    expect(await tickets.verify(rewrite(token, (row) => { row.target = 'room-2' }), 'room', 'room-2')).toEqual({ ok: false, code: 'SIGNATURE' })
    expect(await tickets.verify(rewrite(token, (row) => { row.expiresAt = Number(row.expiresAt) + 3600 }), 'room', 'room-1')).toEqual({ ok: false, code: 'SIGNATURE' })
    expect(await tickets.verify(rewrite(token, (row) => { row.epoch = Number(row.epoch) + 1 }), 'room', 'room-1')).toEqual({ ok: false, code: 'SIGNATURE' })
    const other = service({ key: 'another-key-0123456789' }).tickets
    expect(await other.verify(token, 'room', 'room-1')).toEqual({ ok: false, code: 'SIGNATURE' })
  })

  it('reports MALFORMED for junk that is not a token at all', async () => {
    const { tickets } = service()
    const encoded = (value: string): string => Buffer.from(value, 'utf8').toString('base64url')
    for (const junk of ['', 'not a token!', encoded('{}'), encoded('[]'), encoded('{"v":1}'), encoded('{"v":2}')]) {
      expect(await tickets.verify(junk, 'room', 'room-1')).toEqual({ ok: false, code: 'MALFORMED' })
    }
  })

  it('refuses to issue with an empty target, a non-positive TTL, or an unknown scope', () => {
    const { tickets } = service()
    expect(() => tickets.issue('room', '   ', 60)).toThrow('目标')
    expect(() => tickets.issue('room', 'room-1', 0)).toThrow('TTL')
    expect(() => tickets.issue('room', 'room-1', Number.NaN)).toThrow('TTL')
    expect(() => tickets.issue('admin' as never, 'room-1', 60)).toThrow('作用域')
    expect(() => new TicketService({ key: '' })).toThrow('密钥')
  })
})

describe('ticket service: injected nonce persistence', () => {
  it('uses an injectable nonce store and survives a restart of the service instance', async () => {
    const nonces = new MemoryNonceStore()
    const first = service({ nonces }).tickets
    const token = first.issue('download', 'sha256:asset-9', 600)
    expect((await first.verify(token, 'download', 'sha256:asset-9')).ok).toBe(true)
    expect(nonces.size).toBe(1)

    // 新实例共用同一持久化 nonce 表：旧票依旧是重放
    const restarted = service({ nonces }).tickets
    expect(await restarted.verify(token, 'download', 'sha256:asset-9')).toEqual({ ok: false, code: 'REPLAY' })
  })

  it('supports an async nonce store and prunes expired entries', async () => {
    const seen: Array<{ nonce: string; expiresAt: number }> = []
    const consumed = new Set<string>()
    const asyncStore: NonceStore = {
      async consume(nonce, expiresAt) {
        seen.push({ nonce, expiresAt })
        if (consumed.has(nonce)) return false
        consumed.add(nonce)
        return true
      },
      prune(now) {
        expect(Number.isInteger(now)).toBe(true)
      },
    }
    const { tickets } = service({ nonces: asyncStore })
    const token = tickets.issue('invite', 'invite-9', 120)
    expect((await tickets.verify(token, 'invite', 'invite-9')).ok).toBe(true)
    expect(await tickets.verify(token, 'invite', 'invite-9')).toEqual({ ok: false, code: 'REPLAY' })
    expect(seen).toHaveLength(2)
  })
})
