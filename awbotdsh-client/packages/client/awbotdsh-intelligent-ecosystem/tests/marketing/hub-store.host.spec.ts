import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HubStore } from '../../src/awb-marketing/hub/hub-store.ts'

const directories: string[] = []

async function stateDir (state: unknown): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'hub-store-'))
  directories.push(dir)
  await writeFile(join(dir, 'state.json'), JSON.stringify(state))
  return dir
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('hub store state normalization', () => {
  it('drops non-object intel rows and coerces field types', async () => {
    const dir = await stateDir({
      intelLeads: [
        null,
        'broken',
        { id: 'x', intentWords: '抖音', scoreReasons: ['高意向', 3] },
        { id: 7, intentWords: ['抖音', 1], intentLevel: 'HUGE', grade: 'Z', status: 'WHATEVER', stage: 'BAD', score: '88', amount: 'nope' },
      ],
      intelFeedback: [42, { id: 3, leadId: '7', label: 'GREAT', reason: 5 }],
    })
    const store = new HubStore(dir)
    await store.init()
    const db = store.snapshot()

    expect(db.intelLeads.map(lead => lead.id)).toEqual([7])
    expect(db.intelLeads[0]).toMatchObject({
      intentWords: ['抖音'], scoreReasons: [], intentLevel: 'LOW', grade: 'C', status: 'NEW', stage: '', score: 88, amount: 0,
    })
    expect(db.intelFeedback).toEqual([{ id: 3, leadId: 7, label: 'MAYBE', reason: '5', at: '' }])
  })

  it('keeps a well-formed intel collection unchanged', async () => {
    const lead = {
      id: 1, source: 'douyin', platform: 'douyin', name: '杭州某某', contact: 'wx: abc', region: '杭州', industry: '制造',
      quote: '想找代运营', intentWords: ['代运营'], intentLevel: 'HIGH', needType: '代运营', score: 82, grade: 'A',
      scoreReasons: ['明确需求'], angle: '报价', stage: 'INTENT', amount: 120000, dedupeKey: 'douyin:1',
      status: 'NEW', notes: '', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }
    const store = new HubStore(await stateDir({ intelLeads: [lead], intelFeedback: [{ id: 1, leadId: 1, label: 'GOOD', reason: '准', at: '2026-01-01T00:00:00.000Z' }] }))
    await store.init()
    const db = store.snapshot()
    expect(db.intelLeads).toEqual([lead])
    expect(db.intelFeedback).toEqual([{ id: 1, leadId: 1, label: 'GOOD', reason: '准', at: '2026-01-01T00:00:00.000Z' }])
  })

  it('writes state.json owner-only', async () => {
    const dir = await stateDir({})
    const store = new HubStore(dir)
    await store.init()
    await store.mutate((db) => { db.intelLeads = [] })
    if (process.platform !== 'win32') {
      expect((await stat(join(dir, 'state.json'))).mode & 0o777).toBe(0o600)
    }
    expect(JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'))).toMatchObject({ version: 1, intelLeads: [] })
  })
})
