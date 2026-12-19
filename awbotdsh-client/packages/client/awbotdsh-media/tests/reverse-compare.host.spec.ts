/** 完成度对比：差距命名是纯函数，只覆盖可测数值。 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createEvidenceDir } from '../src/reverse/evidence-dir.ts'
import { finishTable, nameGaps, writeCompare, type FinishNumbers } from '../src/reverse/compare.ts'

const reference: FinishNumbers = { shotCount: 20, averageShotSec: 2.5, loudnessLufs: -14, tempoBpm: 120, cutsOnBeat: 0.7 }
const ours: FinishNumbers = { shotCount: 25, averageShotSec: 1.6, loudnessLufs: -14.5, cutsOnBeat: 0.4 }

describe('nameGaps', () => {
  it('names only fields outside tolerance, with both numbers', () => {
    const gaps = nameGaps(reference, ours)
    const fields = gaps.map(gap => gap.field)
    expect(fields).toContain('shotCount')
    expect(fields).toContain('averageShotSec')
    expect(fields).toContain('cutsOnBeat')
    // 响度差 0.5 LU 在容差内，不点名。
    expect(fields).not.toContain('loudnessLufs')
    expect(gaps.find(gap => gap.field === 'averageShotSec')?.sentence).toMatch(/平均镜头长度偏低：参考 2\.50s/)
  })

  it('names a field we never measured instead of silently skipping it', () => {
    const gaps = nameGaps(reference, ours)
    expect(gaps.map(gap => gap.field)).toContain('tempoBpm')
    expect(gaps.find(gap => gap.field === 'tempoBpm')?.sentence).toMatch(/没有这项测量/)
  })

  it('reports no gaps when both sides match', () => {
    expect(nameGaps(reference, reference)).toEqual([])
  })
})

describe('finishTable', () => {
  it('lists every field with at least one value, side by side', () => {
    const rows = finishTable(reference, ours)
    expect(rows.find(row => row.field === 'tempoBpm')).toEqual({ field: 'tempoBpm', label: '速度', reference: 120, ours: undefined, unit: 'BPM' })
  })
})

describe('writeCompare', () => {
  let dir: string | undefined
  afterEach(async () => { if (dir !== undefined) await rm(dir, { recursive: true, force: true }) })

  it('writes compare.md from two evidence folders', async () => {
    dir = await mkdtemp(join(tmpdir(), 'reverse-compare-'))
    const facts = { source: 'synthetic', duration: 10, width: 640, height: 360, fps: 30 }
    const a = await createEvidenceDir(join(dir, 'a'), facts)
    const b = await createEvidenceDir(join(dir, 'b'), facts)
    await a.writeShots([{ index: 0, start: 0, end: 5, transition: 'start' }, { index: 1, start: 5, end: 10, transition: 'end' }])
    await b.writeShots([{ index: 0, start: 0, end: 2, transition: 'start' }, { index: 1, start: 2, end: 5, transition: 'cut' }, { index: 2, start: 5, end: 10, transition: 'end' }])
    const result = await writeCompare(join(dir, 'a'), join(dir, 'b'), { outDir: dir })
    expect(result.files[0]).toMatch(/compare\.md$/)
    expect(result.gaps.map(gap => gap.field)).toContain('averageShotSec')
  })

  it('fails readably when a folder is not an evidence directory', async () => {
    dir = await mkdtemp(join(tmpdir(), 'reverse-compare-'))
    await expect(writeCompare(join(dir, 'missing'), join(dir, 'missing2'), { outDir: dir })).rejects.toThrow(/证据目录不可用/)
  })
})
