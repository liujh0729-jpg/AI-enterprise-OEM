import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  APP_RECORD_KINDS,
  AppKeyService,
  appNamespace,
  inAppNamespace,
  normalizeManifestSha256,
  type AppKeyCertificate,
} from '../../src/core/bridge/app-keys.ts'
import { NodeIdentity } from '../../src/p2p/identity.ts'
import { recordKeyOf, signRecord, type RecordKind, type SignedRecord } from '../../src/p2p/record-store.ts'

const T0 = 1_700_000_000_000
const SHA = 'a'.repeat(64)
const APP = 'app_demo'
const OTHER = 'app_other'

function makeIdentity(): NodeIdentity {
  const pem = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
  return NodeIdentity.fromPrivateKey(pem)
}

const node = makeIdentity()

function makeService(clock = { ms: T0 }) {
  return { keys: new AppKeyService(node, { now: () => clock.ms }), clock }
}

function recordOf(
  identity: NodeIdentity,
  dataset: string,
  payload: Record<string, unknown>,
  kind: RecordKind = 'asset',
  recordKey = recordKeyOf(kind, dataset),
): SignedRecord {
  return signRecord(identity, {
    recordKey,
    kind,
    dataset,
    version: 1,
    payload,
    expiresAt: Date.now() + 3_600_000,
  })
}

describe('app keys: certificate issuance', () => {
  it('issues a node-signed certificate bound to app id and manifest hash', () => {
    const { keys } = makeService()
    const issued = keys.issue(APP, `sha256:${SHA.toUpperCase()}`)
    expect(issued.certificate).toMatchObject({
      version: 1,
      appId: APP,
      manifestSha256: SHA,
      issuedAt: T0,
      notAfter: T0 + 30 * 24 * 60 * 60 * 1000,
    })
    expect(issued.certificate.subKeyPublicKey).toBe(issued.publicKey)
    expect(Buffer.from(issued.publicKey, 'base64')).toHaveLength(32)
    expect(issued.certificate.signature).not.toBe('')
    expect(issued.privateKeyPem).toContain('BEGIN PRIVATE KEY')
  })

  it('rejects a malformed app id, manifest hash or lifetime', () => {
    const { keys } = makeService()
    expect(() => keys.issue('demo', SHA)).toThrow('应用标识非法')
    expect(() => keys.issue(APP, 'not-a-hash')).toThrow('清单哈希非法')
    expect(() => keys.issue(APP, SHA, { notAfter: T0 })).toThrow('失效时间')
  })
})

describe('app keys: record verification', () => {
  it('accepts a record signed by the subkey inside the app namespace', () => {
    const { keys } = makeService()
    const issued = keys.issue(APP, SHA)
    const sub = NodeIdentity.fromPrivateKey(issued.privateKeyPem)
    const record = recordOf(sub, `app:${APP}/asset/${SHA}`, { appId: APP, manifestSha256: SHA })
    expect(keys.verify(record, issued.certificate)).toEqual({ ok: true, appId: APP, namespace: appNamespace(APP) })
  })

  it('accepts the namespace root and app-kind records', () => {
    const { keys } = makeService()
    const issued = keys.issue(APP, SHA)
    const sub = NodeIdentity.fromPrivateKey(issued.privateKeyPem)
    const record = recordOf(sub, `app:${APP}`, { appId: APP, manifestSha256: SHA }, 'app')
    expect(keys.verify(record, issued.certificate).ok).toBe(true)
  })

  it('rejects records outside the app namespace', () => {
    const { keys } = makeService()
    const issued = keys.issue(APP, SHA)
    const sub = NodeIdentity.fromPrivateKey(issued.privateKeyPem)
    expect(keys.verify(recordOf(sub, `app:${OTHER}/asset/${SHA}`, { appId: OTHER, manifestSha256: SHA }), issued.certificate)).toEqual({
      ok: false,
      code: 'NAMESPACE',
    })
    expect(keys.verify(recordOf(sub, `app:${APP}suffix/asset/${SHA}`, { appId: APP, manifestSha256: SHA }), issued.certificate)).toEqual({
      ok: false,
      code: 'NAMESPACE',
    })
  })

  it('rejects a record signed by the node key instead of the subkey', () => {
    const { keys } = makeService()
    const issued = keys.issue(APP, SHA)
    const record = recordOf(node, `app:${APP}/asset/${SHA}`, { appId: APP, manifestSha256: SHA })
    expect(keys.verify(record, issued.certificate)).toEqual({ ok: false, code: 'PUBLISHER' })
  })

  it('rejects a tampered signature and a mismatched record key', () => {
    const { keys } = makeService()
    const issued = keys.issue(APP, SHA)
    const sub = NodeIdentity.fromPrivateKey(issued.privateKeyPem)
    const record = recordOf(sub, `app:${APP}/asset/${SHA}`, { appId: APP, manifestSha256: SHA })
    expect(keys.verify({ ...record, signature: 'AAAA' }, issued.certificate)).toEqual({ ok: false, code: 'RECORD_INVALID' })
    const wrongKey = recordOf(sub, `app:${APP}/asset/${SHA}`, { appId: APP, manifestSha256: SHA }, 'asset', 'asset:elsewhere')
    expect(keys.verify(wrongKey, issued.certificate)).toEqual({ ok: false, code: 'RECORD_INVALID' })
  })

  it('rejects a mismatched publisher, disallowed kinds and non-object records', () => {
    const { keys } = makeService()
    const issued = keys.issue(APP, SHA)
    const sub = NodeIdentity.fromPrivateKey(issued.privateKeyPem)
    const record = recordOf(sub, `app:${APP}/asset/${SHA}`, { appId: APP, manifestSha256: SHA })
    expect(keys.verify({ ...record, publisher: 'f'.repeat(40) }, issued.certificate)).toEqual({ ok: false, code: 'PUBLISHER' })
    const registry = recordOf(sub, `app:${APP}/asset/${SHA}`, { appId: APP, manifestSha256: SHA }, 'registry')
    expect(keys.verify(registry, issued.certificate)).toEqual({ ok: false, code: 'KIND' })
    expect(keys.verify(null, issued.certificate)).toEqual({ ok: false, code: 'RECORD_INVALID' })
    expect(APP_RECORD_KINDS).not.toContain('registry')
  })

  it('binds the payload app id and, in strict mode, the manifest hash', () => {
    const { keys } = makeService()
    const issued = keys.issue(APP, SHA)
    const sub = NodeIdentity.fromPrivateKey(issued.privateKeyPem)
    const foreignApp = recordOf(sub, `app:${APP}/asset/${SHA}`, { appId: OTHER, manifestSha256: SHA })
    expect(keys.verify(foreignApp, issued.certificate)).toEqual({ ok: false, code: 'APP_MISMATCH' })
    const noManifest = recordOf(sub, `app:${APP}/asset/${SHA}`, { appId: APP })
    expect(keys.verify(noManifest, issued.certificate)).toEqual({ ok: false, code: 'MANIFEST_MISMATCH' })
    expect(keys.verify(noManifest, issued.certificate, { binding: 'app-only' }).ok).toBe(true)
    const staleManifest = recordOf(sub, `app:${APP}/asset/${SHA}`, { appId: APP, manifestSha256: 'b'.repeat(64) })
    expect(keys.verify(staleManifest, issued.certificate)).toEqual({ ok: false, code: 'MANIFEST_MISMATCH' })
  })
})

describe('app keys: certificate validation', () => {
  function issuedAndRecord(clock: { ms: number }) {
    const keys = new AppKeyService(node, { now: () => clock.ms })
    const issued = keys.issue(APP, SHA)
    const sub = NodeIdentity.fromPrivateKey(issued.privateKeyPem)
    const record = recordOf(sub, `app:${APP}/asset/${SHA}`, { appId: APP, manifestSha256: SHA })
    return { keys, issued, record }
  }

  it('rejects malformed certificates', () => {
    const { keys, issued, record } = issuedAndRecord({ ms: T0 })
    const cases: unknown[] = [
      null,
      {},
      { ...issued.certificate, version: 2 },
      { ...issued.certificate, appId: 'demo' },
      { ...issued.certificate, manifestSha256: 'nope' },
      { ...issued.certificate, subKeyPublicKey: 'short' },
      { ...issued.certificate, issuedAt: 0 },
      { ...issued.certificate, notAfter: T0 - 1 },
      { ...issued.certificate, signature: '' },
    ]
    for (const cert of cases) expect(keys.verify(record, cert)).toEqual({ ok: false, code: 'CERT_MALFORMED' })
  })

  it('rejects a certificate whose claims were rewritten', () => {
    const { keys, issued, record } = issuedAndRecord({ ms: T0 })
    const tampered: AppKeyCertificate = { ...issued.certificate, appId: OTHER }
    expect(keys.verify(record, tampered)).toEqual({ ok: false, code: 'CERT_SIGNATURE' })
  })

  it('expires certificates at notAfter', () => {
    const clock = { ms: T0 }
    const { keys, issued, record } = issuedAndRecord(clock)
    clock.ms = issued.certificate.notAfter - 1
    expect(keys.verify(record, issued.certificate).ok).toBe(true)
    clock.ms = issued.certificate.notAfter
    expect(keys.verify(record, issued.certificate)).toEqual({ ok: false, code: 'CERT_EXPIRED' })
  })
})

describe('app keys: revocation', () => {
  it('revokes only the targeted app and lets a re-issued certificate through', () => {
    const clock = { ms: T0 }
    const keys = new AppKeyService(node, { now: () => clock.ms })
    const demo = keys.issue(APP, SHA)
    const other = keys.issue(OTHER, SHA)
    const demoSub = NodeIdentity.fromPrivateKey(demo.privateKeyPem)
    const otherSub = NodeIdentity.fromPrivateKey(other.privateKeyPem)
    const demoRecord = recordOf(demoSub, `app:${APP}/asset/${SHA}`, { appId: APP, manifestSha256: SHA })
    const otherRecord = recordOf(otherSub, `app:${OTHER}/asset/${SHA}`, { appId: OTHER, manifestSha256: SHA })
    expect(keys.isRevoked(APP)).toBe(false)
    expect(keys.revoke(APP)).toBe(T0)
    expect(keys.isRevoked(APP)).toBe(true)
    expect(keys.verify(demoRecord, demo.certificate)).toEqual({ ok: false, code: 'APP_REVOKED' })
    expect(keys.verify(otherRecord, other.certificate).ok).toBe(true)
    clock.ms = T0 + 1
    const reissued = keys.issue(APP, SHA)
    const reSub = NodeIdentity.fromPrivateKey(reissued.privateKeyPem)
    const reRecord = recordOf(reSub, `app:${APP}/asset/${SHA}`, { appId: APP, manifestSha256: SHA })
    expect(keys.verify(reRecord, reissued.certificate).ok).toBe(true)
    expect(keys.verify(demoRecord, demo.certificate)).toEqual({ ok: false, code: 'APP_REVOKED' })
  })
})

describe('app keys: namespace helpers', () => {
  it('namespaces and normalizes values exactly', () => {
    expect(appNamespace(APP)).toBe(`app:${APP}`)
    expect(inAppNamespace(`app:${APP}`, APP)).toBe(true)
    expect(inAppNamespace(`app:${APP}/asset/x`, APP)).toBe(true)
    expect(inAppNamespace(`app:${APP}x/asset`, APP)).toBe(false)
    expect(normalizeManifestSha256(` SHA256:${SHA.toUpperCase()} `)).toBe(SHA)
  })
})

describe('app keys: defaults and guards', () => {
  it('rejects a node signer whose public key is not 32 raw bytes', () => {
    expect(() => new AppKeyService({ publicKeyBase64: 'short', sign: () => '' })).toThrow('节点公钥')
  })

  it('defaults to the real clock and a 30 day lifetime', () => {
    const keys = new AppKeyService(node)
    const before = Date.now()
    const issued = keys.issue(APP, SHA)
    expect(issued.certificate.issuedAt).toBeGreaterThanOrEqual(before)
    expect(issued.certificate.notAfter - issued.certificate.issuedAt).toBe(30 * 24 * 60 * 60 * 1000)
  })
})
