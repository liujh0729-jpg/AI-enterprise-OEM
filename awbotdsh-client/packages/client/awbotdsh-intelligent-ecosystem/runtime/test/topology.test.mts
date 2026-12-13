import test from 'node:test'
import assert from 'node:assert/strict'
import { effectiveUplink, rootRelayCount, childRelayCount, allocateTopology, validateTopology } from '../lib/topology.js'

test('bandwidth formulas use measured U times 0.6 and clamp roots', () => {
  assert.equal(effectiveUplink(10_000_000), 6_000_000)
  assert.equal(rootRelayCount(6_000_000,3_000_000),1)
  assert.equal(rootRelayCount(20_000_000,3_000_000),2)
  assert.equal(rootRelayCount(50_000_000,3_000_000),6)
  assert.equal(rootRelayCount(500_000_000,3_000_000),8)
  assert.equal(rootRelayCount(1,3_000_000),1)
  assert.equal(childRelayCount(1,3_000_000),0)
  assert.equal(childRelayCount(100_000_000,3_000_000),4)
})
test('topology obeys roots, layers, children and total relay caps', () => {
  const plan = allocateTopology({rootCapacity:8,childCapacity:4})
  validateTopology(plan)
  assert.equal(plan.roots,8); assert.ok(plan.relays.length<=32); assert.ok(plan.viewerCapacity<=104)
  assert.ok(plan.relays.every((n) => n.layer<=3))
  const small = allocateTopology({rootCapacity:2,childCapacity:1,maxLayers:2})
  assert.equal(small.relays.length,4)
})
test('invalid topology rejected', () => {
  assert.ok(allocateTopology({rootCapacity:2,childCapacity:5}).relays.filter((n) => n.layer===2).length <= 8)
  assert.throws(() => validateTopology({relays:[{id:'a',layer:2,parent:'missing'}]}), /parent/)
  assert.throws(() => validateTopology({relays:[{id:'a',layer:1},{id:'b',layer:1,parent:'a'}]}), /parent/)
})
