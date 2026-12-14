import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProject, loadCanvas, loadProject } from '../src/store.ts'

describe('画布布局', () => {
  it('新项目从空白画布开始，布局版本为 3', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'drama-canvas-layout-'))
    try {
      await createProject(workspace, {
        id: 'empty-canvas',
        title: '空画布项目',
        source: '',
        aspectRatio: '9:16',
        targetEpisodes: 1,
        targetBeats: 4,
      })
      const project = await loadProject(workspace, 'empty-canvas')
      expect(project.canvasLayoutVersion).toBe(3)
      expect(await loadCanvas(workspace, 'empty-canvas')).toEqual({})
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })
})
