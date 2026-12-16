import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProjectId } from '../src/contract/ids.ts'
import type { StageDocument } from '../src/contract/stage.ts'
import { emptyStageDocument } from '../src/stage/domain/normalize.ts'
import { listStages, loadStage, removeStage, saveStage } from '../src/stage/adapters/stage-store.ts'

let workspace = ''
const projectId = 'demo-project'
const project = projectId as ProjectId

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'awbotdsh-stage-'))
  await mkdir(join(workspace, projectId), { recursive: true })
  await writeFile(join(workspace, projectId, 'project.json'), JSON.stringify({ id: projectId, title: 'Demo', episodes: [] }))
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

function document(id: string, title: string): StageDocument {
  const base = emptyStageDocument(project, id, '2026-12-14T00:00:00.000Z')
  return { ...base, title }
}

describe('stage store', () => {
  it('round-trips a document and refreshes updatedAt', async () => {
    const saved = await saveStage(workspace, document('stage_one', '第一台'))
    expect(saved.updatedAt).not.toBe('2026-12-14T00:00:00.000Z')
    const loaded = await loadStage(workspace, projectId, 'stage_one')
    expect(loaded?.title).toBe('第一台')
    expect(loaded?.shots).toHaveLength(1)
  })

  it('returns undefined for a missing stage and rejects unsafe ids', async () => {
    expect(await loadStage(workspace, projectId, 'stage_none')).toBeUndefined()
    await expect(loadStage(workspace, projectId, '../escape')).rejects.toThrow(/不合法/)
  })

  it('lists stages and reports broken files separately', async () => {
    await saveStage(workspace, document('stage_a', 'A'))
    await saveStage(workspace, document('stage_b', 'B'))
    await writeFile(join(workspace, projectId, 'stage', 'stage_bad.json'), '{not json')
    const { entries, broken } = await listStages(workspace, projectId)
    expect(entries.map(entry => entry.title).sort()).toEqual(['A', 'B'])
    expect(broken).toEqual(['stage_bad'])
  })

  it('removes a stage idempotently', async () => {
    await saveStage(workspace, document('stage_gone', 'G'))
    await removeStage(workspace, projectId, 'stage_gone')
    expect(await loadStage(workspace, projectId, 'stage_gone')).toBeUndefined()
    await expect(removeStage(workspace, projectId, 'stage_gone')).resolves.toBeUndefined()
  })
})
