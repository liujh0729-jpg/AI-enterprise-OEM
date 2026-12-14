import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { PipelineContext } from '../src/pipeline/content.ts'
import { enhanceEpisodes } from '../src/pipeline/media.ts'
import { createProject, episodeDir, saveProject } from '../src/store.ts'
import { defaultEpisodeStages } from '../src/types.ts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const processMocks = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: processMocks.spawn }))

const workspaces: string[] = []
let probeSize = '1920x1080'

beforeEach(() => {
  probeSize = '1920x1080'
  processMocks.spawn.mockImplementation((command: string) => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: vi.fn(() => true),
    })
    queueMicrotask(() => {
      if (command === 'ffprobe') child.stdout.emit('data', probeSize)
      child.emit('close', 0)
    })
    return child
  })
})

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => rm(workspace, { recursive: true, force: true })))
  vi.clearAllMocks()
})

async function fixture(): Promise<{ pipe: PipelineContext; enhanced: string }> {
  const workspace = await mkdtemp(join(tmpdir(), 'drama-enhance-test-'))
  workspaces.push(workspace)
  const project = await createProject(workspace, {
    id: 'enhance-test',
    title: 'Enhance test',
    source: 'source',
    aspectRatio: '9:16',
    targetEpisodes: 1,
    targetBeats: 4,
  })
  const now = new Date().toISOString()
  project.episodes.push({
    index: 1,
    title: 'Episode 1',
    summary: '',
    hook: '',
    keyEvents: [],
    story: '',
    beats: [],
    finalFile: 'ep001/final.mp4',
    stages: defaultEpisodeStages(),
    createdAt: now,
    updatedAt: now,
  })
  const pipe = {
    workspaceDir: workspace,
    project,
    llm: {} as PipelineContext['llm'],
    settings: {} as PipelineContext['settings'],
    ctx: {} as PipelineContext['ctx'],
    signal: new AbortController().signal,
    save: () => saveProject(workspace, project),
    progress() {},
    log() {},
  }
  return {
    pipe,
    enhanced: join(episodeDir(workspace, project.id, 1), 'final.enhanced.mp4'),
  }
}

describe('local film enhancement output state', () => {
  it('keeps the existing final file when the source already meets the target size', async () => {
    const { pipe } = await fixture()
    const result = await enhanceEpisodes(pipe, { engine: 'local', resolution: '1080p' }) as { results: Array<Record<string, unknown>> }

    expect(pipe.project.episodes[0]!.enhancedFile).toBe('ep001/final.mp4')
    expect(result.results[0]!.enhanced).toBe('ep001/final.mp4')
    expect(String(result.results[0]!.skipped)).toContain('无需放大')
    const saved = JSON.parse(await readFile(join(pipe.workspaceDir, 'enhance-test', 'project.json'), 'utf8')) as { episodes: Array<{ enhancedFile?: string }> }
    expect(saved.episodes[0]!.enhancedFile).toBe('ep001/final.mp4')
  })

  it('records an existing enhanced artifact when enhancement is skipped', async () => {
    const { pipe, enhanced } = await fixture()
    await mkdir(dirname(enhanced), { recursive: true })
    await writeFile(enhanced, 'existing artifact')
    const result = await enhanceEpisodes(pipe, { engine: 'local', resolution: '1080p' }) as { results: Array<Record<string, unknown>> }

    expect((await stat(enhanced)).isFile()).toBe(true)
    expect(pipe.project.episodes[0]!.enhancedFile).toBe('ep001/final.enhanced.mp4')
    expect(result.results[0]).toEqual({ episode: 1, enhanced: 'ep001/final.enhanced.mp4', skipped: true })
  })

  it('fails the task when ffmpeg cannot produce the enhanced film and keeps the failure detail', async () => {
    // ffmpeg 可用（-version 成功）但重编码失败：逐集失败不能只写进结果就返回成功。
    processMocks.spawn.mockImplementation((command: string, args: string[]) => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        kill: vi.fn(() => true),
      })
      queueMicrotask(() => {
        if (command === 'ffmpeg' && args[0] === '-version') {
          child.emit('close', 0)
          return
        }
        if (command === 'ffprobe') {
          child.stdout.emit('data', '640x360')
          child.emit('close', 0)
          return
        }
        child.stderr.emit('data', 'ffmpeg 增强失败')
        child.emit('close', 1)
      })
      return child
    })
    const { pipe } = await fixture()

    const error = await enhanceEpisodes(pipe, { engine: 'local', resolution: '1080p' }).catch((item: unknown) => item)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toMatch(/成片增强有 1 项失败/u)
    const details = (error as { details?: { results?: Array<Record<string, unknown>> } }).details
    expect(String(details?.results?.[0]?.error)).toContain('增强失败')
    // 失败集数不写 enhancedFile，原成片仍在。
    expect(pipe.project.episodes[0]!.enhancedFile).toBeUndefined()
    expect(pipe.project.episodes[0]!.finalFile).toBe('ep001/final.mp4')
  })
})
