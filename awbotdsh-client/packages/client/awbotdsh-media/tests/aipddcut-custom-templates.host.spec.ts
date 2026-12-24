import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createCustomTemplate,
  customTemplatesRoot,
  deleteCustomTemplate,
  listCustomTemplates,
  renameCustomTemplate,
} from '../src/tools/aipddcut/custom-templates.js'

let home = ''

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-aipddcut-templates-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

describe('我的模板：持久化 CRUD', () => {
  it('创建后落盘到 templates/<id>/template.json，并在列表里标记 source: custom', async () => {
    const created = await createCustomTemplate({
      name: '门店开业口播',
      type: 'voiceover',
      brief: '开业当天讲清优惠、位置和营业时间，结尾引导到店。',
      aspect: '9:16',
      targetDurationSec: 30,
      mediaHint: '门店实拍 3-5 段',
    })
    expect(created.id).toMatch(/^tmpl-[0-9a-f]{12}$/)
    expect(created.style).toBe('voiceover')
    expect(created.aspect).toBe('9:16')
    expect(customTemplatesRoot()).toBe(join(home, 'awbotdsh-aipddcut', 'templates'))

    const raw = JSON.parse(await readFile(join(customTemplatesRoot(), created.id, 'template.json'), 'utf8')) as {
      schemaVersion: number
      id: string
    }
    expect(raw.schemaVersion).toBe(1)
    expect(raw.id).toBe(created.id)

    const listed = await listCustomTemplates()
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({
      id: created.id,
      name: '门店开业口播',
      type: 'voiceover',
      style: 'voiceover',
      source: 'custom',
    })
    expect(listed[0]?.description.startsWith('开业当天讲清优惠')).toBe(true)
  })

  it('重命名与删除生效，删除后列表为空', async () => {
    const first = await createCustomTemplate({ type: 'storyboard', name: '图文模板' })
    const second = await createCustomTemplate({ type: 'montage', name: '混剪模板' })

    const renamed = await renameCustomTemplate(first.id, '图文模板 2')
    expect(renamed.name).toBe('图文模板 2')

    const listed = await listCustomTemplates()
    expect(listed.map(item => item.name)).toContain('图文模板 2')
    expect(listed.map(item => item.name)).toContain('混剪模板')
    expect(listed.map(item => item.id).sort()).toEqual([first.id, second.id].sort())

    await deleteCustomTemplate(second.id)
    const remaining = await listCustomTemplates()
    expect(remaining.map(item => item.id)).toEqual([first.id])
    await expect(deleteCustomTemplate(second.id)).rejects.toThrow(/不存在/)
  })

  it('非法参数回退默认值：类型、画幅、时长与名称', async () => {
    const created = await createCustomTemplate({
      name: '   ',
      type: 'unknown-type',
      aspect: '2:1',
      targetDurationSec: 99_999,
    })
    expect(created.type).toBe('voiceover')
    expect(created.style).toBe('voiceover')
    expect(created.name).toBe('我的口播模板')
    expect(created.aspect).toBe('9:16')
    expect(created.targetDurationSec).toBe(1800)
    expect(created.brief).toBe('')
    expect(created.mediaHint).toBe('')

    const tooShort = await createCustomTemplate({ type: 'montage', targetDurationSec: 1 })
    expect(tooShort.targetDurationSec).toBe(5)
    expect(tooShort.name).toBe('我的混剪模板')

    const shortened = await createCustomTemplate({
      type: 'storyboard',
      brief: '字'.repeat(9000),
      mediaHint: '图'.repeat(300),
    })
    expect(shortened.brief.length).toBe(8000)
    expect(shortened.mediaHint.length).toBe(200)
    expect(shortened.name).toBe('我的图文模板')
  })

  it('无 brief 时 description 用名称 + 类型说明；有 brief 时截前 80 字', async () => {
    const withoutBrief = await createCustomTemplate({ type: 'montage', name: '旅行混剪' })
    const afterFirst = await listCustomTemplates()
    const plain = afterFirst.find(item => item.id === withoutBrief.id)
    expect(plain?.description).toContain('旅行混剪')
    expect(plain?.description).toContain('混剪')

    const withBrief = await createCustomTemplate({ type: 'voiceover', brief: '字'.repeat(200) })
    expect(withoutBrief.id).not.toBe(withBrief.id)
    const reloaded = await listCustomTemplates()
    expect(reloaded.find(item => item.id === withBrief.id)?.description.length).toBe(80)
  })

  it('id 越界与非法格式一律拒绝', async () => {
    await expect(deleteCustomTemplate('../evil')).rejects.toThrow('模板标识无效')
    await expect(renameCustomTemplate('../../etc/passwd', 'x')).rejects.toThrow('模板标识无效')
    await expect(deleteCustomTemplate('')).rejects.toThrow('模板标识无效')
    await expect(deleteCustomTemplate('tmpl-000000000000')).rejects.toThrow(/不存在/)
  })
})
