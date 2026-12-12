import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { Runtime } from '../lib/runtime.js'

async function fixture(t, { ipv6 = '' } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-obs-'))
  const dataDir = path.join(dir, 'data')
  const store = new Store(dataDir)
  if (ipv6) store.setSetting('ipv6', ipv6)
  const runtime = new Runtime({ dataDir })
  runtime.store = store
  runtime.adapter = {}
  t.after(async () => { try { store.db.close() } catch {} await rm(dir, { recursive: true, force: true }) })
  return { store, runtime }
}

test('obs setup asks for a reachable address instead of emitting a broken url', async (t) => {
  const { runtime } = await fixture(t)
  assert.throws(() => runtime.obsSetup(), /还没有可用的对外地址/)
})

test('obs setup defaults to the detected ipv6 and mints a fresh token per call', async (t) => {
  const { runtime } = await fixture(t, { ipv6: '2409:8a6c:20:94e1::4b7' })
  const first = runtime.obsSetup()
  const second = runtime.obsSetup()
  assert.equal(first.whipUrl, 'http://[2409:8a6c:20:94e1::4b7]:17630/api/live/whip?token=' + first.token)
  assert.equal(first.viewerUrl, 'http://[2409:8a6c:20:94e1::4b7]:17630/')
  assert.match(first.token, /^[0-9a-f]{48}$/)
  assert.notEqual(first.token, second.token)
  assert.equal(first.active.active, false)
})

test('obs setup accepts a reachable host override and remembers it', async (t) => {
  const { store, runtime } = await fixture(t, { ipv6: '2409:8a6c:20:94e1::4b7' })
  const setup = runtime.obsSetup({ host: 'live.example.com' })
  assert.equal(setup.host, 'live.example.com')
  assert.equal(setup.whipUrl, 'http://live.example.com:17630/api/live/whip?token=' + setup.token)
  assert.equal(store.setting('live_host'), 'live.example.com')
  assert.equal(runtime.obsSetup().host, 'live.example.com')
  assert.equal(runtime.effectiveObsHost(), 'live.example.com')
  runtime.obsSetup({ host: '' })
  assert.equal(runtime.obsSetup().host, '2409:8a6c:20:94e1::4b7')
})

test('obs setup normalizes a bracketed ipv6 host and rejects non-host input', async (t) => {
  const { store, runtime } = await fixture(t)
  const setup = runtime.obsSetup({ host: '[fd00::1]' })
  assert.equal(setup.host, 'fd00::1')
  assert.ok(setup.whipUrl.startsWith('http://[fd00::1]:17630/api/live/whip?token='))
  assert.equal(store.setting('live_host'), 'fd00::1')
  assert.throws(() => runtime.obsSetup({ host: 'http://live.example.com/' }), /只接受域名或 IP/)
  assert.throws(() => runtime.obsSetup({ host: 'live.example.com:17630' }), /只接受域名或 IP/)
  assert.throws(() => runtime.obsSetup({ host: 'live example' }), /只接受域名或 IP/)
})

test('whip state and stop stay readable before any ingest arrives', async (t) => {
  const { runtime } = await fixture(t)
  assert.deepEqual(runtime.whipState(), { active: false, sessionId: null })
  assert.ok(runtime.whipStop())
})
