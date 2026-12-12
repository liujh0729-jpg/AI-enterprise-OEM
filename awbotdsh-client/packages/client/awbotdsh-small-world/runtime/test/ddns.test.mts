import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LocalDdns, aliyunSignedUrl } from '../lib/local-ddns.js'

const IPV6 = '2409:8a6c:23:ecf1:b86f:21b8:1550:5ec'

function memoryStore(seed = {}) {
  const settings = new Map(Object.entries(seed))
  return {
    setting: (key, fallback = null) => settings.has(key) ? settings.get(key) : fallback,
    setSetting: (key, value) => settings.set(key, String(value)),
    settings,
  }
}

function fakeFetch(handler) {
  const calls = []
  const fetchImpl = async (url) => {
    const params = new URL(url).searchParams
    calls.push({ action: params.get('Action'), params })
    return { ok: true, status: 200, json: async () => handler(params.get('Action'), params) }
  }
  return { calls, fetchImpl }
}

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sw-ddns-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function seedCredentials(dataDir) {
  mkdirSync(path.join(dataDir, 'keys'), { recursive: true })
  writeFileSync(path.join(dataDir, 'keys', 'aliyun-ddns.json'), JSON.stringify({ accessKeyId: 'LTAI1234567890abcd', accessKeySecret: 'secretsecret' }))
}

test('creates a missing AAAA record and persists the reported IPv6', async (t) => {
  const dataDir = tempDir(t)
  const store = memoryStore()
  let added = null
  const { fetchImpl } = fakeFetch((action, params) => {
    if (action === 'DescribeDomainRecords') return { DomainRecords: { Record: [] } }
    if (action === 'AddDomainRecord') { added = params; return { RequestId: 'request-1' } }
    throw new Error(`unexpected action ${action}`)
  })
  const ddns = new LocalDdns({ store, dataDir, fetchImpl, detectIpv6: async () => IPV6 })
  t.after(() => ddns.stop())

  const saved = await ddns.saveSettings({ enabled: true, domain: 'Example.com', rr: 'world', accessKeyId: 'LTAI1234567890abcd', accessKeySecret: 'secretsecret', ttl: 600, intervalSeconds: 60 })

  assert.equal(saved.sync.action, 'create')
  assert.equal(added.get('DomainName'), 'example.com')
  assert.equal(added.get('RR'), 'world')
  assert.equal(added.get('Type'), 'AAAA')
  assert.equal(added.get('Value'), IPV6)
  assert.equal(store.setting('ddns_enabled'), '1')
  assert.equal(store.setting('ddns_last_ipv6'), IPV6)
  assert.equal(store.setting('ddns_last_dns'), IPV6)
  assert.ok(existsSync(path.join(dataDir, 'keys', 'aliyun-ddns.json')))
  assert.equal(saved.accessKeyIdMasked, 'LTAI****abcd')
})

test('updates an existing AAAA record when the local IPv6 changed', async (t) => {
  const dataDir = tempDir(t)
  const store = memoryStore({ ddns_enabled: '1', ddns_domain: 'example.com', ddns_rr: 'world' })
  seedCredentials(dataDir)
  let updated = null
  const { fetchImpl } = fakeFetch((action, params) => {
    if (action === 'DescribeDomainRecords') return { DomainRecords: { Record: [{ RecordId: 'record-1', RR: 'world', Type: 'AAAA', Value: '2409:8a6c::1' }] } }
    if (action === 'UpdateDomainRecord') { updated = params; return { RequestId: 'request-2' } }
    throw new Error(`unexpected action ${action}`)
  })
  const ddns = new LocalDdns({ store, dataDir, fetchImpl, detectIpv6: async () => IPV6 })

  const result = await ddns.sync()

  assert.equal(result.action, 'update')
  assert.equal(result.previous, '2409:8a6c::1')
  assert.equal(updated.get('RecordId'), 'record-1')
  assert.equal(updated.get('Value'), IPV6)
  assert.equal(store.setting('ddns_last_sync_at') !== null, true)
})

test('skips the Aliyun API while the local IPv6 is unchanged', async (t) => {
  const dataDir = tempDir(t)
  const store = memoryStore({ ddns_enabled: '1', ddns_domain: 'example.com', ddns_rr: 'world', ddns_last_ipv6: IPV6, ddns_verified_at: String(Date.now()) })
  seedCredentials(dataDir)
  const { calls, fetchImpl } = fakeFetch(() => { throw new Error('should not call Aliyun') })
  const ddns = new LocalDdns({ store, dataDir, fetchImpl, detectIpv6: async () => IPV6 })

  const result = await ddns.tick()

  assert.equal(result.skipped, true)
  assert.equal(result.changed, false)
  assert.equal(calls.length, 0)
})

test('refuses to replace a CNAME record and reports the conflict', async (t) => {
  const dataDir = tempDir(t)
  const store = memoryStore({ ddns_enabled: '1', ddns_domain: 'example.com', ddns_rr: 'world' })
  seedCredentials(dataDir)
  const { calls, fetchImpl } = fakeFetch((action, params) => {
    if (action === 'DescribeDomainRecords' && params.get('TypeKeyWord') === 'AAAA') return { DomainRecords: { Record: [] } }
    if (action === 'DescribeDomainRecords' && params.get('TypeKeyWord') === 'CNAME') return { DomainRecords: { Record: [{ RecordId: 'cname-1', RR: 'world', Type: 'CNAME', Value: 'other.example.com' }] } }
    throw new Error(`unexpected action ${action}`)
  })
  const ddns = new LocalDdns({ store, dataDir, fetchImpl, detectIpv6: async () => IPV6 })

  await assert.rejects(ddns.sync(), /CNAME/)
  assert.equal(calls.some((call) => call.action === 'AddDomainRecord'), false)
  assert.match(store.setting('ddns_last_error'), /CNAME/)
})

test('status compares the local IPv6 with the current Aliyun AAAA value', async (t) => {
  const dataDir = tempDir(t)
  const store = memoryStore({ ddns_domain: 'example.com', ddns_rr: 'world' })
  seedCredentials(dataDir)
  const { fetchImpl } = fakeFetch((action, params) => {
    if (action === 'DescribeDomainRecords' && params.get('TypeKeyWord') === 'AAAA') return { DomainRecords: { Record: [{ RecordId: 'record-1', RR: 'world', Type: 'AAAA', Value: IPV6 }] } }
    throw new Error(`unexpected action ${action}`)
  })
  const ddns = new LocalDdns({ store, dataDir, fetchImpl, detectIpv6: async () => IPV6 })

  const status = await ddns.status()

  assert.equal(status.synced, true)
  assert.equal(status.host, 'world.example.com')
  assert.equal(status.dnsValue, IPV6)
  assert.equal(status.ipv6, IPV6)
})

test('signs Aliyun DNS requests with sorted, RFC3986-encoded parameters', () => {
  const url = aliyunSignedUrl({ Action: 'DescribeDomainRecords', DomainName: 'example.com', Format: 'JSON', Timestamp: '2026-12-05T00:00:00Z' }, 'secretsecret')
  const query = url.slice(url.indexOf('?') + 1)
  const unsigned = query.split('&').filter((pair) => !pair.startsWith('Signature=')).join('&')

  assert.match(url, /^https:\/\/alidns\.aliyuncs\.com\/\?/)
  assert.match(url, /Signature=/)
  assert.equal(unsigned, 'Action=DescribeDomainRecords&DomainName=example.com&Format=JSON&Timestamp=2026-12-05T00%3A00%3A00Z')
})