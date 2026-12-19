import { describe, expect, it } from 'vitest'
import type { RemakeTimelineItem } from '../src/contract/remake.ts'
import { timecode, toEdl, toFcpxml, toOtio } from '../src/studio/interchange/export.ts'

const items: RemakeTimelineItem[] = [
  { id: 'v1', kind: 'video', startSec: 0, durationSec: 2.5, file: 'clips/1.mp4', shotIndex: 1 },
  { id: 's1', kind: 'speech', startSec: 0.2, durationSec: 1.8, file: 'voices/1.m4a', shotIndex: 1, text: '第一句' },
  { id: 'sub1', kind: 'subtitle', startSec: 0.2, durationSec: 1.8, file: '', shotIndex: 1, text: '第一句' },
  { id: 'v2', kind: 'video', startSec: 2.5, durationSec: 3, file: 'clips/2.mp4', shotIndex: 2, sourceStartSec: 0.5 },
]

const options = { title: '复刻工程', fps: 25 }

describe('interchange export', () => {
  it('formats non-drop timecode', () => {
    expect(timecode(0, 25)).toBe('00:00:00:00')
    expect(timecode(61.48, 25)).toBe('00:01:01:12')
    expect(timecode(3661, 30)).toBe('01:01:01:00')
  })

  it('exports a valid OTIO timeline with clips and source ranges', () => {
    interface OtioClip {
      OTIO_SCHEMA: string
      source_range: { start_time: { value: number }; duration: { value: number } }
    }
    const parsed = JSON.parse(toOtio(items, options)) as {
      OTIO_SCHEMA: string
      tracks: { children: Array<{ children: OtioClip[] }> }
    }
    expect(parsed.OTIO_SCHEMA).toBe('Timeline.1')
    const clips = parsed.tracks.children[0]?.children ?? []
    expect(clips).toHaveLength(4)
    expect(clips[0]?.OTIO_SCHEMA).toBe('Clip.2')
    // 2.5 秒 @25fps = 63 帧（四舍五入）。
    expect(clips[0]?.source_range.duration.value).toBe(63)
    // 第二条从 0.5 秒开始。
    expect(clips[3]?.source_range.start_time.value).toBe(13)
  })

  it('exports FCPXML with assets deduplicated and titles for text', () => {
    const xml = toFcpxml(items, options)
    expect(xml).toContain('<fcpxml version="1.9">')
    expect(xml.match(/<asset /gu)).toHaveLength(3)
    expect(xml).toContain('<title name="第一句"')
    expect(xml).toContain('frameDuration="1/25s"')
    expect(xml.trimEnd().endsWith('</fcpxml>')).toBe(true)
  })

  it('escapes XML in names', () => {
    const xml = toFcpxml([{ id: 'x', kind: 'subtitle', startSec: 0, durationSec: 1, file: '', text: '<b> & "q"' }], options)
    expect(xml).toContain('&lt;b&gt; &amp; &quot;q&quot;')
  })

  it('exports EDL events only for media items', () => {
    const edl = toEdl(items, options)
    const lines = edl.split('\n')
    expect(lines[0]).toBe('TITLE: 复刻工程')
    expect(lines[1]).toBe('FCM: NON-DROP FRAME')
    const events = lines.filter(line => /^\d{3}\s/u.test(line))
    expect(events).toHaveLength(3)
    expect(events[0]).toMatch(/^001\s+1MP4\s+V\s+C\s+00:00:00:00 00:00:02:13 00:00:00:00 00:00:02:13/u)
    expect(edl).toContain('* FROM CLIP NAME: 1.mp4')
  })
})
