/**
 * 3D 导演台默认设置：把持久化设置（`/api/drama/state` 的 settings）收成一份纯数据。
 *
 * 只读不写：已有导演台文档不被覆盖，默认值只用于「新建导演台 / 新建镜头」的初值。
 * 缺字段、类型不对或越界时逐项回退契约默认（见 `normalize.ts` 的 DEFAULT_TIMELINE /
 * DEFAULT_CAMERA 与 `contract/stage.ts` 的范围常量），调用方无需再校验。
 */

import { STAGE_DURATION_RANGE, STAGE_FOCAL_RANGE, STAGE_FPS_OPTIONS } from '../../../contract/stage.ts'
import type { StageDocument, StageFps } from '../../../contract/stage.ts'
import { DEFAULT_CAMERA, DEFAULT_TIMELINE } from './normalize.ts'

/** 导演台新建时的初值；字段与设置一一对应。 */
export interface StageDefaults {
  readonly fps: StageFps
  readonly durationSeconds: number
  readonly focalLength: number
  readonly aspectRatio: string
}

/** 契约默认：设置缺失或读取失败时使用。 */
export const STAGE_DEFAULTS: StageDefaults = {
  fps: DEFAULT_TIMELINE.fps,
  durationSeconds: DEFAULT_TIMELINE.durationSeconds,
  focalLength: DEFAULT_CAMERA.focalLength,
  aspectRatio: DEFAULT_CAMERA.aspectRatio,
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

const numberOr = (value: unknown, fallback: number): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function fpsOf(value: unknown): StageFps {
  const parsed = Number(value)
  return (STAGE_FPS_OPTIONS as readonly number[]).includes(parsed) ? parsed as StageFps : STAGE_DEFAULTS.fps
}

function aspectOf(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : ''
  const match = /^(?:custom:)?(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/u.exec(text)
  if (!match || Number(match[1]) <= 0 || Number(match[2]) <= 0) return STAGE_DEFAULTS.aspectRatio
  return text.slice(0, 20)
}

/**
 * 从设置对象收出导演台默认值。
 *
 * @param settings - 宿主 settings 原文（未知形状）；缺省即全部回退契约默认。
 * @returns 已钳制到合法范围的初值；永远不抛异常。
 */
export function stageDefaultsOf(settings: unknown): StageDefaults {
  const input = settings && typeof settings === 'object' && !Array.isArray(settings)
    ? settings as Record<string, unknown>
    : {}
  return {
    fps: fpsOf(input.stageFps),
    durationSeconds: clamp(
      Math.round(numberOr(input.stageDurationSeconds, STAGE_DEFAULTS.durationSeconds)),
      STAGE_DURATION_RANGE.min,
      STAGE_DURATION_RANGE.max,
    ),
    focalLength: clamp(
      Math.round(numberOr(input.stageFocalLength, STAGE_DEFAULTS.focalLength)),
      STAGE_FOCAL_RANGE.min,
      STAGE_FOCAL_RANGE.max,
    ),
    aspectRatio: aspectOf(input.stageAspectRatio),
  }
}

/**
 * 把默认值写进刚创建的导演台文档（时间轴 + 活动镜头的相机）。
 *
 * 只用于新建：已存在的文档必须原样打开，调用方不得对加载的文档调用本函数。
 *
 * @param document - 新建出来的文档（通常只有一个默认镜头）。
 * @param defaults - {@link stageDefaultsOf} 的结果。
 * @returns 新文档；原文档不被修改。
 */
export function withStageDefaults(document: StageDocument, defaults: StageDefaults): StageDocument {
  const shots = document.shots.map(shot => shot.id === document.activeShotId
    ? {
      ...shot,
      timeline: { ...shot.timeline, fps: defaults.fps, durationSeconds: defaults.durationSeconds },
      camera: { ...shot.camera, focalLength: defaults.focalLength, aspectRatio: defaults.aspectRatio },
    }
    : shot)
  return {
    ...document,
    timeline: { ...document.timeline, fps: defaults.fps, durationSeconds: defaults.durationSeconds },
    shots,
  }
}
