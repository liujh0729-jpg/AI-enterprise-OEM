import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHostReciprocity } from '../../src/core/reciprocity/host.ts'

let root = ''
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ec-reciprocity-host-'))
  process.env.DSH_HOME = root
})
afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(root, { recursive: true, force: true })
})

async function seedAssets(rows: number): Promise<void> {
  const dir = join(root, 'awbotdsh-ecosystem', 'assets')
  await mkdir(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, 'assets.sqlite'))
  try {
    db.exec('CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, sha256 TEXT)')
    for (let index = 0; index < rows; index += 1) {
      db.prepare('INSERT INTO files (id, sha256) VALUES (?, ?)').run(`f${index}`, 'a'.repeat(64))
    }
  } finally {
    db.close()
  }
}

function ctxWith(p2p: unknown): Context {
  return {
    get: (name: string) => {
      if (name === 'awbotdshP2P') return p2p
      if (name === 'awbotdshEnv') return { ipv6Gate: async () => ({ ready: true }) }
      return undefined
    },
  } as unknown as Context
}

const ONLINE = { node: () => ({ peerId: 'peer', publicKey: 'k', listening: true, peers: 3 }) }

describe('互惠宿主装配', () => {
  it('三维探测齐备时开通即就绪，关闭后不可消费', async () => {
    await seedAssets(1)
    const { reciprocity } = await createHostReciprocity(ctxWith(ONLINE))
    expect(await reciprocity.status()).toMatchObject({ state: 'disabled', ready: false, consumptionAllowed: false })

    await reciprocity.enable()
    const ready = await reciprocity.status()
    expect(ready).toMatchObject({ enabled: true, ready: true, consumptionAllowed: true })
    expect(ready.dimensions.map(item => [item.dimension, item.ok])).toEqual([
      ['storage', true],
      ['network', true],
      ['transport', true],
    ])

    await reciprocity.disable()
    expect(await reciprocity.status()).toMatchObject({ enabled: false, consumptionAllowed: false })
  })

  it('没有做种或没有邻居时保持未就绪', async () => {
    const { reciprocity } = await createHostReciprocity(ctxWith(ONLINE))
    await reciprocity.enable()
    const noSeeds = await reciprocity.status()
    expect(noSeeds.ready).toBe(false)
    expect(noSeeds.dimensions.find(item => item.dimension === 'storage')?.ok).toBe(false)

    await seedAssets(1)
    const { reciprocity: offline } = await createHostReciprocity(ctxWith({ node: () => ({ peerId: 'peer', publicKey: 'k', listening: true, peers: 0 }) }))
    await offline.enable()
    const noPeers = await offline.status()
    expect(noPeers.ready).toBe(false)
    expect(noPeers.dimensions.find(item => item.dimension === 'network')?.ok).toBe(false)
  })
})
