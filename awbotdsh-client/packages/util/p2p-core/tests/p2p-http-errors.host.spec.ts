import { describe, expect, it } from 'vitest'
import {
  PEER_NOT_FOUND_CODE,
  isPeerErrorCode,
  peerErrorBody,
  peerErrorCodeOf,
  peerErrorLogLine,
  peerErrorStatus,
  peerHealthBody,
  peerNotFoundBody,
} from '../src/index.ts'

describe('peer error envelope', () => {
  it('never echoes an exception message', () => {
    const leaky = new Error('ENOENT: no such file or directory, open \'C:\\Users\\box\\data\\shard-7.bin\'')
    const body = peerErrorBody(leaky)
    expect(body.error_code).toBe('P2P_UPSTREAM_UNAVAILABLE')
    expect(JSON.stringify(body)).not.toContain('C:')
    expect(JSON.stringify(body)).not.toContain('ENOENT')
    expect(body.error_message).not.toContain('shard-7')
  })

  it('keeps a known protocol code but replaces its detail', () => {
    const error = Object.assign(new Error('未声明持有 abc123'), { code: 'P2P_SHARD_NOT_HELD' })
    const body = peerErrorBody(error)
    expect(body.error_code).toBe('P2P_SHARD_NOT_HELD')
    expect(body.error_message).not.toContain('abc123')
    expect(peerErrorStatus('P2P_SHARD_NOT_HELD')).toBe(404)
  })

  it('maps non-Error values and unknown codes to upstream unavailable', () => {
    expect(peerErrorCodeOf('boom')).toBe('P2P_UPSTREAM_UNAVAILABLE')
    expect(peerErrorCodeOf({ code: 'SOMETHING_ELSE' })).toBe('P2P_UPSTREAM_UNAVAILABLE')
    expect(peerErrorCodeOf(null)).toBe('P2P_UPSTREAM_UNAVAILABLE')
    expect(isPeerErrorCode('P2P_QUOTA_EXCEEDED')).toBe(true)
    expect(isPeerErrorCode('P2P_PIECE_HASH')).toBe(false)
  })

  it('uses one not-found body regardless of existence or authority', () => {
    const absent = peerNotFoundBody()
    const forbidden = peerNotFoundBody()
    expect(absent).toEqual(forbidden)
    expect(absent.error_code).toBe(PEER_NOT_FOUND_CODE)
    expect(peerErrorStatus(PEER_NOT_FOUND_CODE)).toBe(400)
  })

  it('logs only the scope, code and error kind', () => {
    const line = peerErrorLogLine('peer', Object.assign(new Error('open /home/u/secret'), { code: 'P2P_SHARD_NOT_HELD' }))
    expect(line).toBe('[p2p:peer] P2P_SHARD_NOT_HELD Error')
    expect(line).not.toContain('secret')
  })

  it('public health carries no identity or hold counts', () => {
    const body = peerHealthBody()
    expect(body).toEqual({ status: 'ok' })
    expect(Object.keys(body)).toEqual(['status'])
  })
})
