/** 证据查询：范围过滤、字面短语搜索（含跨段）、缺文件说明、坏 JSON 与截断。 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createEvidenceDir, type EvidenceDir } from '../src/reverse/evidence-dir.ts'
import {
  MAX_QUERY_CHARS,
  boundQueryText,
  parseQueryArgs,
  queryAudio,
  queryShots,
  queryTranscript,
  queryVisual,
  reverseQuery,
} from '../src/reverse/query.ts'

let dir: string
let evidence: EvidenceDir

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'reverse-query-'))
  evidence = await createEvidenceDir(join(dir, 'E'), {
    source: 'synthetic.mp4',
    duration: 10,
    width: 640,
    height: 360,
    fps: 30,
    chapters: [{ start: 0, end: 5, title: '开场' }, { start: 5, end: 10, title: '结尾' }],
  })
  await evidence.writeShots([
    { index: 0, start: 0, end: 2, transition: 'start' },
    { index: 1, start: 2, end: 5, transition: 'cut' },
    { index: 2, start: 5, end: 10, transition: 'end' },
  ])
  await evidence.writeJson('transcript', {
    text: 'hello world. a second line.',
    segments: [
      { start: 0, end: 2, text: 'Hello world' },
      { start: 2, end: 4, text: 'split phrase' },
      { start: 4, end: 6, text: 'across here' },
      { start: 8, end: 10, text: 'ACROSS the end' },
    ],
    sentences: [{ start: 0, end: 2, text: 'Hello world.' }],
  })
  await evidence.writeJson('audio', {
    tempo: 120,
    lufs: -14,
    beats: [0.5, 1.5, 4.5, 9.5],
    onsets: [0.4, 6.1],
    silence: [[1, 2], [7, 8]],
    energy_db_per_s: [-20, -18, -22, -25, -19, -30, -31, -33, -21, -20],
    brightness_hz: [1200, 1100, 900, 800, 1000, 400, 350, 300, 1500, 1400],
  })
  await evidence.writeJson('visual', {
    palette_boundaries: [[1, 'warm'], [6, 'cool'], [9.5, 'dark']],
    palettes: [{ start: 0, end: 5, colors: ['#111111'] }, { start: 6, end: 9, colors: ['#222222'] }],
    repeats: [{ lag: 1, stretches: [[0.5, 1.5], [7, 7.5]] }],
  })
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('queryShots', () => {
  it('keeps only shots intersecting the range, with duration', async () => {
    const result = await queryShots(join(dir, 'E'), 2.5, 6)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.map(shot => shot.index)).toEqual([1, 2])
    expect(result.value[0]).toMatchObject({ start: 2, end: 5, transition: 'cut', duration: 3 })
  })

  it('clamps an end past the duration and rejects an empty range', async () => {
    const clamped = await queryShots(join(dir, 'E'), 9, 99)
    expect(clamped.ok && clamped.value.length).toBe(1)
    const bad = await queryShots(join(dir, 'E'), 5, 5)
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error).toMatch(/范围不合法/)
  })
})

describe('queryTranscript', () => {
  it('filters segments by range', async () => {
    const result = await queryTranscript(join(dir, 'E'), { start: 2, end: 5 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.segments.map(segment => segment.text)).toEqual(['split phrase', 'across here'])
    expect(result.value.text).toBe('hello world. a second line.')
  })

  it('returns the whole matching segment for a literal, case-insensitive phrase', async () => {
    const result = await queryTranscript(join(dir, 'E'), { contains: 'hello WORLD' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.matches).toEqual([{ start: 0, end: 2, text: 'Hello world' }])
    // 永远不给词级时间。
    expect(result.value).not.toHaveProperty('words')
    expect(result.value.segments).toEqual([])
  })

  it('reports a phrase that only matches across two segments', async () => {
    const result = await queryTranscript(join(dir, 'E'), { contains: 'phrase across' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.matches).toEqual([])
    expect(result.value.crossSegment).toHaveLength(1)
    expect(result.value.crossSegment[0]).toMatch(/跨段/)
    expect(result.value.crossSegment[0]).toContain('split phrase')
  })

  it('adds sentence and chapter times only when asked', async () => {
    const result = await queryTranscript(join(dir, 'E'), { sentences: true, chapters: true })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.sentences).toEqual([{ start: 0, end: 2, text: 'Hello world.' }])
    expect(result.value.chapters?.map(chapter => chapter.title)).toEqual(['开场', '结尾'])
  })

  it('rejects an empty phrase', async () => {
    const result = await queryTranscript(join(dir, 'E'), { contains: '   ' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/非空短语/)
  })
})

describe('queryAudio', () => {
  it('filters beats, onsets, silence and seconds to the range', async () => {
    const result = await queryAudio(join(dir, 'E'), 4, 8)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.tempo).toBe(120)
    expect(result.value.beats).toEqual([4.5])
    expect(result.value.onsets).toEqual([6.1])
    expect(result.value.silences).toEqual([[7, 8]])
    expect(result.value.seconds.map(second => second[0])).toEqual([4, 5, 6, 7])
    expect(result.value.whole).toMatchObject({ tempo: 120, lufs: -14 })
  })
})

describe('queryVisual', () => {
  it('filters palette changes, palettes and repeat stretches by range', async () => {
    const result = await queryVisual(join(dir, 'E'), 0, 6)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.changes).toEqual([[1, 'warm']])
    expect(result.value.palettes).toHaveLength(1)
    expect(result.value.repeats[0]?.['stretches']).toEqual([[0.5, 1.5]])
  })

  it('treats a missing visual.json as an empty result with a note', async () => {
    await rm(join(dir, 'E', 'visual.json'))
    const result = await queryVisual(join(dir, 'E'))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.palettes).toEqual([])
    expect(result.value.notes.join(' ')).toMatch(/尚无 visual\.json/)
  })
})

describe('malformed evidence', () => {
  it('names the file in a readable error', async () => {
    await writeFile(join(dir, 'E', 'audio.json'), '{ not json', 'utf8')
    const result = await queryAudio(join(dir, 'E'))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/^audio\.json：.*不是合法 JSON/)
  })

  it('rejects a wrong shape with the field name', async () => {
    await evidence.writeJson('transcript', { segments: [{ start: 'a', end: 2, text: 'x' }] })
    const result = await queryTranscript(join(dir, 'E'))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/transcript\.json：第 1 段/)
  })
})

describe('binding and dispatcher', () => {
  it('truncates long text and says so', () => {
    const long = 'x'.repeat(MAX_QUERY_CHARS + 10)
    const bounded = boundQueryText(long)
    expect(bounded.length).toBeGreaterThan(MAX_QUERY_CHARS)
    expect(bounded).toMatch(/已截断，共 \d+ 字 \/ truncated/)
    expect(boundQueryText('short')).toBe('short')
  })

  it('dispatches the reference sub-commands to bounded text', async () => {
    const shots = await reverseQuery(join(dir, 'E'), ['shots', '0', '3'])
    expect(shots.ok).toBe(true)
    if (shots.ok) expect(shots.value).toMatch(/"view": "shots"/)

    const decode = await reverseQuery(join(dir, 'E'), ['transcript', '--contains', 'across'])
    expect(decode.ok).toBe(true)
    if (decode.ok) expect(decode.value).toMatch(/"matches"/)

    const captions = await reverseQuery(join(dir, 'E'), { subcommand: 'captions', sentences: true })
    expect(captions.ok).toBe(true)

    const summary = await reverseQuery(join(dir, 'E'), ['summary'])
    expect(summary.ok).toBe(true)
    if (summary.ok) expect(summary.value).toMatch(/摘要/)
  })

  it('lists the supported sub-commands for an unknown one', async () => {
    const result = await reverseQuery(join(dir, 'E'), ['nope'])
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatch(/未知子命令：nope；支持 shots \| transcript/)
  })

  it('parses typed options and rejects unknown ones', () => {
    const parsed = parseQueryArgs(['audio', '1', '4'])
    expect(parsed).toEqual({ ok: true, value: { subcommand: 'audio', start: 1, end: 4 } })
    const bad = parseQueryArgs(['audio', '--fast'])
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error).toMatch(/未知选项：--fast/)
    expect(parseQueryArgs(['transcript', '--contains']).ok).toBe(false)
  })
})
