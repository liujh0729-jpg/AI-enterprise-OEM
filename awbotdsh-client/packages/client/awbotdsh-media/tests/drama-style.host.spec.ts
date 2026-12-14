/**
 * 项目风格更新接口：画布 style 节点与项目设置的写入出口。
 * 取值范围与创建项目 / 创作设置一致，未出现的字段保持原值，保存后立即落盘。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CreationService } from '../src/service.ts'
import { defaultSettings } from '../src/settings.ts'
import { createProject, loadProject } from '../src/store.ts'
import type { DramaSettings } from '../src/types.ts'

const cleanup: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.()
})

/** One project workspace plus a service instance that only needs its settings. */
async function workspace(): Promise<{ dir: string; service: CreationService }> {
  const dir = await mkdtemp(join(tmpdir(), 'drama-style-'))
  cleanup.push(async () => rm(dir, { recursive: true, force: true }))
  await createProject(dir, { id: 'p1', source: '', aspectRatio: '9:16', targetEpisodes: 12, targetBeats: 18 })
  const service = Object.create(CreationService.prototype) as CreationService
  ;(service as unknown as { settings: DramaSettings }).settings = { ...defaultSettings(), workspaceDir: dir }
  return { dir, service }
}

describe('保存项目风格', () => {
  it('更新比例、集数、节拍与题材并立即保存', async () => {
    const { dir, service } = await workspace()
    const result = await service.saveStyleOf('p1', {
      projectId: 'p1',
      aspectRatio: '16:9',
      targetEpisodes: 24,
      targetBeats: 30,
      genre: '  悬疑反转  ',
    })
    expect(result.style).toEqual({
      aspectRatio: '16:9',
      targetEpisodes: 24,
      targetBeats: 30,
      genre: '悬疑反转',
      tone: '',
    })
    const saved = await loadProject(dir, 'p1')
    expect(saved.style).toMatchObject({ aspectRatio: '16:9', targetEpisodes: 24, targetBeats: 30, genre: '悬疑反转' })
    expect(typeof saved.updatedAt).toBe('string')
  })

  it('只传部分字段时其余风格保持原值', async () => {
    const { service } = await workspace()
    const result = await service.saveStyleOf('p1', { projectId: 'p1', genre: '都市' })
    expect(result.style).toMatchObject({ aspectRatio: '9:16', targetEpisodes: 12, targetBeats: 18, genre: '都市' })
    const untouched = await service.saveStyleOf('p1', { projectId: 'p1', aspectRatio: '', targetEpisodes: '', targetBeats: '' })
    expect(untouched.style).toMatchObject({ aspectRatio: '9:16', targetEpisodes: 12, targetBeats: 18 })
  })

  it('比例与数量的越界值被拒绝，且不写坏已有风格', async () => {
    const { dir, service } = await workspace()
    await expect(service.saveStyleOf('p1', { aspectRatio: '21:9' })).rejects.toThrow(/aspectRatio/)
    await expect(service.saveStyleOf('p1', { targetEpisodes: 0 })).rejects.toThrow(/targetEpisodes/)
    await expect(service.saveStyleOf('p1', { targetEpisodes: 201 })).rejects.toThrow(/targetEpisodes/)
    await expect(service.saveStyleOf('p1', { targetBeats: 3 })).rejects.toThrow(/targetBeats/)
    await expect(service.saveStyleOf('p1', { targetBeats: 81 })).rejects.toThrow(/targetBeats/)
    const saved = await loadProject(dir, 'p1')
    expect(saved.style).toMatchObject({ aspectRatio: '9:16', targetEpisodes: 12, targetBeats: 18 })
  })
})
