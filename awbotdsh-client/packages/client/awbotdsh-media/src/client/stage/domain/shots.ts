/**
 * 3D 导演台镜头规则：上限、切换、新建、复制与删除（纯函数）。
 *
 * 语义对齐 MONOFORM：切换镜头前先把当前活动状态固化回镜头列表；
 * 新建镜头复制当前场景与光照，但关键帧与参考图为空；最后一个镜头不可删除。
 */

import { STAGE_MAX_SHOTS } from '../../../contract/stage.ts'
import type { StageDocument, StageShot } from '../../../contract/stage.ts'
import type { StageDefaults } from './defaults.ts'

export type ShotEditResult =
  | { readonly ok: true; readonly document: StageDocument }
  | { readonly ok: false; readonly reason: 'max-shots' | 'last-shot' | 'not-found' }

function replaceShots(document: StageDocument, shots: readonly StageShot[], activeShotId?: string): StageDocument {
  return {
    ...document,
    shots,
    activeShotId: activeShotId ?? document.activeShotId,
    updatedAt: new Date().toISOString(),
  }
}

export function activeShot(document: StageDocument): StageShot {
  const found = document.shots.find(shot => shot.id === document.activeShotId) ?? document.shots[0]
  if (!found) throw new Error('导演台必须至少有一个镜头')
  return found
}

/** 切换活动镜头；调用方须先把当前镜头状态写回文档。 */
export function switchShot(document: StageDocument, shotId: string): StageDocument {
  if (!document.shots.some(shot => shot.id === shotId)) return document
  return { ...document, activeShotId: shotId }
}

/** 新建镜头：复制当前场景与光照，关键帧与参考图为空。 */
export function addShot(document: StageDocument, name?: string): ShotEditResult {
  if (document.shots.length >= STAGE_MAX_SHOTS) return { ok: false, reason: 'max-shots' }
  const current = activeShot(document)
  const index = document.shots.length + 1
  const next: StageShot = {
    id: `shot-${String(index).padStart(2, '0')}-${Date.now().toString(36)}`,
    name: name?.trim() || `镜头 ${String(index).padStart(2, '0')}`,
    timeline: current.timeline,
    camera: current.camera,
    lighting: current.lighting,
    actors: current.actors,
    cameraTrack: [],
    actorTracks: {},
  }
  return { ok: true, document: replaceShots(document, [...document.shots, next], next.id) }
}

/**
 * 按设置默认新建镜头：时间轴与相机取 `defaults`，场景与光照仍复制当前镜头。
 *
 * 与 {@link addShot} 的区别只在初值来源：打开导演台时读了设置，新建镜头就用设置的
 * 帧率、时长、焦距与画幅，而不是沿用当前镜头的值。
 */
export function addShotWithDefaults(document: StageDocument, defaults: StageDefaults, name?: string): ShotEditResult {
  if (document.shots.length >= STAGE_MAX_SHOTS) return { ok: false, reason: 'max-shots' }
  const current = activeShot(document)
  const index = document.shots.length + 1
  const next: StageShot = {
    id: `shot-${String(index).padStart(2, '0')}-${Date.now().toString(36)}`,
    name: name?.trim() || `镜头 ${String(index).padStart(2, '0')}`,
    timeline: { ...current.timeline, fps: defaults.fps, durationSeconds: defaults.durationSeconds },
    camera: { ...current.camera, focalLength: defaults.focalLength, aspectRatio: defaults.aspectRatio },
    lighting: current.lighting,
    actors: current.actors,
    cameraTrack: [],
    actorTracks: {},
  }
  return { ok: true, document: replaceShots(document, [...document.shots, next], next.id) }
}

/** 复制镜头：连关键帧一起深拷贝，插到源镜头之后。 */
export function duplicateShot(document: StageDocument, shotId: string): ShotEditResult {
  if (document.shots.length >= STAGE_MAX_SHOTS) return { ok: false, reason: 'max-shots' }
  const index = document.shots.findIndex(shot => shot.id === shotId)
  if (index < 0) return { ok: false, reason: 'not-found' }
  const source = document.shots[index]
  if (!source) return { ok: false, reason: 'not-found' }
  const { thumbnailArtifactId: _thumbnail, ...rest } = source
  const copy: StageShot = {
    ...structuredClone(rest),
    id: `${source.id}-copy-${Date.now().toString(36)}`,
    name: `${source.name} 副本`.slice(0, 30),
  }
  const shots = [...document.shots.slice(0, index + 1), copy, ...document.shots.slice(index + 1)]
  return { ok: true, document: replaceShots(document, shots, copy.id) }
}

/** 删除镜头；最后一个镜头不可删除，删除活动镜头时回落到相邻镜头。 */
export function deleteShot(document: StageDocument, shotId: string): ShotEditResult {
  if (document.shots.length <= 1) return { ok: false, reason: 'last-shot' }
  const index = document.shots.findIndex(shot => shot.id === shotId)
  if (index < 0) return { ok: false, reason: 'not-found' }
  const shots = document.shots.filter(shot => shot.id !== shotId)
  const fallback = shots[Math.min(index, shots.length - 1)]
  const active = shotId === document.activeShotId && fallback
    ? fallback.id
    : document.activeShotId
  return { ok: true, document: replaceShots(document, shots, active) }
}
