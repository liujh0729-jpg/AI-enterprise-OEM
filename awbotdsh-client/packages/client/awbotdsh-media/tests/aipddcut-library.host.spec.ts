import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { saveProjectDraft } from '../src/tools/aipddcut/draft.js'
import {
  deleteDraft,
  duplicateDraft,
  draftsRoot,
  importDraft,
  inspectDraft,
  listDrafts,
  listTrashedDrafts,
  purgeDraft,
  renameDraft,
  restoreDraft,
  trashDraft,
} from '../src/tools/aipddcut/library.js'
import { editorDocumentFromDraft } from '../src/tools/aipddcut/editor-persist.js'
import { addClip, addText, createProject, loadProject } from '../src/tools/aipddcut/project.js'
import {
  applyPreset,
  createPresetFromProject,
  deletePreset,
  inspectPreset,
  listPresets,
} from '../src/tools/aipddcut/presets.js'
import { normalizeAutomationInput } from '../src/tools/aipddcut/automation.js'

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
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-aipddcut-lib-'))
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

  it('soft-deletes into Recently deleted, restores back, and purges permanently', async () => {
    const { projectId } = await seedProject()
    const project = await loadProject(projectId)
    const saved = await saveProjectDraft(project, { name: '回收测试', install: false })
    expect(saved.durationUs).toBeGreaterThan(0)

    const summary = await inspectDraft('回收测试')
    expect(summary.sizeBytes).toBeGreaterThan(0)

    await trashDraft('回收测试')
    expect((await listDrafts()).map(draft => draft.id)).not.toContain('回收测试')
    expect((await listTrashedDrafts()).map(item => item.id)).toContain('回收测试')
    expect((await listTrashedDrafts())[0]?.name).toBe('回收测试')

    const restored = await restoreDraft('回收测试')
    expect(restored.name).toBe('回收测试')
    expect((await listDrafts()).map(draft => draft.id)).toContain('回收测试')
    expect((await listTrashedDrafts()).map(item => item.id)).not.toContain('回收测试')

    await trashDraft('回收测试')
    await purgeDraft('回收测试')
    expect((await listTrashedDrafts()).map(item => item.id)).not.toContain('回收测试')
    expect((await listDrafts()).map(draft => draft.id)).not.toContain('回收测试')
  })

  it('converts a saved Jianying draft into an editable editor document', async () => {
    const { projectId } = await seedProject()
    const project = await loadProject(projectId)
    await saveProjectDraft(project, { name: '转文档', install: false })

    const document = await editorDocumentFromDraft('转文档')
    expect(document.id).toBe('')
    expect(document.name).toBe('转文档')
    expect(document.width).toBe(1080)
    expect(document.height).toBe(1920)
    expect(document.tracks.length).toBeGreaterThan(0)
    expect(document.clips.length).toBeGreaterThan(0)
    const kinds = document.clips.map(clip => clip.kind)
    expect(kinds).toContain('image')
    expect(kinds).toContain('text')
    expect(document.clips.some(clip => clip.text === '开场标题')).toBe(true)
    const videoLike = document.clips.find(clip => clip.kind !== 'text')
    expect(videoLike?.path).not.toBe('')
    expect(videoLike?.durationUs).toBeGreaterThanOrEqual(100_000)
    await expect(editorDocumentFromDraft('../escape')).rejects.toThrow(/无效/)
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
