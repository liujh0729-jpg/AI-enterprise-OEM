import { generateKeyPairSync, sign as signBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { canonicalJson } from '../../src/p2p/crypto.ts'
import { verifyIndexSignature } from '../../src/appcenter/signature.ts'
import type { AppCenterIndex } from '../../src/appcenter/manifest.ts'

function signedIndex() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const body: AppCenterIndex = {
    schema: 1,
    name: '官方应用中心',
    apps: [{
      appId: 'app_demo',
      name: 'Demo',
      version: '1.0.0',
      runtime: 'G1',
      entry: 'index.html',
      size: 10,
      sha256: 'a'.repeat(64),
      download: 'https://github.com/owner/repo/releases/download/v1/demo.zip',
      permissions: {},
      p2pContribution: 'required',
    }],
  }
  const signature = signBytes(null, Buffer.from(canonicalJson(body), 'utf8'), privateKey).toString('base64url')
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  return { index: { ...body, signature } as AppCenterIndex, pem, body }
}

describe('应用中心索引签名', () => {
  it('公钥匹配时通过', () => {
    const { index, pem } = signedIndex()
    expect(verifyIndexSignature(index, pem)).toEqual({ ok: true })
  })

  it('内容被篡改时失败', () => {
    const { index, pem } = signedIndex()
    const tampered = { ...index, apps: index.apps.map(app => ({ ...app, name: 'Evil' })) }
    expect(verifyIndexSignature(tampered, pem).ok).toBe(false)
  })

  it('缺少签名或公钥非法时失败', () => {
    const { index, pem } = signedIndex()
    expect(verifyIndexSignature({ ...index, signature: undefined }, pem)).toMatchObject({ ok: false, reason: '索引缺少签名' })
    expect(verifyIndexSignature(index, 'not-a-key').ok).toBe(false)
  })
})
