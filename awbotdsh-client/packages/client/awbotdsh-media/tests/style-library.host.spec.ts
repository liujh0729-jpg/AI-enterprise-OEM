import { describe, expect, it } from 'vitest'
import { BGM_SLOTS, LOUDNESS_TARGET, PALETTES, suggestStyle, TOPIC_LABELS } from '../src/pipeline/style-library.ts'

describe('题材风格库', () => {
  it('九档配乐与八组配色', () => {
    expect(BGM_SLOTS).toHaveLength(9)
    expect(PALETTES).toHaveLength(8)
  })

  it('按题材给主选与备选配乐', () => {
    const tutorial = suggestStyle('tutorial')
    expect(tutorial.topic).toBe(TOPIC_LABELS.tutorial)
    expect(tutorial.bgm.map(slot => slot.id)).toEqual(['bgm-01', 'bgm-06'])
    expect(tutorial.palette.map(item => item.name)).toEqual(['矢车菊蓝', '碧青'])
  })

  it('主选与备选相同时只给一档', () => {
    expect(suggestStyle('ranking').bgm).toHaveLength(1)
  })

  it('响度目标为 -14 LUFS', () => {
    expect(LOUDNESS_TARGET).toMatchObject({ lufs: -14, truePeak: -1.5, lra: 4 })
  })
})
