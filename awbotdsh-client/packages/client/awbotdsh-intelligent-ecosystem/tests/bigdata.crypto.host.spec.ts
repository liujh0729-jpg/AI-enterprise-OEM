import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  BIGDATA_APPLICATION_ID,
  ERROR_CODES,
  errorGuidance,
  isP2PErrorCode,
  piecePath,
  deltaPath,
  shardPathOf,
} from '../src/bigdata/constants.ts'
import { P2PError, failureMessage, isP2PError, toP2PError } from '../src/bigdata/errors.ts'
import { canonicalJson, decodeRawPublicKey, merkleRoot, sha256Hex, verifyEd25519 } from '../src/p2p/crypto.ts'
import { normalizeManifest, normalizeRegistry, parseShardId } from '../src/p2p/protocol-client.ts'
import { claimsOf, hasScope, needsRenewal, tokenErrorKind, verifyToken } from '../src/p2p/token.ts'
import { defaultBigdataSettings, normalizeBigdataSettings } from '../src/bigdata/settings.ts'

function base64url(value: Buffer): string {
  return value.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function rawPublicKey(pem: string): Buffer {
  const der = Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
  return der.subarray(der.length - 32)
}

function signedToken(privatePem: string, claims: Record<string, unknown>): string {
  const header = base64url(Buffer.from(JSON.stringify({ alg: 'Ed25519', typ: 'JWT' })))
  const payload = base64url(Buffer.from(JSON.stringify(claims)))
  const signature = sign(null, Buffer.from(`${header}.${payload}`), privatePem)
  return `${header}.${payload}.${base64url(signature)}`
}

describe('bigdata constants and errors', () => {
  it('builds protocol paths with encoding', () => {
    expect(piecePath('企业', 'city', 'ab', 3, 7)).toBe('/p2p/piece/%E4%BC%81%E4%B8%9A/city/ab/r3/7')
    expect(deltaPath('d', 9)).toBe('/p2p/delta/d/9')
    expect(shardPathOf('d', 'city', 'ab', 2)).toBe('d/city/ab/r2.sqlite')
  })

  it('maps known error codes and keeps unknown codes visible', () => {
    expect(isP2PErrorCode('P2P_NO_LICENSE')).toBe(true)
    expect(isP2PErrorCode('NOPE')).toBe(false)
    expect(errorGuidance('P2P_NO_LICENSE', 'en')).toBe(ERROR_CODES.P2P_NO_LICENSE.en)
    expect(errorGuidance('NOPE')).toBe('NOPE')
  })

  it('exposes coded errors with guidance', () => {
    const error = new P2PError('P2P_QUOTA_EXCEEDED', 'too many', { retryable: true })
    expect(isP2PError(error)).toBe(true)
    expect(failureMessage(error)).toBe('P2P_QUOTA_EXCEEDED: too many')
    expect(error.toJSON().retryable).toBe(true)
    expect(error.guidance('zh')).toContain('配额')
    expect(failureMessage(new Error('boom'))).toBe('boom')
    const mapped = toP2PError('SOMETHING', 'x')
    expect(mapped.code).toBe('P2P_UPSTREAM_UNAVAILABLE')
    expect(toP2PError('P2P_REVOKED', 'y').code).toBe('P2P_REVOKED')
  })
})

describe('bigdata crypto', () => {
  it('hashes, canonicalizes and builds merkle roots', () => {
    expect(sha256Hex('abc')).toBe(createHash('sha256').update('abc').digest('hex'))
    expect(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] })).toBe('{"a":[2,{"c":3,"d":4}],"b":1}')
    expect(canonicalJson(null)).toBe('null')
    const a = createHash('sha256').update('a').digest('hex')
    const b = createHash('sha256').update('b').digest('hex')
    expect(merkleRoot([])).toBe('')
    expect(merkleRoot([a])).toBe(a)
    const pair = createHash('sha256').update(Buffer.from(a, 'hex')).update(Buffer.from(b, 'hex')).digest('hex')
    expect(merkleRoot([a, b])).toBe(pair)
    expect(merkleRoot([a, b, 'not-a-hash'])).toBe(pair)
  })

  it('verifies Ed25519 signatures and rejects tampering', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const raw = rawPublicKey(publicKey.export({ type: 'spki', format: 'pem' }).toString())
    expect(decodeRawPublicKey(raw.toString('base64'))?.length).toBe(32)
    expect(decodeRawPublicKey('nope')).toBeNull()
    const message = 'hello'
    const signature = sign(null, Buffer.from(message), privateKey).toString('base64')
    expect(verifyEd25519(message, signature, raw)).toBe(true)
    expect(verifyEd25519('tampered', signature, raw)).toBe(false)
    expect(verifyEd25519(message, 'bad', raw)).toBe(false)
  })
})

describe('bigdata token', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const pubkey = rawPublicKey(publicKey.export({ type: 'spki', format: 'pem' }).toString()).toString('base64')
  const now = 1_700_000_000_000
  const seconds = now / 1000

  it('validates signed tokens and scopes', () => {
    const token = signedToken(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), {
      sub: 'peer-1', scope: ['query', 'download'], verified: 'abcd1234', iat: seconds - 10, exp: seconds + 3600, jti: 'j1',
    })
    const state = verifyToken(token, pubkey, now)
    expect(state.verdict).toBe('valid')
    expect(hasScope(state, 'query')).toBe(true)
    expect(hasScope(state, 'ingest')).toBe(false)
    expect(needsRenewal(state)).toBe(true)
    expect(claimsOf(state)?.sub).toBe('peer-1')
    expect(tokenErrorKind(state)).toBeNull()
  })

  it('rejects missing, malformed, expired and wrongly signed tokens', () => {
    expect(verifyToken('', pubkey, now).verdict).toBe('missing')
    expect(verifyToken('a.b', pubkey, now).verdict).toBe('malformed')
    expect(verifyToken('a.b.c', pubkey, now).verdict).toBe('malformed')
    const expired = signedToken(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), {
      sub: 'p', scope: ['query'], iat: seconds - 100, exp: seconds - 1, jti: 'j2',
    })
    expect(verifyToken(expired, pubkey, now).verdict).toBe('expired')
    expect(tokenErrorKind(verifyToken(expired, pubkey, now))).toBe('P2P_TOKEN_EXPIRED')
    expect(verifyToken(expired, '', now).verdict).toBe('bad_signature')
    expect(tokenErrorKind({ verdict: 'revoked', claims: null, seconds_left: 0 })).toBe('P2P_REVOKED')
  })
})

describe('bigdata protocol normalization', () => {
  it('parses shard ids', () => {
    expect(parseShardId('enterprise/city/ab12/r3')).toEqual({ dataset: 'enterprise', dimKey: 'city', dimHash: 'ab12', revision: 3 })
    expect(parseShardId('bad')).toBeNull()
    expect(parseShardId('a/b/c/x3')).toBeNull()
  })

  it('normalizes registry payloads', () => {
    const snapshot = normalizeRegistry({
      registry_version: 7,
      datasets: {
        enterprise: {
          schema_version: '3.1', label: '企业信息', value_language: 'zh',
          columns: [{ key: 'name', type: 'text' }, { key: '', type: 'text' }],
          filter_fields: [{ key: 'city', label: '城市', value_type: 'text' }],
          shard_dimensions: ['city'], max_rows_per_shard: 100, api_path: '/api/enterprise/query', p2p_status: 'active',
        },
      },
      removed: ['old'],
    }, '2026-01-01T00:00:00.000Z')
    expect(snapshot.registry_version).toBe(7)
    expect(snapshot.datasets).toHaveLength(1)
    expect(snapshot.datasets[0]?.dataset).toBe('enterprise')
    expect(snapshot.datasets[0]?.columns).toHaveLength(1)
    expect(snapshot.datasets[0]?.filter_fields[0]?.value_type).toBe('text')
    expect(snapshot.removed).toEqual(['old'])
    expect(snapshot.fetched_at).toBe('2026-01-01T00:00:00.000Z')
    expect(normalizeRegistry(null).datasets).toEqual([])
  })

  it('verifies signed manifests and derives dim hash from shard id', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const pubkey = rawPublicKey(publicKey.export({ type: 'spki', format: 'pem' }).toString()).toString('base64')
    const body = {
      manifest_version: 5,
      deltas: [{ delta_id: 'd/1', dataset: 'd', seq: 1, rows: 2, bytes: 3, sha256: 'AB', created_at: 't' }],
      shards: [{
        shard_id: 'enterprise/city/ab12/r3', dataset: 'enterprise', dim: { key: 'city', value: '广州' },
        schema_version: '3.1', revision: 3, rows: 10, bytes: 20, sqlite_sha256: 'FF', piece_size: 1024,
        merkle_root: 'AA', pieces: ['aa', 'bb'], status: 'active', created_at: 't',
      }],
      watermarks: { enterprise: { delta_seq: 1, last_base_revision: 3 } },
    }
    const signature = sign(null, Buffer.from(canonicalJson(body)), privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64')
    const manifest = normalizeManifest({ ...body, signature, key_id: 'k1' }, 'enterprise', pubkey, '2026-01-01T00:00:00.000Z')
    expect(manifest.verified).toBe(true)
    expect(manifest.shards[0]?.dim_hash).toBe('ab12')
    expect(manifest.shards[0]?.dim_value).toBe('广州')
    expect(manifest.shards[0]?.sqlite_sha256).toBe('ff')
    expect(manifest.deltas[0]?.sha256).toBe('ab')
    expect(manifest.watermarks[0]?.delta_seq).toBe(1)
    expect(normalizeManifest(body, 'enterprise', pubkey).verified).toBe(false)
  })
})

describe('bigdata settings', () => {
  it('normalizes defaults and hostile values', () => {
    const defaults = defaultBigdataSettings()
    expect(defaults.enabled).toBe(false)
    expect(defaults.contributeBack).toBe(false)
    const normalized = normalizeBigdataSettings({
      enabled: true,
      originBase: 'https://api.example.com/',
      originPubkey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      bootstrap: 'http://seed1.example.com, http://seed2.example.com/',
      peerPort: '47660',
      peerBind: '1.2.3.4',
      advertiseEndpoint: 'https://peer.example.com/',
      diskBytes: 1,
      pieceConcurrency: 99,
      queryConcurrency: 0,
      queryQps: 999,
      uploadBytesPerSec: 1,
      heartbeatMs: 1,
      initialShards: 99,
      queryLimit: 99999,
      contributeBack: true,
      unknown: 'ignored',
    }, defaults)
    expect(normalized.enabled).toBe(true)
    expect(normalized.originBase).toBe('https://api.example.com')
    expect(normalized.originPubkey).toHaveLength(44)
    expect(normalized.bootstrap).toEqual(['http://seed1.example.com', 'http://seed2.example.com'])
    expect(normalized.peerPort).toBe(47660)
    // 双栈：合法 IPv4/IPv6 字面量原样保留，非法值回落到回环（默认不放通对外监听）
    expect(normalized.peerBind).toBe('1.2.3.4')
    expect(normalizeBigdataSettings({ peerBind: '::1' }, defaults).peerBind).toBe('::1')
    expect(normalizeBigdataSettings({ peerBind: '[fe80::1]' }, defaults).peerBind).toBe('fe80::1')
    expect(normalizeBigdataSettings({ peerBind: '0.0.0.0' }, defaults).peerBind).toBe('0.0.0.0')
    expect(normalizeBigdataSettings({ peerBind: 'not-an-ip' }, defaults).peerBind).toBe('127.0.0.1')
    expect(normalized.advertiseEndpoint).toBe('https://peer.example.com')
    expect(normalized.pieceConcurrency).toBe(8)
    expect(normalized.queryConcurrency).toBe(1)
    expect(normalized.queryQps).toBe(60)
    expect(normalized.initialShards).toBe(8)
    expect(normalized.queryLimit).toBe(2000)
    expect(normalized.contributeBack).toBe(true)
    // 不内置平台域名：非法 originBase 回落为空串
    expect(normalizeBigdataSettings({ originBase: 'ftp://x', originPubkey: 'zzz', advertiseEndpoint: 'x..y' }, defaults).originBase).toBe('')
    expect(normalizeBigdataSettings({ originPubkey: 'zzz' }, defaults).originPubkey).toBe('')
    expect(BIGDATA_APPLICATION_ID).toBe(0x42445348)
  })
})
