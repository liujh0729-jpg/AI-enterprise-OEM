import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { verifyTicket } from '../lib/tickets.js'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const pem = publicKey.export({type:'spki',format:'pem'}).toString()
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
function issue(claims) {
  const now = Math.floor(Date.now() / 1000)
  const payload = { world:'world', owner:'owner', visitor:'visitor', device:'device', visibilityVersion:3, exp:now+120, nonce: crypto.randomUUID(), ...claims }
  const signed = `v1.key.${encode(payload)}`
  return `${signed}.${Buffer.from(sign(null, Buffer.from(signed), privateKey)).toString('base64url')}`
}
const options = { publicKey:pem, keyId:'key', worldId:'world', ownerId:'owner', deviceId:'device', visibilityVersion:3 }
test('Ed25519 ticket validates all bindings', async () => {
  const claims = await verifyTicket(issue(), options)
  assert.equal(claims.owner, 'owner'); assert.equal(claims.visibilityVersion, 3)
})
test('tampering, expiry and wrong bindings fail', async () => {
  await assert.rejects(verifyTicket(issue({exp:Math.floor(Date.now()/1000)-1}), options), /expired/)
  await assert.rejects(verifyTicket(issue({world:'other'}), options), /binding/)
  await assert.rejects(verifyTicket(issue({owner:'other'}), options), /binding/)
  await assert.rejects(verifyTicket(issue({visibilityVersion:4}), options), /binding/)
  await assert.rejects(verifyTicket(issue({device:'other'}), options), /binding/)
  await assert.rejects(verifyTicket(issue().replace('v1.key.', 'v1.other.'), options), /unknown/)
  const tampered = issue(); const at = tampered.lastIndexOf('.')
  await assert.rejects(verifyTicket(`${tampered.slice(0, at + 1)}${tampered[at + 1] === 'A' ? 'B' : 'A'}${tampered.slice(at + 2)}`, options), /signature|payload|fields/)
})
test('TTL over 120 seconds and malformed formats fail', async () => {
  await assert.rejects(verifyTicket(issue({exp:Math.floor(Date.now()/1000)+180}), options), /TTL/)
  await assert.rejects(verifyTicket('v2.a.b.c', options), /expired|unsupported|not yet|missing|unknown|format/)
  await assert.rejects(verifyTicket('v1.a.b', options), /format/)
})
