import test from 'node:test'
import assert from 'node:assert/strict'
import { LocalPlatform } from '../lib/local-platform.js'

test('local platform publishes profile and heartbeat through the optional platform connection', async () => {
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push({ url, options })
    return new Response(JSON.stringify({ data: { ok: true, path: new URL(url).pathname, method: options.method } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const platform = new LocalPlatform('https://platform.example', async () => 'device-token', fetchImpl)
  assert.equal((await platform.publish({ worldName: 'World' })).method, 'PUT')
  assert.equal((await platform.heartbeat({ seq: 1 })).method, 'POST')
  assert.equal((await platform.remove()).method, 'DELETE')
  assert.equal(calls[0].options.headers['x-awbot-token'], 'device-token')
  assert.match(calls[0].url, /\/sns\/small-world\/public-profile$/)
})