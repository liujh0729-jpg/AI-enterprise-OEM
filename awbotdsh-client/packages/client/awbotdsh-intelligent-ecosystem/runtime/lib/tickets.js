const encoder = new TextEncoder()
const decoder = new TextDecoder()
const fromB64url = (value) => new Uint8Array(Buffer.from(value, 'base64url'))

export function ticketClaims(ticket) {
  if (typeof ticket !== 'string') throw new Error('invalid ticket')
  const parts = ticket.split('.')
  if (parts.length !== 4 || parts[0] !== 'v1' || !/^[A-Za-z0-9_-]{1,128}$/.test(parts[1])) throw new Error('invalid ticket format')
  let payload
  try { payload = JSON.parse(decoder.decode(fromB64url(parts[2]))) } catch { throw new Error('invalid ticket payload') }
  for (const key of ['world', 'owner', 'visitor', 'device', 'visibilityVersion', 'exp', 'nonce']) {
    if (typeof payload[key] !== 'string' && typeof payload[key] !== 'number') throw new Error(`missing ${key}`)
  }
  if (!/^[A-Za-z0-9_-]+$/.test(parts[3])) throw new Error('invalid ticket fields')
  return { keyId: parts[1], payload, signature: parts[3], signed: `${parts[0]}.${parts[1]}.${parts[2]}` }
}

export async function importPublicKey(value) {
  if (typeof value !== 'string') return value
  const normalized = value.replace(/-----[^-]+-----|\s/g, '')
  return crypto.subtle.importKey('spki', fromB64url(normalized), { name: 'Ed25519' }, false, ['verify'])
}

export async function verifyTicket(ticket, { publicKey, keyId, worldId, ownerId, deviceId, visibilityVersion, now = Date.now(), ttlSeconds = 120 }) {
  const t = ticketClaims(ticket), p = t.payload
  if (!Number.isInteger(p.exp) || p.exp < Math.floor(now / 1000) || p.exp > Math.floor(now / 1000) + ttlSeconds) throw new Error('ticket expired or TTL invalid')
  if (p.world !== worldId || p.owner !== ownerId || p.device !== deviceId || String(p.visibilityVersion) !== String(visibilityVersion)) throw new Error(`ticket binding mismatch: ${[p.world === worldId ? '' : 'world', ownerId !== undefined && p.owner !== ownerId ? 'owner' : '', p.device === deviceId ? '' : 'device', String(p.visibilityVersion) === String(visibilityVersion) ? '' : 'visibilityVersion'].filter(Boolean).join(',')}`)
  if (keyId && t.keyId !== keyId) throw new Error('unknown ticket key')
  if (!publicKey) throw new Error('platform public key unavailable')
  const key = await importPublicKey(publicKey)
  if (!await crypto.subtle.verify({ name: 'Ed25519' }, key, fromB64url(t.signature), encoder.encode(t.signed))) throw new Error('invalid ticket signature')
  return p
}
