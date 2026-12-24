import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/** 每个用例独立 DSH_HOME，验证资产与下载记录的覆盖与持久化。 */
let home = ''
const previous = process.env.DSH_HOME

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'lc-store-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (previous === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previous
  await rm(home, { recursive: true, force: true })
})

const asset = (id: string, size: number) => ({
  modelId: id, name: id, path: `/m/${id}`, sizeBytes: size, sha256: 'abc', updatedAt: 'now',
})
const record = (id: string, status: 'succeeded' | 'failed') => ({
  modelId: id, name: id, status, sourceUrl: null, targetPath: null, error: null, createdAt: 'a', updatedAt: 'b',
})

describe('模型资产登记', () => {
  it('同一 modelId 覆盖而不是重复', async () => {
    const { upsertAsset, listAssets } = await import('../../src/local-compute/runtime/model-store.js')
    await upsertAsset(asset('m1', 1))
    await upsertAsset(asset('m1', 2))
    await upsertAsset(asset('m2', 3))
    const rows = await listAssets()
    expect(rows).toHaveLength(2)
    expect(rows.find((row) => row.modelId === 'm1')?.sizeBytes).toBe(2)
  })

  it('下载记录按 modelId 覆盖', async () => {
    const { recordDownload, listDownloads } = await import('../../src/local-compute/runtime/model-store.js')
    await recordDownload(record('m1', 'failed'))
    await recordDownload(record('m1', 'succeeded'))
    await recordDownload(record('m2', 'failed'))
    const rows = await listDownloads()
    expect(rows).toHaveLength(2)
    expect(rows.find((row) => row.modelId === 'm1')?.status).toBe('succeeded')
  })
})
