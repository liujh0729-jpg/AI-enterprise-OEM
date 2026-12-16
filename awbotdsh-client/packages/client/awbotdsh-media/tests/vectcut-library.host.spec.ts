import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { saveProjectDraft } from '../src/tools/vectcut/draft.js'
import {
  deleteDraft,
  duplicateDraft,
  draftsRoot,
  importDraft,
  inspectDraft,
  listDrafts,
  renameDraft,
} from '../src/tools/vectcut/library.js'
import { addClip, addText, createProject, loadProject } from '../src/tools/vectcut/project.js'
import {
  applyPreset,
  createPresetFromProject,
  deletePreset,
  inspectPreset,
  listPresets,
} from '../src/tools/vectcut/presets.js'
import { normalizeAutomationInput } from '../src/tools/vectcut/automation.js'

let home = ''

function png(width = 2, height = 3): Buffer {
  const buffer = Buffer.alloc(33)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(buffer, 0)
  buffer.writeUInt32BE(13, 8)
  buffer.write('IHDR', 12, 'ascii')
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  return buffer
}

async function seedProject(): Promise<{ projectId: string; image: string }> {
  const image = join(home, 'cover.png')
  await writeFile(image, png(64, 64))
  const project = await createProject({ name: '模板测试' })
  await addClip(project.id, { path: image, kind: 'image', durationMs: 3000 })
  await addText(project.id, { text: '开场标题', durationMs: 2000, startMs: 0 })
  return { projectId: project.id, image }
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-vectcut-lib-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

describe('draft library', () => {
  it('lists saved drafts and supports rename, duplicate, delete and import', async () => {
    const { projectId } = await seedProject()
    const project = await loadProject(projectId)
    await saveProjectDraft(project, { name: '门店引流', install: false })

    const drafts = await listDrafts()
    expect(drafts.map(draft => draft.name)).toContain('门店引流')
    const summary = await inspectDraft('门店引流')
    expect(summary.width).toBe(1080)
    expect(summary.trackCount).toBeGreaterThan(0)
    expect(summary.issues).toEqual([])

    const renamed = await renameDraft('门店引流', '门店引流 2')
    expect(renamed.name).toBe('门店引流 2')

    const copy = await duplicateDraft('门店引流 2', '门店引流 副本')
    expect(copy.name).toBe('门店引流 副本')
    expect((await listDrafts()).length).toBe(2)

    await deleteDraft('门店引流 2')
    expect((await listDrafts()).length).toBe(1)

    const external = join(home, '外部草稿')
    await mkdir(external, { recursive: true })
    await writeFile(join(external, 'draft_info.json'), JSON.stringify({
      id: 'external', name: '外部草稿', duration: 2_000_000, canvas_config: { width: 720, height: 1280 },
      platform: { app_source: 'cc' }, tracks: [{ name: '空轨', type: 'video', segments: [] }], materials: {},
    }))
    const imported = await importDraft(external, '导入的草稿')
    expect(imported.width).toBe(720)
    expect(imported.issues.some(issue => issue.includes('空轨'))).toBe(true)
    expect((await listDrafts()).length).toBe(2)
    expect(draftsRoot()).toContain('drafts')
  })
})

describe('preset library', () => {
  it('extracts placeholders from a project and applies them with replacements', async () => {
    const { projectId, image } = await seedProject()
    const preset = await createPresetFromProject({ projectId, name: '开场字卡', category: '开场' })
    expect(preset.placeholders.map(item => item.key)).toEqual(['image1', 'text1'])

    const listed = await listPresets()
    expect(listed.map(item => item.name)).toContain('开场字卡')

    const applied = await applyPreset({
      presetId: preset.id,
      projectName: '新项目',
      replacements: { text1: '换了标题', image1: image },
    })
    expect(applied.added).toBe(2)
    const project = await loadProject(applied.projectId)
    expect(project.items.filter(item => item.kind === 'text').map(item => (item as { text?: string }).text)).toContain('换了标题')

    const inspected = await inspectPreset(preset.id)
    expect(inspected.category).toBe('开场')
    await deletePreset(preset.id)
    // 删除的只是用户预设：内置预设始终在列表里，按 builtin 标记区分。
    const remaining = await listPresets()
    expect(remaining.some(item => item.id === preset.id)).toBe(false)
    expect(remaining.every(item => item.builtin)).toBe(true)
  })
})

describe('featured templates', () => {
  it('fills defaults from the selected template', () => {
    const input = normalizeAutomationInput({ brief: '门店团购', templateId: 'store-tuangou' })
    expect(input.templateId).toBe('store-tuangou')
    expect(input.aspect).toBe('9:16')
    expect(input.style).toBe('voiceover')
    expect(input.targetDurationSec).toBe(15)
    expect(input.install).toBe(true)
  })
})
