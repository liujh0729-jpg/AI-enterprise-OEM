import { describe, expect, it } from 'vitest'
import type { ProjectId } from '../src/contract/ids.ts'
import type { StageDocument } from '../src/contract/stage.ts'
import {
  DEFAULT_TIMELINE,
  emptyStageDocument,
  normalizeStageDocument,
  normalizeTimeline,
} from '../src/stage/domain/normalize.ts'
import { addShot, deleteShot, duplicateShot, switchShot } from '../src/stage/domain/shots.ts'
import { createSession, edit, flushHistory, redo, undo, HISTORY_LIMIT } from '../src/stage/domain/edit-session.ts'

const projectId = 'prj_test123' as ProjectId

describe('stage document normalization', () => {
  it('builds an empty document with one default shot', () => {
    const doc = emptyStageDocument(projectId, 'stage_abc', '2026-12-14T00:00:00.000Z')
    expect(doc.shots).toHaveLength(1)
    expect(doc.activeShotId).toBe(doc.shots[0]!.id)
    expect(doc.schemaVersion).toBe(2)
    // v2 增量字段在空文档上也有确定默认。
    expect(doc.scene).toEqual({ collections: [], objects: [] })
    expect(doc.animation).toEqual({ actions: {}, nlaTracks: [], drivers: [], markers: [] })
    expect(doc.renderSettings).toBeDefined()
  })

  it('clamps timeline values to their ranges', () => {
    // v2 路径：帧率自由数值、时长放宽；非法值仍回退默认。
    expect(normalizeTimeline({ fps: 29, durationSeconds: 999, loopPlayback: true }))
      .toEqual({ fps: 29, durationSeconds: 999, loopPlayback: true })
    expect(normalizeTimeline({ fps: 30, durationSeconds: 0 })).toMatchObject({ fps: 30, durationSeconds: 1 })
    expect(normalizeTimeline({ fps: 'abc', durationSeconds: -5 })).toMatchObject({ fps: DEFAULT_TIMELINE.fps, durationSeconds: 1 })
    // v1 语义保持不变：只接受预设帧率、时长上限 60 秒。
    expect(normalizeTimeline({ fps: 29, durationSeconds: 999 }, { legacyTimeline: true }))
      .toEqual({ fps: 24, durationSeconds: 60, loopPlayback: false })
  })

  it('rejects structurally unusable documents', () => {
    expect(normalizeStageDocument(null)).toBeUndefined()
    expect(normalizeStageDocument({ id: 'x' })).toBeUndefined()
    expect(normalizeStageDocument({ id: 'x', projectId: 'p', shots: [] })).toBeUndefined()
  })

  it('repairs a messy document instead of throwing', () => {
    const doc = normalizeStageDocument({
      id: 'stage_1',
      projectId: 'prj_1',
      activeShotId: 'missing',
      shots: [{ id: 'shot-a', timeline: { fps: 25, durationSeconds: 5 }, cameraTrack: [{ frame: -3 }, { frame: 9999 }, { frame: 1.6 }] }],
    })
    expect(doc).toBeDefined()
    expect(doc!.activeShotId).toBe('shot-a')
    const shot = doc!.shots[0]!
    expect(shot.cameraTrack.map((key: { frame: number }) => key.frame)).toEqual([0, 2, 125])
  })

  it('drops tracks for actors that no longer exist', () => {
    const doc = normalizeStageDocument({
      id: 'stage_1',
      projectId: 'prj_1',
      shots: [{ id: 'shot-a', actors: [], actorTracks: { ghost: [{ frame: 0 }] } }],
    })
    expect(doc!.shots[0]!.actorTracks).toEqual({})
  })
})

describe('stage shots', () => {
  const doc = emptyStageDocument(projectId, 'stage_abc')

  it('adds a shot copying the scene but clearing keys', () => {
    const result = addShot(doc)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.document.shots).toHaveLength(2)
    expect(result.document.activeShotId).toBe(result.document.shots[1]!.id)
    expect(result.document.shots[1]!.cameraTrack).toEqual([])
  })

  it('enforces the 30-shot limit', () => {
    let current = doc
    for (let index = 1; index < 30; index += 1) {
      const result = addShot(current)
      if (result.ok) current = result.document
    }
    expect(current.shots).toHaveLength(30)
    expect(addShot(current)).toEqual({ ok: false, reason: 'max-shots' })
  })

  it('duplicates a shot right after its source', () => {
    const result = duplicateShot(doc, doc.activeShotId)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.document.shots[1]!.name).toContain('副本')
    expect(result.document.activeShotId).toBe(result.document.shots[1]!.id)
  })

  it('never deletes the last shot and falls back to a neighbor', () => {
    expect(deleteShot(doc, doc.activeShotId)).toEqual({ ok: false, reason: 'last-shot' })
    const two = addShot(doc)
    if (!two.ok) throw new Error('setup failed')
    const removed = deleteShot(two.document, two.document.activeShotId)
    expect(removed.ok).toBe(true)
    if (!removed.ok) return
    expect(removed.document.shots).toHaveLength(1)
    expect(removed.document.activeShotId).toBe(removed.document.shots[0]!.id)
  })

  it('switches only to existing shots', () => {
    const two = addShot(doc)
    if (!two.ok) throw new Error('setup failed')
    expect(switchShot(two.document, doc.activeShotId).activeShotId).toBe(doc.activeShotId)
    expect(switchShot(two.document, 'nope')).toBe(two.document)
  })
})

describe('stage edit session history', () => {
  const doc = emptyStageDocument(projectId, 'stage_abc')
  const next = (base: StageDocument, title: string): StageDocument => ({ ...base, title })

  it('debounces pending snapshots until flushed', () => {
    let session = createSession(doc)
    session = edit(session, next(doc, 'A'), 1)
    expect(session.past).toHaveLength(0)
    session = flushHistory(session)
    expect(session.past).toHaveLength(1)
    expect(session.past[0]!.title).toBe(doc.title)
  })

  it('undo and redo round-trip without polluting history', () => {
    let session = createSession(doc)
    session = flushHistory(edit(session, next(doc, 'A'), 1))
    const undone = undo(session)
    expect(undone.document.title).toBe(doc.title)
    expect(undone.future).toHaveLength(1)
    const redone = redo(undone)
    expect(redone.document.title).toBe('A')
    expect(redone.future).toHaveLength(0)
  })

  it('caps history at the limit', () => {
    let session = createSession(doc)
    for (let index = 0; index < HISTORY_LIMIT + 10; index += 1) {
      session = flushHistory(edit(session, next(session.document, `T${index}`), index + 1))
    }
    expect(session.past.length).toBe(HISTORY_LIMIT)
  })

  it('undo with empty history is a no-op', () => {
    const session = createSession(doc)
    expect(undo(session).document).toBe(doc)
  })
})
