import { describe, expect, it } from 'vitest'
import { createBinding, type Binding } from '../src/contract/artifact.ts'
import { contractError, errorBody, isContractError } from '../src/contract/errors.ts'
import {
  ID_KINDS,
  idKindOf,
  isId,
  newArtifactGroupId,
  newArtifactId,
  newBeatId,
  newId,
  newProjectId,
  parseId,
  tryParseId,
} from '../src/contract/ids.ts'
import { SCHEMA_VERSION, type Beat, type BeatBindings } from '../src/contract/project.ts'

describe('contract ids', () => {
  it('generates branded ids with a kind-resolvable prefix', () => {
    const projectId = newProjectId()
    expect(projectId.startsWith('prj_')).toBe(true)
    expect(idKindOf(projectId)).toBe('project')
    expect(isId('project', projectId)).toBe(true)
    expect(isId('episode', projectId)).toBe(false)
  })

  it('round-trips every id kind through parseId', () => {
    for (const kind of ID_KINDS) {
      const id = newId(kind)
      expect(idKindOf(id)).toBe(kind)
      expect(parseId(kind, id)).toBe(id)
    }
  })

  it('rejects a mismatched or malformed id with a contract error', () => {
    const projectId = newProjectId()
    expect(tryParseId('job', projectId)).toBeUndefined()
    expect(tryParseId('project', 'prj_UPPER')).toBeUndefined()
    expect(tryParseId('project', 'prj_')).toBeUndefined()

    let thrown: unknown
    try {
      parseId('job', projectId, 'req-1')
    } catch (error) {
      thrown = error
    }
    expect(isContractError(thrown)).toBe(true)
    expect(thrown).toMatchObject({ code: 'INVALID_ID', requestId: 'req-1', retryable: false })
  })
})

describe('contract error envelope', () => {
  it('derives retryable from the code and keeps details', () => {
    const notFound = contractError({ code: 'NOT_FOUND', message: '缺少项目', requestId: 'req-2' })
    expect(notFound).toEqual({ code: 'NOT_FOUND', message: '缺少项目', requestId: 'req-2', retryable: false })

    const unavailable = contractError({ code: 'PROVIDER_UNAVAILABLE', message: '模型不可用', requestId: 'req-3' })
    expect(unavailable.retryable).toBe(true)

    const detailed = contractError({
      code: 'VALIDATION_FAILED',
      message: '字段缺失',
      requestId: 'req-4',
      retryable: true,
      details: { field: 'groupId' },
    })
    expect(detailed.retryable).toBe(true)
    expect(detailed.details).toEqual({ field: 'groupId' })
  })

  it('wraps the error as { error } and detects the envelope payload', () => {
    const error = contractError({ code: 'INTERNAL', message: '内部错误', requestId: 'req-5' })
    const body = errorBody(error)
    expect(Object.keys(body)).toEqual(['error'])
    expect(body.error).toBe(error)
    expect(isContractError(body.error)).toBe(true)
    expect(isContractError({ code: 'NOT_FOUND' })).toBe(false)
    expect(isContractError(null)).toBe(false)
  })
})

describe('beat binding shape', () => {
  it('binds by groupId and primaryArtifactId without file paths', () => {
    const groupId = newArtifactGroupId()
    const primaryArtifactId = newArtifactId()
    const binding: Binding = createBinding(groupId, primaryArtifactId)

    expect(Object.keys(binding).sort()).toEqual(['groupId', 'primaryArtifactId'])
    expect(binding.groupId).toBe(groupId)
    expect(parseId('artifact', binding.primaryArtifactId ?? '')).toBe(primaryArtifactId)

    const groupOnly = createBinding(groupId)
    expect(Object.keys(groupOnly)).toEqual(['groupId'])
    expect('primaryArtifactId' in groupOnly).toBe(false)
  })

  it('keeps identity in beatId while index only orders beats', () => {
    const bindings: BeatBindings = { firstFrame: createBinding(newArtifactGroupId()) }
    const beat: Beat = {
      beatId: newBeatId(),
      index: 0,
      narration: '旁白',
      scene: '街口',
      durationMs: 3200,
      bindings,
    }
    const moved: Beat = { ...beat, index: 7 }

    expect(moved.beatId).toBe(beat.beatId)
    expect(moved.index).not.toBe(beat.index)
    expect(parseId('beat', beat.beatId)).toBe(beat.beatId)
    expect(SCHEMA_VERSION).toBeGreaterThan(0)

    const serialized = JSON.stringify(beat)
    expect(serialized).not.toMatch(/"file"|"path"|"url"/)
    expect(Object.keys(beat).sort()).toEqual(
      ['beatId', 'bindings', 'durationMs', 'index', 'narration', 'scene'].sort(),
    )
  })
})
