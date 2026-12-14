import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLiveOfficeAdapter, createOfficeAdapter } from '../../src/daily/office-adapter.ts'

let dir = ''

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daily-office-adapter-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('office adapter', () => {
  it('converts a legacy workbook through the host kit and returns its bytes', async () => {
    const output = join(dir, 'converted.xlsx')
    await writeFile(output, 'converted-bytes')
    const convertTo = vi.fn(async (request: { extension?: string }) => {
      expect(request.extension).toBe('xls')
      return { path: output }
    })
    const recalculate = vi.fn(async () => ({ path: output }))
    const adapter = createOfficeAdapter({ convertTo, recalculate })
    expect(adapter).toBeDefined()
    const bytes = await adapter!.convertToXlsx(new Uint8Array([1, 2, 3]), '旧表.xls')
    expect(convertTo).toHaveBeenCalledOnce()
    expect(Buffer.from(bytes).toString()).toBe('converted-bytes')
  })

  it('recalculates an xlsx through the host kit and returns its bytes', async () => {
    const output = join(dir, 'recalculated.xlsx')
    await writeFile(output, 'recalculated-bytes')
    const convertTo = vi.fn(async () => ({ path: output }))
    const recalculate = vi.fn(async (request: { format?: string }) => {
      expect(request.format).toBe('xlsx')
      return { path: output }
    })
    const adapter = createOfficeAdapter({ convertTo, recalculate })
    const bytes = await adapter!.recalculateXlsx(new Uint8Array([4, 5]))
    expect(recalculate).toHaveBeenCalledOnce()
    expect(Buffer.from(bytes).toString()).toBe('recalculated-bytes')
  })

  it('is unavailable when the host does not expose the Office kit', () => {
    expect(createOfficeAdapter(undefined)).toBeUndefined()
    expect(createOfficeAdapter({ convertTo: () => Promise.resolve({ path: '' }) })).toBeUndefined()
  })

  it('resolves the live kit on each call and reports a missing engine', async () => {
    const adapter = createLiveOfficeAdapter(() => undefined)
    await expect(adapter.convertToXlsx(new Uint8Array(), '旧表.xls')).rejects.toThrow(/LibreOffice/)
    await expect(adapter.recalculateXlsx(new Uint8Array())).rejects.toThrow(/LibreOffice/)
  })
})
