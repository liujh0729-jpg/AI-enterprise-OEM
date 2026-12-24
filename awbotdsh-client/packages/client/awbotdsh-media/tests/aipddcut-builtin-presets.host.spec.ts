import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AipddCutService } from '../src/app/aipddcut-service.js'
import {
  createAutomationRecord,
  newAutomationId,
  normalizeAutomationInput,
  saveAutomationRecord,
} from '../src/tools/aipddcut/automation.js'
import { BUILTIN_PRESETS, builtinPresetById, listBuiltinPresets } from '../src/tools/aipddcut/builtin-presets.js'
import {
  applyPreset,
  createPresetFromProject,
  deletePreset,
  inspectPreset,
  listPresets,
  renamePreset,
} from '../src/tools/aipddcut/presets.js'
import { addClip, addText, createProject, loadProject } from '../src/tools/aipddcut/project.js'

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

async function seedProject(): Promise<string> {
  const image = join(home, 'cover.png')
  await writeFile(image, png(64, 64))
  const project = await createProject({ name: '预设来源' })
  await addClip(project.id, { path: image, kind: 'image', durationMs: 3000 })
  await addText(project.id, { text: '开场标题', durationMs: 2000, startMs: 0 })
  return project.id
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-aipddcut-builtin-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

describe('内置预设：结构与占位符', () => {
  it('内置 8 个预设，id 合法且互不重复', () => {
    expect(BUILTIN_PRESETS).toHaveLength(8)
    const ids = BUILTIN_PRESETS.map(preset => preset.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-z0-9][a-z0-9-]{3,80}$/)
    expect(builtinPresetById('builtin-opening-hook')?.name).toBe('开场钩子')
    expect(builtinPresetById('no-such-preset')).toBeUndefined()
    expect(builtinPresetById('')).toBeUndefined()
  })

  it('每个预设只有文字项，时间轴连续不重叠，durationUs 等于最后一项结束时间', () => {
    for (const preset of BUILTIN_PRESETS) {
      expect(preset.schemaVersion).toBe(1)
      expect(preset.width).toBe(1080)
      expect(preset.height).toBe(1920)
      expect(preset.fps).toBe(30)
      expect(preset.profile).toBe('jianying_pro_10')
      expect(preset.items.length).toBeGreaterThan(0)

      let cursor = 0
      for (const item of preset.items) {
        expect(item.kind).toBe('text')
        expect(item.track).toBe('')
        expect(item.startUs).toBe(cursor)
        expect(item.durationUs).toBeGreaterThan(0)
        if (item.kind !== 'text') throw new Error('内置预设只允许文字项')
        expect(item.fontSize).toBeGreaterThanOrEqual(40)
        expect(item.fontSize).toBeLessThanOrEqual(56)
        cursor += item.durationUs
      }
      expect(preset.durationUs).toBe(cursor)
    }
  })

  it('占位符与文字项一一对应，key 依次为 text1..textN', () => {
    for (const preset of BUILTIN_PRESETS) {
      expect(preset.placeholders.map(placeholder => placeholder.key))
        .toEqual(preset.items.map((_, index) => `text${index + 1}`))
      expect(preset.placeholders.map(placeholder => placeholder.kind).every(kind => kind === 'text')).toBe(true)
      for (const [index, placeholder] of preset.placeholders.entries()) {
        expect(placeholder.label.trim()).not.toBe('')
        expect(placeholder.defaultValue).toBe((preset.items[index] as { text: string }).text)
      }
    }
  })

  it('列举投影标记 builtin: true', () => {
    const listed = listBuiltinPresets()
    expect(listed.map(item => item.id)).toEqual(BUILTIN_PRESETS.map(preset => preset.id))
    expect(listed.every(item => item.builtin)).toBe(true)
    expect(listed.every(item => item.placeholderCount === item.itemCount)).toBe(true)
  })
})

describe('预设库：内置与用户预设合并', () => {
  it('内置预设排在前面，磁盘预设按更新时间跟在后面', async () => {
    const projectId = await seedProject()
    const custom = await createPresetFromProject({ projectId, name: '我的开场字卡', category: '开场' })

    const listed = await listPresets()
    expect(listed.slice(0, BUILTIN_PRESETS.length).map(item => item.id)).toEqual(BUILTIN_PRESETS.map(preset => preset.id))
    expect(listed.slice(0, BUILTIN_PRESETS.length).every(item => item.builtin)).toBe(true)
    const tail = listed.slice(BUILTIN_PRESETS.length)
    expect(tail.map(item => item.id)).toEqual([custom.id])
    expect(tail.every(item => ! item.builtin)).toBe(true)
  })

  it('inspect / apply 可直接解析内置预设', async () => {
    const inspected = await inspectPreset('builtin-opening-hook')
    expect(inspected.id).toBe('builtin-opening-hook')

    const applied = await applyPreset({ presetId: 'builtin-opening-hook', projectName: '内置预设项目' })
    expect(applied.added).toBe(2)
    expect(applied.warnings).toEqual([])
    const project = await loadProject(applied.projectId)
    const texts = project.items.filter(item => item.kind === 'text').map(item => (item as { text: string }).text)
    expect(texts).toContain('别再这样做了，90% 的人都踩过这个坑')
  })

  it('内置预设不能删除或重命名', async () => {
    await expect(deletePreset('builtin-opening-hook')).rejects.toThrow('内置预设不能删除')
    await expect(renamePreset('builtin-opening-hook', '新名字')).rejects.toThrow('内置预设不能重命名')
    await expect(inspectPreset('builtin-opening-hook')).resolves.toMatchObject({ id: 'builtin-opening-hook' })
  })

  it('用户预设仍可删除，且删除后不会回退成同名内置预设', async () => {
    const projectId = await seedProject()
    const custom = await createPresetFromProject({ projectId, name: '临时预设' })
    await deletePreset(custom.id)
    await expect(inspectPreset(custom.id)).rejects.toThrow(/不存在/)
    expect((await listPresets()).some(item => item.id === custom.id)).toBe(false)
  })
})

describe('预设动作：从自动化记录创建', () => {
  it('记录还没有项目时给出可操作的中文错误', async () => {
    const record = createAutomationRecord(newAutomationId(), normalizeAutomationInput({ brief: '测试主题' }))
    await saveAutomationRecord(record)
    const service = Object.create(AipddCutService.prototype) as AipddCutService
    await expect(service.aipddcutPresetAction({
      action: 'create_from_automation',
      automationId: record.id,
    })).rejects.toThrow('这次生成还没有可提取的项目，请等草稿生成完成后再保存为预设')
  })

  it('记录已有 AIPDDCut 项目时按项目提取预设', async () => {
    const projectId = await seedProject()
    const record = createAutomationRecord(newAutomationId(), normalizeAutomationInput({ brief: '测试主题' }))
    record.projectId = projectId
    await saveAutomationRecord(record)

    const service = Object.create(AipddCutService.prototype) as AipddCutService
    const result = await service.aipddcutPresetAction({
      action: 'create_from_automation',
      automationId: record.id,
      name: '自动化提取预设',
      category: '自动',
    }) as { ok: boolean; preset: { name: string; category: string; placeholders: Array<{ key: string }> } }
    expect(result.ok).toBe(true)
    expect(result.preset.name).toBe('自动化提取预设')
    expect(result.preset.category).toBe('自动')
    expect(result.preset.placeholders.map(item => item.key)).toEqual(['image1', 'text1'])
  })

  it('旧 create 缺少项目 id 时提示改用生成记录', async () => {
    const service = Object.create(AipddCutService.prototype) as AipddCutService
    await expect(service.aipddcutPresetAction({ action: 'create' }))
      .rejects.toThrow(/缺少 AIPDDCut 项目 id/)
  })
})
