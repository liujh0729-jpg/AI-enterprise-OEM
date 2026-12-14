import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Provenance } from '../src/contract/artifact.ts'
import { newArtifactId, newJobId, newJobStepId, newProjectId, type ProjectId } from '../src/contract/ids.ts'
import { ARTIFACT_SCHEMA_VERSION } from '../src/library/artifact-store.ts'
import { ArtifactLibrary } from '../src/library/artifact-library.ts'

let workspaceDir = ''
let projectDir = ''
let projectId: ProjectId

beforeEach(async () => {
  workspaceDir = await mkdtemp(join(tmpdir(), 'awbotdsh-library-artifact-'))
  projectDir = join(workspaceDir, 'project')
  await mkdir(projectDir)
  await writeFile(join(projectDir, 'project.json'), '{}')
  projectId = newProjectId()
})

afterEach(async () => {
  await rm(workspaceDir, { recursive: true, force: true })
})

function pngBytes(width = 4, height = 3): Uint8Array {
  const bytes: number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  const pushU32BE = (value: number): void => {
    bytes.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
  }
  const pushAscii = (text: string): void => {
    for (const char of text) bytes.push(char.charCodeAt(0))
  }
  pushU32BE(13)
  pushAscii('IHDR')
  pushU32BE(width)
  pushU32BE(height)
  bytes.push(8, 6, 0, 0, 0)
  pushU32BE(0)
  pushU32BE(0)
  pushAscii('IEND')
  bytes.push(0xae, 0x42, 0x60, 0x82)
  return new Uint8Array(bytes)
}

function mp4Bytes(): Uint8Array {
  const bytes = new Uint8Array(32)
  bytes.set([0, 0, 0, 16], 0)
  bytes.set([...'ftyp'].map(char => char.charCodeAt(0)), 4)
  bytes.set([...'isom'].map(char => char.charCodeAt(0)), 8)
  bytes.set([...'mdat'].map(char => char.charCodeAt(0)), 24)
  return bytes
}

function provenance(): Provenance {
  return {
    provider: 'volc',
    model: 'image-v1',
    channel: 'host',
    paramsHash: 'sha256:params',
    promptHash: 'sha256:prompt',
    jobId: newJobId(),
    stepId: newJobStepId(),
  }
}

async function openLibrary(): Promise<ArtifactLibrary> {
  return ArtifactLibrary.open({ projectDir, now: () => new Date('2026-05-01T00:00:00.000Z') })
}

async function createImage(library: ArtifactLibrary, bytes = pngBytes()) {
  return library.createArtifact({ projectId, kind: 'image', provenance: provenance(), bytes })
}

describe('artifact library creation', () => {
  it('creates an immutable artifact with detected mime and size', async () => {
    const library = await openLibrary()
    const bytes = pngBytes(8, 6)
    const artifact = await createImage(library, bytes)

    expect(artifact.version.version).toBe(1)
    expect(artifact.version.createdAt).toBe('2026-05-01T00:00:00.000Z')
    expect(artifact).toMatchObject({ mime: 'image/png', bytes: bytes.length, width: 8, height: 6 })
    expect(artifact.file).toBe(`files/${artifact.artifactId}-v1.png`)
    expect(Object.isFrozen(artifact)).toBe(true)
    const read = await library.read(artifact.artifactId)
    expect([...read.bytes]).toEqual([...bytes])
  })

  it('rejects creation without complete provenance', async () => {
    const library = await openLibrary()
    await expect(
      library.createArtifact({
        projectId,
        kind: 'image',
        provenance: undefined as unknown as Provenance,
        bytes: pngBytes(),
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    await expect(
      library.createArtifact({
        projectId,
        kind: 'image',
        provenance: { ...provenance(), model: '  ' },
        bytes: pngBytes(),
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('rejects undecodable bytes and mismatched mime declarations', async () => {
    const library = await openLibrary()
    await expect(
      library.createArtifact({ projectId, kind: 'image', provenance: provenance(), bytes: new Uint8Array([1, 2, 3, 4]) }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    await expect(
      library.createArtifact({ projectId, kind: 'image', provenance: provenance(), bytes: mp4Bytes() }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    await expect(
      library.createArtifact({
        projectId,
        kind: 'image',
        provenance: provenance(),
        bytes: pngBytes(),
        mime: 'video/mp4',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })
})

describe('artifact library versions', () => {
  it('appends a new version without overwriting the previous file or primary', async () => {
    const library = await openLibrary()
    const first = await createImage(library)
    const group = await library.group({ projectId, slot: 'firstFrame', artifactIds: [first.artifactId] })
    await library.setPrimary(group.group.groupId, first.artifactId)

    const firstBytes = await readFile(join(projectDir, 'artifacts', first.file))
    const second = await library.commitVersion({
      supersedes: first.artifactId,
      provenance: provenance(),
      bytes: pngBytes(16, 9),
      groupId: group.group.groupId,
    })

    expect(second.artifactId).not.toBe(first.artifactId)
    expect(second.version.version).toBe(2)
    expect(second.version.supersedes).toBe(first.artifactId)
    expect(second.kind).toBe(first.kind)
    expect(second.projectId).toBe(first.projectId)
    expect(second.groupId).toBe(group.group.groupId)
    expect(second.width).toBe(16)

    expect([...(await readFile(join(projectDir, 'artifacts', first.file)))]).toEqual([...firstBytes])
    await expect(access(join(projectDir, 'artifacts', second.file))).resolves.toBeUndefined()

    const updated = await library.readGroup(group.group.groupId)
    expect(updated?.group.artifactIds).toEqual([first.artifactId, second.artifactId])
    expect(updated?.group.primaryArtifactId).toBe(first.artifactId)
  })
})

describe('artifact library groups', () => {
  it('adds candidates, auto-selects the first primary, and switches primary explicitly', async () => {
    const library = await openLibrary()
    const first = await createImage(library)
    const second = await createImage(library, pngBytes(2, 2))
    const created = await library.group({ projectId, slot: 'video' })
    expect(created.group).toMatchObject({ projectId, slot: 'video', artifactIds: [] })

    const one = await library.addToGroup(created.group.groupId, first.artifactId)
    expect(one.group.primaryArtifactId).toBe(first.artifactId)
    const two = await library.addToGroup(created.group.groupId, first.artifactId)
    expect(two.group.artifactIds).toEqual([first.artifactId])

    const three = await library.addToGroup(created.group.groupId, second.artifactId)
    expect(three.group.artifactIds).toEqual([first.artifactId, second.artifactId])
    expect(three.group.primaryArtifactId).toBe(first.artifactId)
    expect(three.revision).toBeGreaterThan(created.revision)

    const switched = await library.setPrimary(created.group.groupId, second.artifactId)
    expect(switched.group.primaryArtifactId).toBe(second.artifactId)
    expect(switched.revision).toBe(three.revision + 1)

    await expect(
      library.setPrimary(created.group.groupId, first.artifactId, { expectedRevision: switched.revision - 1 }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(
      library.setPrimary(created.group.groupId, newArtifactId()),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('rejects group membership for an artifact record without provenance', async () => {
    const library = await openLibrary()
    const artifactId = newArtifactId()
    await writeFile(
      join(projectDir, 'artifacts', 'records', `${artifactId}.json`),
      JSON.stringify({
        schemaVersion: ARTIFACT_SCHEMA_VERSION,
        artifact: {
          artifactId,
          projectId,
          kind: 'image',
          version: { version: 1, createdAt: '2026-05-01T00:00:00.000Z' },
          file: `files/${artifactId}-v1.png`,
          mime: 'image/png',
          bytes: 10,
          createdAt: '2026-05-01T00:00:00.000Z',
        },
      }),
    )

    const group = await library.group({ projectId, slot: 'thumbnail' })
    await expect(library.addToGroup(group.group.groupId, artifactId)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    await expect(library.group({ projectId, slot: 'thumbnail', artifactIds: [artifactId] }))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('serializes concurrent primary changes without losing updates', async () => {
    const library = await openLibrary()
    const first = await createImage(library)
    const second = await createImage(library, pngBytes(2, 2))
    const group = await library.group({
      projectId,
      slot: 'audio',
      artifactIds: [first.artifactId, second.artifactId],
      primaryArtifactId: first.artifactId,
    })

    const rounds = 12
    const views = await Promise.all(
      Array.from({ length: rounds }, (_value, index) => library.setPrimary(
        group.group.groupId,
        index % 2 === 0 ? first.artifactId : second.artifactId,
      )),
    )

    const revisions = views.map(view => view.revision)
    expect(new Set(revisions).size).toBe(rounds)
    expect(Math.max(...revisions)).toBe(group.revision + rounds)
    const final = await library.readGroup(group.group.groupId)
    expect(final?.revision).toBe(group.revision + rounds)
    expect([first.artifactId, second.artifactId]).toContain(final?.group.primaryArtifactId)
    expect(final?.group.artifactIds).toEqual([first.artifactId, second.artifactId])
  })

  it('refuses to remove a group that is still bound', async () => {
    const library = await openLibrary()
    const artifact = await createImage(library)
    const group = await library.group({ projectId, slot: 'export', artifactIds: [artifact.artifactId] })
    await library.setPrimary(group.group.groupId, artifact.artifactId)
    await library.bind({ key: `${projectId}:export`, groupId: group.group.groupId })

    await expect(library.removeGroup(group.group.groupId)).rejects.toMatchObject({ code: 'CONFLICT' })
    await library.unbind(`${projectId}:export`)
    await expect(library.removeGroup(group.group.groupId)).resolves.toBe(true)
  })
})

describe('artifact library bindings', () => {
  it('binds the group primary, reads it back, and unbinds idempotently', async () => {
    const library = await openLibrary()
    const artifact = await createImage(library)
    const group = await library.group({ projectId, slot: 'firstFrame', artifactIds: [artifact.artifactId] })
    await library.setPrimary(group.group.groupId, artifact.artifactId)

    const binding = await library.bind({ key: 'beat_1:firstFrame', groupId: group.group.groupId })
    expect(binding).toEqual({ groupId: group.group.groupId, primaryArtifactId: artifact.artifactId })
    expect(await library.readBinding('beat_1:firstFrame')).toEqual(binding)
    expect(await library.listBindings()).toHaveLength(1)

    await expect(library.unbind('beat_1:firstFrame')).resolves.toBe(true)
    await expect(library.unbind('beat_1:firstFrame')).resolves.toBe(false)
    expect(await library.readBinding('beat_1:firstFrame')).toBeUndefined()
  })

  it('refuses to bind a group without a primary or with a foreign primary', async () => {
    const library = await openLibrary()
    const artifact = await createImage(library)
    const other = await createImage(library, pngBytes(3, 3))
    const empty = await library.group({ projectId, slot: 'music' })
    await expect(library.bind({ key: 'beat_2:music', groupId: empty.group.groupId }))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED' })

    const group = await library.group({ projectId, slot: 'music', artifactIds: [artifact.artifactId] })
    await expect(
      library.bind({ key: 'beat_2:music', groupId: group.group.groupId, primaryArtifactId: other.artifactId }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('purges artifacts, groups and bindings together', async () => {
    const library = await openLibrary()
    const artifact = await createImage(library)
    const group = await library.group({ projectId, slot: 'export', artifactIds: [artifact.artifactId] })
    await library.setPrimary(group.group.groupId, artifact.artifactId)
    await library.bind({ key: `${projectId}:export`, groupId: group.group.groupId })

    await expect(library.purge()).resolves.toEqual({ artifacts: 1, groups: 1, bindings: 1 })
    expect(await library.listArtifacts()).toEqual([])
    expect(await library.listGroups()).toEqual([])
    await expect(library.read(artifact.artifactId)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})
