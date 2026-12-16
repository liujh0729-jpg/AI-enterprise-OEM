import { describe, expect, it } from 'vitest'
import type { StageCamera, StageDocument, StageShot } from '../src/contract/stage.ts'
import { emptyStageDocument } from '../src/stage/domain/normalize.ts'
import {
  applyTimeline, captureCameraKeyframe, copyKeyframe, deleteKeyframe, maxKeyframeFrame,
  moveKeyframe, pasteKeyframe, setKeyframeInterpolation, switchShotPersisting,
} from '../src/stage/domain/keyframes.ts'
import { addActor, duplicateActor, removeActor, resetActorTransform, updateActor } from '../src/stage/domain/scene.ts'

const camera: StageCamera = { position: [0, 1, 5], rotation: [0, 0, 0], focalLength: 35, aspectRatio: '16:9' }

function document(): StageDocument {
  return emptyStageDocument('prj_1' as StageDocument['projectId'], 'stage_1', '2026-12-14T00:00:00.000Z')
}

function shot(doc: StageDocument): StageShot {
  const first = doc.shots[0]
  if (!first) throw new Error('shot missing')
  return first
}

describe('stage keyframes', () => {
  it('captures, replaces and sorts camera keys keeping interpolation', () => {
    let current = shot(document())
    current = captureCameraKeyframe(current, 10, camera, 'linear')
    current = captureCameraKeyframe(current, 2, camera)
    current = captureCameraKeyframe(current, 10, { ...camera, focalLength: 50 })
    expect(current.cameraTrack.map(key => key.frame)).toEqual([2, 10])
    expect(current.cameraTrack[1]?.focalLength).toBe(50)
    expect(current.cameraTrack[1]?.interpolation).toBe('linear')
  })

  it('deletes, moves and re-interpolates keys', () => {
    let current = captureCameraKeyframe(shot(document()), 5, camera)
    current = captureCameraKeyframe(current, 9, camera)
    current = moveKeyframe(current, { kind: 'camera', frame: 5 }, 9)
    expect(current.cameraTrack.map(key => key.frame)).toEqual([9])
    current = setKeyframeInterpolation(current, { kind: 'camera', frame: 9 }, 'hold')
    expect(current.cameraTrack[0]?.interpolation).toBe('hold')
    current = deleteKeyframe(current, { kind: 'camera', frame: 9 })
    expect(current.cameraTrack).toEqual([])
  })

  it('copies and pastes camera keys to the current frame', () => {
    let current = captureCameraKeyframe(shot(document()), 3, { ...camera, focalLength: 85 })
    const clipboard = copyKeyframe(current, { kind: 'camera', frame: 3 })
    expect(clipboard).not.toBeNull()
    if (!clipboard) return
    current = pasteKeyframe(current, clipboard, 12)
    expect(current.cameraTrack.map(key => [key.frame, key.focalLength])).toEqual([[3, 85], [12, 85]])
  })

  it('rejects shrinking the timeline below the last keyframe', () => {
    const current = captureCameraKeyframe(shot(document()), 100, camera)
    expect(maxKeyframeFrame(current)).toBe(100)
    const rejected = applyTimeline(current, { durationSeconds: 2 })
    expect(rejected.ok).toBe(false)
    if (rejected.ok) return
    expect(rejected.requiredSeconds).toBe(Math.ceil(100 / current.timeline.fps))
    const accepted = applyTimeline(current, { durationSeconds: 10 })
    expect(accepted.ok).toBe(true)
  })

  it('persists a thumbnail when switching shots', () => {
    const doc = document()
    const switched = switchShotPersisting(doc, doc.activeShotId, 'art_thumb' as never)
    expect(switched.shots[0]?.thumbnailArtifactId).toBe('art_thumb')
  })
})

describe('stage scene edits', () => {
  it('adds, duplicates and removes actors with track cascade', () => {
    let doc = addActor(document(), 'humanoid')
    const actor = shot(doc).actors[0]
    if (!actor) throw new Error('actor missing')
    expect(actor.kind).toBe('humanoid')
    doc = { ...doc, shots: [{ ...shot(doc), actorTracks: { [actor.id]: [{ frame: 0, interpolation: 'smooth', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], pose: 'idle', poseTime: 0, continuousMotion: false, rigRoot: [0, 0, 0], joints: {} }] } }] }
    doc = duplicateActor(doc, actor.id)
    const copy = shot(doc).actors[1]
    if (!copy) throw new Error('copy missing')
    expect(copy.name).toContain('副本')
    expect(shot(doc).actorTracks[copy.id]?.[0]?.position[0]).toBeCloseTo(0.6)
    doc = removeActor(doc, actor.id)
    expect(shot(doc).actorTracks[actor.id]).toBeUndefined()
    expect(shot(doc).actors).toHaveLength(1)
  })

  it('updates fields and resets transforms', () => {
    let doc = addActor(document(), 'primitive')
    const id = shot(doc).actors[0]?.id ?? ''
    doc = updateActor(doc, id, { position: [2, 3, 4], rotation: [1, 2, 3], scale: [2, 2, 2] })
    doc = resetActorTransform(doc, id, 'rotation')
    expect(shot(doc).actors[0]?.rotation).toEqual([0, 0, 0])
    doc = resetActorTransform(doc, id, 'ground')
    expect(shot(doc).actors[0]?.position[1]).toBeCloseTo(1)
  })

  it('unique-ifies duplicate names', () => {
    let doc = addActor(document(), 'primitive')
    doc = addActor(doc, 'primitive')
    const names = shot(doc).actors.map(actor => actor.name)
    expect(new Set(names).size).toBe(names.length)
  })
})
