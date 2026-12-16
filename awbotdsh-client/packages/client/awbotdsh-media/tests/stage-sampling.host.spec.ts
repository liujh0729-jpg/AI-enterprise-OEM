import { describe, expect, it } from 'vitest'
import type { StageActor, StageActorKeyframe, StageCamera, StageCameraKeyframe } from '../src/contract/stage.ts'
import {
  ease,
  lerpAngle,
  sampleActor,
  sampleCamera,
  segmentAmount,
} from '../src/stage/domain/sampling.ts'

const camera: StageCamera = {
  position: [0, 0, 0],
  rotation: [0, 0, 0],
  focalLength: 42,
  aspectRatio: '16:9',
}

const cameraKey = (frame: number, x: number, interpolation: StageCameraKeyframe['interpolation'] = 'smooth'): StageCameraKeyframe => ({
  frame,
  interpolation,
  position: [x, 0, 0],
  rotation: [0, 0, 0],
  focalLength: 42,
})

describe('stage sampling: interpolation rules', () => {
  it('ease is smoothstep and segmentAmount follows the left key', () => {
    expect(ease(0.5)).toBeCloseTo(0.5)
    expect(ease(0.25)).toBeCloseTo(0.15625)
    expect(segmentAmount({ interpolation: 'hold' }, 0.7)).toBe(0)
    expect(segmentAmount({ interpolation: 'linear' }, 0.7)).toBe(0.7)
    expect(segmentAmount({ interpolation: 'smooth' }, 0.25)).toBeCloseTo(ease(0.25))
    expect(segmentAmount(undefined, 0.25)).toBeCloseTo(ease(0.25))
  })

  it('lerpAngle takes the shortest arc across 0/2π', () => {
    const a = (350 * Math.PI) / 180
    const b = (10 * Math.PI) / 180
    const mid = (lerpAngle(a, b, 0.5) * 180) / Math.PI
    // 最短弧经过 360°/0°，归一化后应落在 0° 附近而不是 180°。
    const normalized = ((mid % 360) + 360) % 360
    expect(Math.min(normalized, 360 - normalized)).toBeLessThan(1)
  })
})

describe('stage sampling: camera track', () => {
  it('returns the fallback for an empty track', () => {
    expect(sampleCamera([], 10, camera)).toEqual(camera)
  })

  it('clamps before the first and after the last key', () => {
    const track = [cameraKey(5, 1), cameraKey(15, 3)]
    expect(sampleCamera(track, 0, camera).position[0]).toBe(1)
    expect(sampleCamera(track, 99, camera).position[0]).toBe(3)
  })

  it('returns exact keys and eases between them', () => {
    const track = [cameraKey(0, 0), cameraKey(10, 10)]
    expect(sampleCamera(track, 0, camera).position[0]).toBe(0)
    expect(sampleCamera(track, 10, camera).position[0]).toBe(10)
    // 中点：smoothstep(0.5)=0.5
    expect(sampleCamera(track, 5, camera).position[0]).toBeCloseTo(5)
    // 四分之一点：smoothstep(0.25)=0.15625 → 1.5625
    expect(sampleCamera(track, 2.5, camera).position[0]).toBeCloseTo(1.5625)
  })

  it('honors hold and linear from the left key', () => {
    const hold = [cameraKey(0, 0, 'hold'), cameraKey(10, 10)]
    expect(sampleCamera(hold, 5, camera).position[0]).toBe(0)
    const linear = [cameraKey(0, 0, 'linear'), cameraKey(10, 10)]
    expect(sampleCamera(linear, 2.5, camera).position[0]).toBeCloseTo(2.5)
  })

  it('ignores duplicate frames keeping the last', () => {
    const track = [cameraKey(0, 0), cameraKey(0, 7)]
    expect(sampleCamera(track, 0, camera).position[0]).toBe(7)
  })
})

describe('stage sampling: actor motion segments', () => {
  const actor: StageActor = {
    id: 'a1',
    name: '主角',
    kind: 'humanoid',
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    color: '#e8e3d8',
    pose: { clip: 'idle', phase: 0, continuousMotion: false, rigRoot: [0, 0, 0], joints: {} },
  }
  const clipDuration = (clip: string): number | undefined => (clip === 'walk' ? 1 : clip === 'idle' ? 2 : undefined)
  const actorKey = (frame: number, pose: string, phase: number, continuous: boolean): StageActorKeyframe => ({
    frame,
    interpolation: 'linear',
    position: [frame, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    pose,
    poseTime: phase,
    continuousMotion: continuous,
    rigRoot: [0, 0, 0],
    joints: {},
  })

  it('returns the actor defaults without keys', () => {
    const snapshot = sampleActor(actor, [], 0, 24, clipDuration)
    expect(snapshot.pose).toBe('idle')
    expect(snapshot.position).toEqual([0, 0, 0])
  })

  it('advances a looping clip phase continuously inside its motion segment', () => {
    // walk 从第 0 帧开始，clip 时长 1 秒；24fps 下第 12 帧相位应推进 0.5。
    const track = [actorKey(0, 'walk', 0, true)]
    const snapshot = sampleActor(actor, track, 12, 24, clipDuration)
    expect(snapshot.pose).toBe('walk')
    expect(snapshot.poseTime).toBeCloseTo(0.5)
    expect(snapshot.motionStartFrame).toBe(0)
  })

  it('restarts the segment when the pose state changes', () => {
    // 0–24 帧 walk（循环），24 帧起改为 idle（不循环）。
    const track = [actorKey(0, 'walk', 0, true), actorKey(24, 'idle', 0, false)]
    const idle = sampleActor(actor, track, 30, 24, clipDuration)
    expect(idle.pose).toBe('idle')
    expect(idle.poseTime).toBe(0)
    expect(idle.motionStartFrame).toBe(24)
  })

  it('does not advance phase when continuousMotion is off', () => {
    const track = [actorKey(0, 'walk', 0.3, false)]
    expect(sampleActor(actor, track, 12, 24, clipDuration).poseTime).toBe(0.3)
  })

  it('interpolates transform but keeps the left pose between keys', () => {
    const track = [actorKey(0, 'walk', 0, true), actorKey(10, 'walk', 0, true)]
    const mid = sampleActor(actor, track, 5, 24, clipDuration)
    expect(mid.position[0]).toBeCloseTo(5)
    expect(mid.pose).toBe('walk')
  })
})
