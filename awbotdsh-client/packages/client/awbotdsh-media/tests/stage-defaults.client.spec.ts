/**
 * 3D 导演台默认设置（纯函数）：`stageDefaultsOf` 从设置原文收出初值，越界/缺失逐项回退契约默认。
 *
 * 只覆盖客户端可导入的纯数据函数；宿主 `src/settings.ts` 里同名四个 stage 字段的
 * 默认值与 normalize 校验由 `settings-defaults.host.spec.ts` 负责。
 */
import { describe, expect, it } from 'vitest'
import { STAGE_DURATION_RANGE, STAGE_FOCAL_RANGE } from '../src/contract/stage.ts'
import { STAGE_DEFAULTS, stageDefaultsOf } from '../src/client/stage/domain/defaults.ts'
import { DEFAULT_CAMERA, DEFAULT_TIMELINE } from '../src/client/stage/domain/normalize.ts'

describe('stageDefaultsOf', () => {
  it('falls back to contract defaults when settings are missing', () => {
    expect(stageDefaultsOf(undefined)).toEqual(STAGE_DEFAULTS)
    expect(stageDefaultsOf(null)).toEqual(STAGE_DEFAULTS)
    expect(stageDefaultsOf({})).toEqual(STAGE_DEFAULTS)
    expect(STAGE_DEFAULTS).toEqual({
      fps: DEFAULT_TIMELINE.fps,
      durationSeconds: DEFAULT_TIMELINE.durationSeconds,
      focalLength: DEFAULT_CAMERA.focalLength,
      aspectRatio: DEFAULT_CAMERA.aspectRatio,
    })
  })

  it('accepts legal overrides', () => {
    expect(stageDefaultsOf({
      stageFps: 30,
      stageDurationSeconds: 8,
      stageFocalLength: 85,
      stageAspectRatio: '9:16',
    })).toEqual({ fps: 30, durationSeconds: 8, focalLength: 85, aspectRatio: '9:16' })
    expect(stageDefaultsOf({ stageAspectRatio: 'custom:2.35:1' }).aspectRatio).toBe('custom:2.35:1')
  })

  it('falls back per field on illegal values', () => {
    const defaults = stageDefaultsOf({
      stageFps: 29,
      stageDurationSeconds: 999,
      stageFocalLength: 'abc',
      stageAspectRatio: 'wide',
    })
    expect(defaults.fps).toBe(STAGE_DEFAULTS.fps)
    expect(defaults.durationSeconds).toBe(STAGE_DURATION_RANGE.max)
    expect(defaults.focalLength).toBe(STAGE_DEFAULTS.focalLength)
    expect(defaults.aspectRatio).toBe(STAGE_DEFAULTS.aspectRatio)
    expect(stageDefaultsOf({ stageDurationSeconds: 0 }).durationSeconds).toBe(STAGE_DURATION_RANGE.min)
    expect(stageDefaultsOf({ stageFocalLength: 500 }).focalLength).toBe(STAGE_FOCAL_RANGE.max)
    expect(stageDefaultsOf({ stageAspectRatio: '0:9' }).aspectRatio).toBe(STAGE_DEFAULTS.aspectRatio)
  })
})
