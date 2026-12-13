export function effectiveUplink(measuredBps) {
  if (!Number.isFinite(measuredBps) || measuredBps <= 0) throw new Error('measured uplink required')
  return measuredBps * 0.6
}

export function rootRelayCount(measuredBps, bitrateBps) {
  if (!Number.isFinite(bitrateBps) || bitrateBps <= 0) throw new Error('bitrate required')
  return Math.max(1, Math.min(8, Math.floor(effectiveUplink(measuredBps) * 0.6 / bitrateBps)))
}

export function childRelayCount(measuredBps, bitrateBps) {
  if (!Number.isFinite(bitrateBps) || bitrateBps <= 0) throw new Error('bitrate required')
  return Math.max(0, Math.min(4, Math.floor(effectiveUplink(measuredBps) * 0.6 / bitrateBps)))
}

export function allocateTopology({ rootCapacity = 0, childCapacity = 0, maxLayers = 3, maxRelays = 32 }) {
  if (!Number.isInteger(rootCapacity) || !Number.isInteger(childCapacity)) throw new Error('integer capacities required')
  const roots = Math.min(Math.max(1, rootCapacity), 8, maxRelays)
  const nodes = Array.from({ length: roots }, (_, i) => ({ id: `root:${i}`, parent: null, layer: 1, children: 0, viewerCapacity: 0 }))
  let totalCapacity = 0
  for (let layer = 2; layer <= Math.min(3, maxLayers); layer++) {
    const parents = nodes.filter((n) => n.layer === layer - 1 && n.viewerCapacity === 0)
    for (const parent of parents) {
      const allowed = Math.min(childCapacity, 4, maxRelays - nodes.length)
      for (let i = 0; i < allowed; i++) nodes.push({ id: `${parent.id}/${i}`, parent: parent.id, layer, children: 0, viewerCapacity: 0 })
    }
  }
  // Every forward node gets a max 4 viewer budget; browser leaves are never forwarded.
  for (const n of nodes) n.viewerCapacity = 4
  totalCapacity = nodes.length * 4
  if (nodes.length > maxRelays) throw new Error('relay limit exceeded')
  return { roots, relays: nodes, viewerCapacity: Math.min(104, totalCapacity), layers: Math.min(3, maxLayers) }
}

export function validateTopology(topology) {
  if (!topology || !Array.isArray(topology.relays)) throw new Error('invalid topology')
  const ids = new Set()
  for (const node of topology.relays) {
    if (ids.has(node.id)) throw new Error('duplicate relay')
    ids.add(node.id)
    if (node.layer < 1 || node.layer > 3) throw new Error('layer limit')
    if (node.layer === 1 && node.parent !== null) throw new Error('invalid parent')
    if (node.layer > 1 && !topology.relays.some((p) => p.id === node.parent && p.layer === node.layer - 1)) throw new Error('invalid parent')
  }
  if (topology.relays.length > 32) throw new Error('relay limit')
  for (const node of topology.relays) {
    if (topology.relays.filter((n) => n.parent === node.id).length > 4) throw new Error('child limit')
  }
  return true
}
