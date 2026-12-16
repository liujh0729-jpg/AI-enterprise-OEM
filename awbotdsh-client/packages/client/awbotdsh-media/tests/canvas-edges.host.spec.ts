/**
 * canvas.json 连线持久化：
 * - schemaVersion 2 信封同时带 positions 与 edges（[[from, to], ...]）；
 * - 旧版（裸表 / schemaVersion 1）没有 edges，读取为 null（面板沿用默认主链）；
 * - 只移动节点（不带 edges）的保存保留已有连线，null 明确回到默认态；
 * - 自环、重复、非法 id 与超上限在写入时清洗。
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ProjectService } from '../src/app/project-service.ts'
import type { DramaDeps } from '../src/app/deps.ts'
import { JobProjects } from '../src/jobs-adapters.ts'
import { defaultSettings } from '../src/settings.ts'
import {
  createProject,
  loadCanvas,
  loadCanvasDocument,
  projectDir,
  saveCanvas,
  saveCanvasDocument,
} from '../src/store.ts'
import { CANVAS_EDGE_LIMIT, CANVAS_SCHEMA_VERSION } from '../src/types.ts'

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-canvas-edges-'))
})
afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function rawCanvas(id: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(projectDir(workspace, id), 'canvas.json'), 'utf8')) as Record<string, unknown>
}

describe('连线持久化', () => {
  it('保存连线后写入 schemaVersion 2 信封，重载得到同一张边表', async () => {
    await saveCanvasDocument(workspace, 'edges', { a: { x: 1, y: 2 } }, [['a', 'b'], ['b', 'c']])
    const raw = await rawCanvas('edges')
    expect(raw.schemaVersion).toBe(CANVAS_SCHEMA_VERSION)
    expect(raw.positions).toEqual({ a: { x: 1, y: 2 } })
    expect(raw.edges).toEqual([['a', 'b'], ['b', 'c']])
    expect(await loadCanvasDocument(workspace, 'edges')).toEqual({
      positions: { a: { x: 1, y: 2 } },
      edges: [['a', 'b'], ['b', 'c']],
    })
  })

  it('只保存位置（不带 edges）保留已有连线，null 明确回到默认态', async () => {
    await saveCanvasDocument(workspace, 'edges', { a: { x: 1, y: 1 } }, [['a', 'b']])
    await saveCanvasDocument(workspace, 'edges', { a: { x: 10, y: 10 } })
    expect((await loadCanvasDocument(workspace, 'edges')).edges).toEqual([['a', 'b']])
    expect((await rawCanvas('edges')).positions).toEqual({ a: { x: 10, y: 10 } })

    await saveCanvasDocument(workspace, 'edges', { a: { x: 10, y: 10 } }, null)
    expect(await rawCanvas('edges')).toMatchObject({ edges: null })
    expect((await loadCanvasDocument(workspace, 'edges')).edges).toBeNull()
  })

  it('旧文件没有 edges 字段时读取为 null（面板沿用默认主链），裸表同样兼容', async () => {
    const dir = projectDir(workspace, 'old')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'canvas.json'), JSON.stringify({ schemaVersion: 1, positions: { a: { x: 1, y: 2 } } }), 'utf8')
    expect(await loadCanvasDocument(workspace, 'old')).toEqual({ positions: { a: { x: 1, y: 2 } }, edges: null })
    expect(await loadCanvas(workspace, 'old')).toEqual({ a: { x: 1, y: 2 } })

    await writeFile(join(dir, 'canvas.json'), JSON.stringify({ a: { x: 3, y: 4 } }), 'utf8')
    expect(await loadCanvasDocument(workspace, 'old')).toEqual({ positions: { a: { x: 3, y: 4 } }, edges: null })
  })

  it('写入时清洗：丢弃自环、重复、非法 id，并截断到上限', async () => {
    const dirty = [
      ['a', 'a'],
      ['a', 'b'],
      ['a', 'b'],
      ['Bad', 'b'],
      ['a', 'b-c'],
      ['a'],
      ['a', 3],
    ]
    const saved = await saveCanvasDocument(workspace, 'clean', {}, dirty)
    expect(saved.edges).toEqual([['a', 'b'], ['a', 'b-c']])

    const many: string[][] = []
    for (let index = 0; index < CANVAS_EDGE_LIMIT + 20; index += 1) {
      many.push([`a${index}`, `b${index}`])
    }
    const capped = await saveCanvasDocument(workspace, 'cap', {}, many)
    expect(capped.edges).toHaveLength(CANVAS_EDGE_LIMIT)
    expect((await loadCanvasDocument(workspace, 'cap')).edges).toHaveLength(CANVAS_EDGE_LIMIT)
  })

  it('saveCanvas 兼容入口仍只返回坐标，且文件保持旧信封形状', async () => {
    const positions = await saveCanvas(workspace, 'compat', { a: { x: 1.4, y: 2.6 } })
    expect(positions).toEqual({ a: { x: 1, y: 3 } })
    const raw = await rawCanvas('compat')
    expect(raw).toEqual({ schemaVersion: CANVAS_SCHEMA_VERSION, positions: { a: { x: 1, y: 3 } } })
    expect('edges' in raw).toBe(false)
  })
})

describe('项目详情的连线读取', () => {
  function serviceFor(): ProjectService {
    const settings = { ...defaultSettings(), workspaceDir: workspace }
    const deps = {
      ctx: { get: () => undefined } as unknown as Context,
      jobs: undefined,
      jobProjects: new JobProjects(),
      llm: {},
      toolbox: {},
      currentSettings: () => settings,
      replaceSettings: () => undefined,
      host: {},
    } as unknown as DramaDeps
    return new ProjectService(deps)
  }

  it('详情与 canvasOf 都返回 edges，旧项目为 null', async () => {
    await createProject(workspace, {
      id: 'detail',
      title: '连线详情',
      source: '',
      aspectRatio: '16:9',
      targetEpisodes: 1,
      targetBeats: 1,
    })
    const service = serviceFor()
    expect((await service.projectDetail('detail')).canvasEdges).toBeNull()
    expect((await service.canvasOf('detail')).edges).toBeNull()

    await saveCanvasDocument(workspace, 'detail', { a: { x: 1, y: 2 } }, [['a', 'b']])
    expect((await service.projectDetail('detail')).canvasEdges).toEqual([['a', 'b']])
    expect(await service.canvasOf('detail')).toEqual({
      projectId: 'detail',
      positions: { a: { x: 1, y: 2 } },
      edges: [['a', 'b']],
    })
  })

  it('保存接口：位置写入保留已有连线，显式 edges 覆盖', async () => {
    await createProject(workspace, {
      id: 'write',
      title: '连线写入',
      source: '',
      aspectRatio: '16:9',
      targetEpisodes: 1,
      targetBeats: 1,
    })
    const service = serviceFor()
    await service.saveCanvasOf('write', { a: { x: 1, y: 1 } }, 3, [['a', 'b']])
    await service.saveCanvasOf('write', { a: { x: 5, y: 5 } }, 3)
    expect((await service.canvasOf('write')).edges).toEqual([['a', 'b']])
    await service.saveCanvasOf('write', { a: { x: 5, y: 5 } }, 3, null)
    expect((await service.canvasOf('write')).edges).toBeNull()
  })
})
