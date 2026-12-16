import { describe, expect, it } from 'vitest'
import { parseCredential, parseEvidence, verifyEvidenceShape, type SignedEvidence } from '../src/session/evidence.js'

/**
 * 证据结构与严格校验：sidecar 输出同样是外部输入，
 * 合法形状之外（缺字段、超长、白名单外字符、非数值指标）一律拒绝。
 */
const credential = { assignmentId: 'a-1_2:3', taskNonce: 'nonce.42', inputHash: 'sha256:abc' }

const meta = {
  metrics: { eval_count: 12, elapsed_ms: 345.5 },
  artifactSha256: [{ path: 'out/image.png', sha256: 'a'.repeat(64) }],
  logDigest: 'digest-1',
  capturedAt: '2026-12-15T10:00:00.000Z',
  devicePubKey: 'devpub-abcdefghijklmnop0123456789',
}

const signature = 'A'.repeat(64)

const evidence = (): SignedEvidence => ({ credential, evidenceMeta: meta, proofSignature: signature })

describe('任务凭证', () => {
  it('接受白名单字符', () => {
    expect(parseCredential(credential)).toEqual(credential)
  })

  it('拒绝空串、超长与白名单外字符', () => {
    expect(parseCredential({ ...credential, assignmentId: '' })).toBeNull()
    expect(parseCredential({ ...credential, taskNonce: 'x'.repeat(257) })).toBeNull()
    expect(parseCredential({ ...credential, inputHash: 'hash with space' })).toBeNull()
    expect(parseCredential({ ...credential, inputHash: '../etc/passwd' })).toBeNull()
    expect(parseCredential(null)).toBeNull()
    expect(parseCredential(['a'])).toBeNull()
  })
})

describe('证据解析', () => {
  it('接受完整合法证据', () => {
    expect(parseEvidence(evidence())).toEqual(evidence())
  })

  it('拒绝缺少凭证、签名或元数据的证据', () => {
    expect(parseEvidence({ ...evidence(), credential: null })).toBeNull()
    expect(parseEvidence({ ...evidence(), proofSignature: '' })).toBeNull()
    expect(parseEvidence({ ...evidence(), evidenceMeta: 'text' })).toBeNull()
    expect(parseEvidence('not json')).toBeNull()
  })

  it('指标只收有限数值', () => {
    expect(parseEvidence({ ...evidence(), evidenceMeta: { ...meta, metrics: { a: '1' } } })).toBeNull()
    expect(parseEvidence({ ...evidence(), evidenceMeta: { ...meta, metrics: { a: Number.NaN } } })).toBeNull()
    expect(parseEvidence({ ...evidence(), evidenceMeta: { ...meta, metrics: [] } })).toBeNull()
  })

  it('产物摘要必须是 64 位十六进制', () => {
    expect(parseEvidence({ ...evidence(), evidenceMeta: { ...meta, artifactSha256: [{ path: 'a', sha256: 'short' }] } })).toBeNull()
    expect(parseEvidence({ ...evidence(), evidenceMeta: { ...meta, artifactSha256: [{ path: '', sha256: 'a'.repeat(64) }] } })).toBeNull()
  })

  it('采集时间必须是可解析的时间戳', () => {
    expect(parseEvidence({ ...evidence(), evidenceMeta: { ...meta, capturedAt: 'yesterday' } })).toBeNull()
  })
})

describe('签名形态', () => {
  it('base64url 与 hex 都合法', () => {
    expect(verifyEvidenceShape(evidence())).toBe(true)
    expect(verifyEvidenceShape({ ...evidence(), proofSignature: 'ab12'.repeat(16) })).toBe(true)
  })

  it('过短、过长或含非法字符时拒绝', () => {
    expect(verifyEvidenceShape({ ...evidence(), proofSignature: 'short' })).toBe(false)
    expect(verifyEvidenceShape({ ...evidence(), proofSignature: 'a'.repeat(5000) })).toBe(false)
    expect(verifyEvidenceShape({ ...evidence(), proofSignature: `${'a'.repeat(32)}!` })).toBe(false)
  })

  it('公钥缺失或形态异常时拒绝', () => {
    expect(verifyEvidenceShape({ ...evidence(), evidenceMeta: { ...meta, devicePubKey: 'tiny' } })).toBe(false)
    expect(verifyEvidenceShape({ ...evidence(), evidenceMeta: { ...meta, devicePubKey: `${'k'.repeat(20)} 空格` } })).toBe(false)
  })
})
