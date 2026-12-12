import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SupplyStore } from '../../src/supply/store.ts'

let root = ''
let file = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'awbotdsh-supply-store-'))
  file = join(root, 'store.json')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('supply store', () => {
  it('persists demands and idempotency keys with a 0600 file', async () => {
    const store = new SupplyStore(file)
    await store.init()
    await store.upsertDemand({
      listingId: 'listing-1',
      matchRunId: '',
      title: '需求',
      subcategoryId: 'category',
      status: 'DRAFT',
      createdAt: '2026-12-03T00:00:00.000Z',
      updatedAt: '2026-12-03T00:00:00.000Z',
    })
    const first = await store.idempotencyKey('start:listing-1', () => 'key_1')
    const second = await store.idempotencyKey('start:listing-1', () => 'key_2')
    expect(first).toBe('key_1')
    expect(second).toBe('key_1')

    const reloaded = new SupplyStore(file)
    await reloaded.init()
    expect(reloaded.demands()).toHaveLength(1)
    expect(reloaded.findDemand('listing-1')?.title).toBe('需求')
    const raw = await readFile(file, 'utf8')
    expect(raw).toContain('key_1')
  })

  it('updates the match run on the local record', async () => {
    const store = new SupplyStore(file)
    await store.init()
    await store.upsertDemand({
      listingId: 'listing-1', matchRunId: '', title: '需求', subcategoryId: 'c', status: 'DRAFT',
      createdAt: '2026-12-03T00:00:00.000Z', updatedAt: '2026-12-03T00:00:00.000Z',
    })
    await store.patchDemand('listing-1', { matchRunId: 'match-1', status: 'ONLINE' })
    expect(store.findDemand('listing-1')).toMatchObject({ matchRunId: 'match-1', status: 'ONLINE' })
  })
})
