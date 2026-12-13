import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeIPv6, expandIPv6, isGlobalUnicastIPv6, parseHost, inspectAddresses } from '../lib/network.js'

test('IPv6 normalization and embedded IPv4', () => {
  assert.equal(normalizeIPv6('2001:0db8:0000:0000:0000:0000:0000:0001'), '2001:db8::1')
  assert.equal(normalizeIPv6('::ffff:192.0.2.1'), null)
  assert.equal(normalizeIPv6('2001:db8::1%12'), null)
  assert.equal(normalizeIPv6('2001:::1'), null)
  assert.equal(normalizeIPv6('http://[2001:db8::1]/'), null)
})
test('only global unicast 2000::/3 is accepted', () => {
  for (const address of ['::1','fe80::1','fd00::1','ff02::1','::ffff:127.0.0.1','2001:db8::1','10.0.0.1']) assert.equal(isGlobalUnicastIPv6(address), false, address)
  assert.equal(isGlobalUnicastIPv6('2001:4860:4860::8888'), true)
  assert.equal(isGlobalUnicastIPv6('2606:4700:4700::1111'), true)
  assert.equal(isGlobalUnicastIPv6('3fff::1'), false)
  assert.equal(isGlobalUnicastIPv6('4000::1'), false)
})
test('URL host parsing rejects userinfo and wrong ports', () => {
  assert.equal(parseHost('[2001:4860::1]', 17630), true)
  assert.equal(parseHost('[::1]', 17630), false)
  assert.equal(parseHost('2001:4860::1', 0), false)
  assert.equal(parseHost('user@[2001:4860::1]', 17630), false)
})
test('inspection requires both global address and default route', () => {
  assert.equal(inspectAddresses(['fe80::1'], [{destination:'::/0'}]).usable, false)
  assert.equal(inspectAddresses(['2001:4860::1'], []).usable, false)
  assert.equal(inspectAddresses(['2001:4860::1'], [{destination:'::/0'}]).usable, true)
  assert.deepEqual(expandIPv6('::').words, Array(8).fill(0))
})
