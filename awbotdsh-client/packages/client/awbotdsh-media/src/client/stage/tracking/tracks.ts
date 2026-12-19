/**
 * 轨迹生命周期管理（显式状态类）。
 *
 * 每帧：把新观测交给已有轨迹，成功者追加观测，失败者累加 misses；
 * 达到上限先标记 lost，持续丢失则 retired。空位由新角点补种，
 * 补种点与现有活动点保持最小间距，避免同一局部纹理分裂出重叠轨迹。
 */

import type { CornerSet, Track, TrackManagerOptions, Vec2 } from './types.ts'

const DEFAULT_MAX_MISSES = 2
const DEFAULT_MIN_LENGTH = 3
const DEFAULT_BIRTH_DISTANCE = 5

/** 有状态的轨迹集合；每帧调用一次 `step`。 */
export class TrackManager {
  readonly tracks: Track[] = []
  private nextId = 0
  private readonly maxMisses: number
  private readonly minTrackLength: number
  private readonly birthDistance: number

  constructor(options: TrackManagerOptions = {}) {
    this.maxMisses = Math.max(1, Math.floor(options.maxMisses ?? DEFAULT_MAX_MISSES))
    this.minTrackLength = Math.max(2, Math.floor(options.minTrackLength ?? DEFAULT_MIN_LENGTH))
    this.birthDistance = Math.max(1, options.birthDistance ?? DEFAULT_BIRTH_DISTANCE)
  }

  /**
   * 推进一帧。
   *
   * @param frame 帧号
   * @param updated 与活动轨迹一一对应的跟踪结果；`ok` 为 false 表示本帧丢失
   * @param corners 本帧可用角点，用于补种新轨迹
   * @returns 本帧结束时活动轨迹的 id 列表
   */
  step(frame: number, updated: readonly { readonly ok: boolean; readonly point: Vec2 }[], corners: CornerSet): number[] {
    // 上一帧已标记 lost 的轨迹本帧无法再被跟踪，直接累计丢失次数。
    for (const track of this.tracks) {
      if (track.status !== 'lost') continue
      track.misses += 1
      if (track.misses >= this.maxMisses) track.status = 'retired'
    }
    let cursor = 0
    for (const track of this.tracks) {
      if (track.status !== 'active') continue
      const result = updated[cursor]
      cursor += 1
      if (result?.ok) {
        track.observations.push({ frame, x: result.point[0], y: result.point[1] })
        track.misses = 0
      } else {
        track.misses += 1
        track.status = track.misses >= this.maxMisses ? 'retired' : 'lost'
      }
    }
    this.spawn(frame, corners)
    return this.tracks.filter(track => track.status === 'active').map(track => track.id)
  }

  /** 用角点补种新轨迹，跳过与活动轨迹太近的位置。 */
  private spawn(frame: number, corners: CornerSet): void {
    const active = this.tracks.filter(track => track.status === 'active')
    const minSq = this.birthDistance * this.birthDistance
    const count = corners.points.length / 2
    for (let i = 0; i < count; i += 1) {
      const x = corners.points[i * 2] ?? 0
      const y = corners.points[i * 2 + 1] ?? 0
      let conflict = false
      for (const track of active) {
        const last = track.observations[track.observations.length - 1]
        if (!last) continue
        const dx = last.x - x
        const dy = last.y - y
        if (dx * dx + dy * dy < minSq) {
          conflict = true
          break
        }
      }
      if (conflict) continue
      const track: Track = { id: this.nextId, observations: [{ frame, x, y }], misses: 0, status: 'active' }
      this.nextId += 1
      this.tracks.push(track)
      active.push(track)
    }
  }

  /** 达到最短长度的轨迹（可用于两视图初始化）。 */
  goodTracks(): Track[] {
    return this.tracks.filter(track => track.status === 'active' && track.observations.length >= this.minTrackLength)
  }

  /** 清理已结束的轨迹，返回被清理的数量。 */
  prune(): number {
    const before = this.tracks.length
    const kept = this.tracks.filter(track => track.status !== 'retired')
    this.tracks.length = 0
    this.tracks.push(...kept)
    return before - kept.length
  }
}

/** 从若干轨迹中取指定帧的观测坐标；缺失返回 undefined。 */
export function observationAt(track: Track, frame: number): Vec2 | undefined {
  const hit = track.observations.find(item => item.frame === frame)
  return hit ? [hit.x, hit.y] : undefined
}
