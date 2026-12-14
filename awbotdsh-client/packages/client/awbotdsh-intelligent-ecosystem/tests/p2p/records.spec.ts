import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { NodeIdentity } from '../../src/p2p/identity.ts'
import {
  MAX_RECORD_BYTES,
  RecordError,
  RecordStore,
  assertRecord,
  recordKeyOf,
  recordSizeBytes,
  signRecord,
  validateRecordFields,
  verifyRecord,
  type EcosystemRecordKind,
  type RecordKind,
  type SignedRecord,
} from '../../src/p2p/record-store.ts'

function makeIdentity(): NodeIdentity {
  const pem = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
  return NodeIdentity.fromPrivateKey(pem)
}

const identity = makeIdentity()

function makeRecord(kind: RecordKind, dataset: string, payload: Record<string, unknown>, version = 1): SignedRecord {
  return signRecord(identity, {
    recordKey: recordKeyOf(kind, dataset),
    kind,
    dataset,
    version,
    payload,
    expiresAt: Date.now() + 3_600_000,
  })
}

function selfVerify(record: SignedRecord): boolean {
  return verifyRecord(record, (message, signature, key) => identity.verify(message, signature, key), identity.publicKeyBase64)
}

function errorOf(fn: () => void): RecordError {
  try {
    fn()
  } catch (error) {
    if (error instanceof RecordError) return error
    throw error
  }
  throw new Error('expected a RecordError, nothing was thrown')
}

const FAR_FUTURE = Date.now() + 60_000

/** 每个新增 kind 的最小合法载荷：字段要求见设计 §5.2。 */
const VALID_PAYLOADS: Record<EcosystemRecordKind, { dataset: string; payload: Record<string, unknown> }> = {
  world: { dataset: 'w1', payload: { worldId: 'w1', name: '示例世界', endpoint: 'http://[2001:db8::1]:47000', visibility: 'public', updatedAt: 1 } },
  app: { dataset: 'app_demo@1.0.0', payload: { appId: 'app_demo', name: '演示应用', version: '1.0.0', manifestSha256: 'a'.repeat(64), runtime: 'G1', capabilities: ['p2p.readAssets'] } },
  'world-name': { dataset: '示例世界', payload: { worldId: 'w1', token: 't-1', name: '示例世界', endpoint: 'http://[2001:db8::1]:47000', visibility: 'public' } },
  'app-name': { dataset: '演示', payload: { appId: 'app_demo', tokens: ['演示', '应用'] } },
  room: { dataset: 'room1', payload: { roomId: 'room1', appId: 'app_demo', versionHash: 'b'.repeat(64), hostPeer: 'c'.repeat(40), endpoint: 'http://[2001:db8::2]:47001', expiresAt: FAR_FUTURE } },
  invite: { dataset: 'inv1', payload: { inviteId: 'inv1', scope: 'room', roomId: 'room1', nonce: 'n-1', expiresAt: FAR_FUTURE } },
}

describe('record kinds: world / app / app-name / room / invite', () => {
  for (const kind of Object.keys(VALID_PAYLOADS) as EcosystemRecordKind[]) {
    it(`signs, verifies, validates and round-trips a ${kind} record`, () => {
      const { dataset, payload } = VALID_PAYLOADS[kind]
      const record = makeRecord(kind, dataset, payload)

      // 既有签名/验签口径不变：新增 kind 同样能通过 verifyRecord
      expect(selfVerify(record)).toBe(true)
      expect(validateRecordFields(kind, payload)).toBeNull()
      expect(() => { assertRecord(record) }).not.toThrow()

      const store = new RecordStore()
      expect(store.put(record)).toBe(true)
      expect(store.get(recordKeyOf(kind, dataset))).toMatchObject({ kind, dataset, publisher: identity.peerId })
      expect(store.list(kind)).toHaveLength(1)
    })

    it(`keeps the signature over the payload of a ${kind} record`, () => {
      const { dataset, payload } = VALID_PAYLOADS[kind]
      const record = makeRecord(kind, dataset, payload)
      const tampered: SignedRecord = { ...record, payload: { ...payload, worldId: 'hijacked' } }
      // 签名覆盖字段：换了正文就验不过；存储层不做验签，入站一律由 verifyRecord 拦下
      expect(selfVerify(record)).toBe(true)
      expect(selfVerify(tampered)).toBe(false)
    })
  }

  it('rejects every missing or mistyped required field with a coded error', () => {
    const cases: Array<{ kind: EcosystemRecordKind; payload: Record<string, unknown>; field: string }> = [
      { kind: 'world', payload: { endpoint: 'http://h', visibility: 'public' }, field: 'worldId' },
      { kind: 'world', payload: { worldId: 'w1', endpoint: '  ', visibility: 'public' }, field: 'endpoint' },
      { kind: 'world', payload: { worldId: 'w1', endpoint: 'http://h', visibility: 'everyone' }, field: 'visibility' },
      { kind: 'app', payload: { version: '1.0.0', manifestSha256: 'a'.repeat(64), runtime: 'G1' }, field: 'appId' },
      { kind: 'app', payload: { appId: 'app_demo', manifestSha256: 'a'.repeat(64), runtime: 'G1' }, field: 'version' },
      { kind: 'app', payload: { appId: 'app_demo', version: '1.0.0', runtime: 'G1' }, field: 'manifestSha256' },
      { kind: 'app', payload: { appId: 'app_demo', version: '1.0.0', manifestSha256: 'a'.repeat(64), runtime: 'G9' }, field: 'runtime' },
      { kind: 'app-name', payload: { tokens: ['演示'] }, field: 'appId' },
      { kind: 'app-name', payload: { appId: 'app_demo', tokens: [] }, field: 'tokens' },
      { kind: 'room', payload: { appId: 'app_demo', versionHash: 'b'.repeat(64), endpoint: 'http://h', expiresAt: FAR_FUTURE }, field: 'roomId' },
      { kind: 'room', payload: { roomId: 'room1', appId: 'app_demo', versionHash: 'b'.repeat(64), expiresAt: FAR_FUTURE }, field: 'endpoint' },
      { kind: 'room', payload: { roomId: 'room1', appId: 'app_demo', versionHash: 'b'.repeat(64), endpoint: 'http://h', expiresAt: 0 }, field: 'expiresAt' },
      { kind: 'invite', payload: { roomId: 'room1', nonce: 'n-1', expiresAt: FAR_FUTURE }, field: 'inviteId' },
      { kind: 'invite', payload: { inviteId: 'inv1', nonce: 'n-1', expiresAt: FAR_FUTURE }, field: 'roomId' },
      { kind: 'invite', payload: { inviteId: 'inv1', roomId: 'room1', expiresAt: FAR_FUTURE }, field: 'nonce' },
      { kind: 'invite', payload: { inviteId: 'inv1', roomId: 'room1', nonce: 'n-1', expiresAt: 'soon' }, field: 'expiresAt' },
    ]
    for (const item of cases) {
      const record = makeRecord(item.kind, `${item.kind}-bad`, item.payload)
      const error = errorOf(() => { assertRecord(record) })
      expect(error.code).toBe('P2P_RECORD_FIELD_INVALID')
      expect(error.message).toContain(`${item.kind}.${item.field}`)
      expect(() => new RecordStore().put(record)).toThrow(RecordError)
    }
  })

  it('rejects an unregistered kind with its own code', () => {
    const record = makeRecord('world', 'w1', VALID_PAYLOADS.world.payload)
    const bogus = { ...record, kind: 'bogus' } as unknown as SignedRecord
    expect(errorOf(() => { assertRecord(bogus) }).code).toBe('P2P_RECORD_KIND_INVALID')
    expect(selfVerify(bogus)).toBe(false)
  })
})

describe('record size cap: 32KB of UTF-8 bytes', () => {
  const withFiller = (chars: number, filler = 'x'): SignedRecord =>
    makeRecord('world', 'w-size', {
      worldId: 'w-size', endpoint: 'http://h', visibility: 'public', notes: filler.repeat(chars),
    })

  it('accepts a record that is exactly 32KB and rejects one byte more', () => {
    const overhead = recordSizeBytes(withFiller(0))
    const exact = withFiller(MAX_RECORD_BYTES - overhead)
    expect(recordSizeBytes(exact)).toBe(MAX_RECORD_BYTES)
    expect(() => { assertRecord(exact) }).not.toThrow()
    expect(new RecordStore().put(exact)).toBe(true)

    const over = withFiller(MAX_RECORD_BYTES - overhead + 1)
    expect(recordSizeBytes(over)).toBe(MAX_RECORD_BYTES + 1)
    const error = errorOf(() => { assertRecord(over) })
    expect(error.code).toBe('P2P_RECORD_TOO_LARGE')
    expect(error.message).toContain(`${MAX_RECORD_BYTES + 1}/${MAX_RECORD_BYTES}`)
    const store = new RecordStore()
    expect(() => store.put(over)).toThrow(RecordError)
    expect(store.get(recordKeyOf('world', 'w-size'))).toBeNull()
  })

  it('counts UTF-8 bytes, not characters, for multibyte payloads', () => {
    // 11000 个汉字远少于 32768 个「字符」，但按 UTF-8 是 33000 字节，必须拒绝
    const multibyte = withFiller(11_000, '中')
    expect(recordSizeBytes(multibyte)).toBeGreaterThan(MAX_RECORD_BYTES)
    expect(errorOf(() => { assertRecord(multibyte) }).code).toBe('P2P_RECORD_TOO_LARGE')
  })

  it('keeps the larger legacy allowance for existing kinds', () => {
    // 既有 kind 的体积口径不变（验签侧 256KB 正文上限，知识包正文另按自身上限计）
    const legacy = makeRecord('manifest', 'demo', { dataset: 'demo', manifest_version: 1, blob: 'x'.repeat(48 * 1024) })
    expect(recordSizeBytes(legacy)).toBeGreaterThan(MAX_RECORD_BYTES)
    expect(selfVerify(legacy)).toBe(true)
    expect(() => { assertRecord(legacy) }).not.toThrow()
    const store = new RecordStore()
    expect(store.put(legacy)).toBe(true)
    expect(store.get(recordKeyOf('manifest', 'demo'))?.kind).toBe('manifest')
  })
})
