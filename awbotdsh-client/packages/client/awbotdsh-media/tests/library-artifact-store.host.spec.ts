import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { freezeArtifact, type Artifact } from '../src/contract/artifact.ts'
import { newArtifactId, newJobId, newJobStepId, newProjectId, type ProjectId } from '../src/contract/ids.ts'
import {
  ARTIFACT_SCHEMA_VERSION,
  ArtifactStore,
  artifactFileKey,
  assertKindMime,
  probeBytes,
} from '../src/library/artifact-store.ts'

let workspaceDir = ''
let projectDir = ''

beforeEach(async () => {
  workspaceDir = await mkdtemp(join(tmpdir(), 'awbotdsh-library-store-'))
  projectDir = join(workspaceDir, 'project')
  await mkdir(projectDir)
})

afterEach(async () => {
  await rm(workspaceDir, { recursive: true, force: true })
})

/** 结构完整的最小 PNG：签名 + IHDR + IEND，足以通过解码探测。 */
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
  bytes.set(new TextEncoder().encode('ftyp'), 4)
  bytes.set(new TextEncoder().encode('isom'), 8)
  bytes.set(new TextEncoder().encode('mdat'), 24)
  return bytes
}

/** 捕获同步抛出值，用于断言契约错误码（库内抛的是错误对象，不是 Error）。 */
function thrownBy(work: () => unknown): { code?: string } {
  try {
    work()
  } catch (error) {
    return error as { code?: string }
  }
  throw new Error('expected a synchronous throw')
}

function artifactOf(projectId: ProjectId, bytes: Uint8Array, mime = 'image/png'): Artifact {
  const artifactId = newArtifactId()
  return freezeArtifact({
    artifactId,
    projectId,
    kind: 'image',
    version: { version: 1, createdAt: '2026-01-01T00:00:00.000Z' },
    file: artifactFileKey(artifactId, 1, mime),
    mime,
    bytes: bytes.length,
    provenance: {
      provider: 'volc',
      model: 'image-v1',
      channel: 'host',
      paramsHash: 'sha256:params',
      promptHash: 'sha256:prompt',
      jobId: newJobId(),
      stepId: newJobStepId(),
    },
    createdAt: '2026-01-01T00:00:00.000Z',
  })
}

describe('artifact store probe', () => {
  it('detects MIME, size and dimensions from content', () => {
    const probe = probeBytes(pngBytes(7, 5))
    expect(probe).toMatchObject({ mime: 'image/png', width: 7, height: 5 })
    expect(probe.bytes).toBe(pngBytes(7, 5).length)
    expect(probeBytes(mp4Bytes()).mime).toBe('video/mp4')
    expect(probeBytes(new TextEncoder().encode('WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n')).mime).toBe('text/vtt')
  })

  it('rejects empty, undecodable and kind-mismatched payloads', () => {
    expect(thrownBy(() => probeBytes(new Uint8Array(0))).code).toBe('VALIDATION_FAILED')
    expect(thrownBy(() => probeBytes(new Uint8Array([0, 0, 0, 0]))).code).toBe('VALIDATION_FAILED')
    const truncated = pngBytes().subarray(0, 20)
    expect(thrownBy(() => probeBytes(truncated)).code).toBe('VALIDATION_FAILED')
    expect(thrownBy(() =>{  assertKindMime('video', 'image/png') }).code).toBe('VALIDATION_FAILED')
    // oxlint-disable-next-line typescript/no-confusing-void-expression -- 断言校验函数放行时什么也不返回
    expect(assertKindMime('image', 'image/png')).toBeUndefined()
  })
})

describe('artifact store commit and read', () => {
  it('commits a payload once and reads it back read-only', async () => {
    const store = await ArtifactStore.open(projectDir)
    const bytes = pngBytes()
    const artifact = artifactOf(newProjectId(), bytes)
    await store.commit(artifact, bytes)

    const read = await store.read(artifact.artifactId)
    expect(read.artifact.artifactId).toBe(artifact.artifactId)
    expect([...read.bytes]).toEqual([...bytes])
    expect(await store.listArtifacts()).toHaveLength(1)
  })

  it('never overwrites an existing payload or record', async () => {
    const store = await ArtifactStore.open(projectDir)
    const original = pngBytes(4, 3)
    const artifact = artifactOf(newProjectId(), original)
    await store.commit(artifact, original)

    const replacement = pngBytes(9, 9)
    await expect(store.commit(artifact, replacement)).rejects.toMatchObject({ code: 'CONFLICT' })

    const read = await store.read(artifact.artifactId)
    expect([...read.bytes]).toEqual([...original])
  })

  it('reports a missing artifact and a missing payload as NOT_FOUND', async () => {
    const store = await ArtifactStore.open(projectDir)
    const bytes = pngBytes()
    const artifact = artifactOf(newProjectId(), bytes)
    await expect(store.read(artifact.artifactId)).rejects.toMatchObject({ code: 'NOT_FOUND' })

    await store.commit(artifact, bytes)
    await rm(join(projectDir, 'artifacts', 'files', `${artifact.artifactId}-v1.png`))
    await expect(store.read(artifact.artifactId)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('rejects a record whose file key escapes the artifact root', async () => {
    const store = await ArtifactStore.open(projectDir)
    const bytes = pngBytes()
    const artifact = artifactOf(newProjectId(), bytes)
    await writeFile(join(workspaceDir, 'secret.png'), bytes)
    await writeFile(
      join(projectDir, 'artifacts', 'records', `${artifact.artifactId}.json`),
      JSON.stringify({
        schemaVersion: ARTIFACT_SCHEMA_VERSION,
        artifact: { ...artifact, file: '../secret.png' },
      }),
    )

    await expect(store.read(artifact.artifactId)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('rejects a junction inside the files directory that resolves outside the project', async () => {
    const store = await ArtifactStore.open(projectDir)
    const bytes = pngBytes()
    const artifact = artifactOf(newProjectId(), bytes)
    const outside = join(workspaceDir, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'secret.png'), bytes)
    await symlink(outside, join(projectDir, 'artifacts', 'files', 'linked'), 'junction')
    await writeFile(
      join(projectDir, 'artifacts', 'records', `${artifact.artifactId}.json`),
      JSON.stringify({
        schemaVersion: ARTIFACT_SCHEMA_VERSION,
        artifact: { ...artifact, file: 'files/linked/secret.png' },
      }),
    )

    await expect(store.read(artifact.artifactId)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('purges artifacts, groups and bindings without touching project files', async () => {
    const store = await ArtifactStore.open(projectDir)
    const bytes = pngBytes()
    const artifact = artifactOf(newProjectId(), bytes)
    await store.commit(artifact, bytes)
    await writeFile(join(projectDir, 'project.json'), '{}')

    await expect(store.purge()).resolves.toEqual({ artifacts: 1, groups: 0, bindings: 0 })
    await expect(store.read(artifact.artifactId)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(await store.listArtifacts()).toEqual([])
    expect(await readFile(join(projectDir, 'project.json'), 'utf8')).toBe('{}')
  })
})
