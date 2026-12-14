/**
 * Compose runs on the local ffmpeg timeline only: the node resolution decides
 * whether segments are re-encoded to 720p / 1080p, and an explicitly requested
 * `volc` engine records a note instead of pretending a cloud compose ran.
 *
 * 显式优先（docs/ARCHITECTURE.md §1.5）：没有显式请求时不复述 `auto`，不支持的值明确报错，
 * 而不是静默丢弃。
 */
import { describe, expect, it } from 'vitest'
import { composeProfileOf } from '../src/pipeline/media.ts'

describe('合成档位：分辨率与引擎归一', () => {
  it('未请求引擎时如实记录“没有显式请求”，不再回落 auto', () => {
    expect(composeProfileOf()).toEqual({
      engine: 'local',
      requestedEngine: null,
      resolution: '',
      shortSide: 0,
      note: '',
    })
  })

  it('不支持的分辨率与引擎明确报错，不再静默丢弃', () => {
    expect(() => composeProfileOf({ resolution: '4k' })).toThrow(/720p/u)
    expect(() => composeProfileOf({ engine: 'gpu' })).toThrow(/local \/ volc/u)
    expect(() => composeProfileOf({ engine: 'auto' })).toThrow(/auto/u)
  })

  it('720p / 1080p 映射到目标短边重编码', () => {
    expect(composeProfileOf({ resolution: '720p' })).toMatchObject({ resolution: '720p', shortSide: 720 })
    expect(composeProfileOf({ resolution: '1080p' })).toMatchObject({ resolution: '1080p', shortSide: 1080 })
  })

  it('本机引擎不附加任何提示', () => {
    const profile = composeProfileOf({ engine: 'local' })
    expect(profile.note).toBe('')
    expect(profile.engine).toBe('local')
    expect(profile.requestedEngine).toBe('local')
  })

  it('要求火山引擎时如实说明本机拼接，不伪造云端合成', () => {
    const profile = composeProfileOf({ engine: 'volc', resolution: '1080p' })
    expect(profile.engine).toBe('local')
    expect(profile.requestedEngine).toBe('volc')
    expect(profile.note).toContain('没有合成通道')
    expect(profile.note).toContain('engine=volc')
  })
})
