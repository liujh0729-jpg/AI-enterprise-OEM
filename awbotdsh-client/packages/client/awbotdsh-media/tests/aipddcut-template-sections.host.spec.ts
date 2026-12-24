import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createCustomTemplate, customTemplateCoverFile, listCustomTemplates, sectionsOf, templateReferenceText } from '../src/tools/aipddcut/custom-templates.ts'

let work = ''

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'awbotdsh-templates-'))
})

afterEach(async () => {
  await rm(work, { recursive: true, force: true })
})

describe('template sections (melting a reference project into a template)', () => {
  it('normalizes {title, body} arrays and drops empty bodies', () => {
    const sections = sectionsOf([
      { title: '量参考', body: '先量参考片的弧顶高度。' },
      { title: '', body: '没有标题也给默认名。' },
      { title: '空', body: '   ' },
      { title: '坏值', body: 42 },
    ])
    expect(sections.map(section => section.title)).toEqual(['量参考', '参考 2'])
  })

  it('splits markdown text by headings', () => {
    const sections = sectionsOf('## 锁构图\n弧顶锁在 50.5%。\n## 配乐\n先出独奏再编排。')
    expect(sections).toEqual([
      { title: '锁构图', body: '弧顶锁在 50.5%。' },
      { title: '配乐', body: '先出独奏再编排。' },
    ])
  })

  it('caps each body and renders the reference text', () => {
    const sections = sectionsOf([{ title: '长', body: 'x'.repeat(10_000) }])
    expect(sections[0]?.body.length).toBe(8000)
    expect(templateReferenceText(sections)).toMatch(/^## 长\nx+$/u)
    expect(templateReferenceText([])).toBe('')
  })
})

describe('template cover (video or image, pick one)', () => {
  it('stores a cover video and exposes its file', async () => {
    const source = join(work, 'cover.mp4')
    await writeFile(source, Buffer.from('fake-video'))
    const template = await createCustomTemplate({ name: '带封面', coverKind: 'video', coverPath: source })
    expect(template.cover).toEqual({ kind: 'video', file: 'cover.mp4' })
    const file = await customTemplateCoverFile(template.id)
    expect(file?.kind).toBe('video')
    expect(file && existsSync(file.file)).toBe(true)
  })

  it('stores a cover image', async () => {
    const source = join(work, 'cover.png')
    await writeFile(source, Buffer.from('fake-image'))
    const template = await createCustomTemplate({ coverKind: 'image', coverPath: source })
    expect(template.cover?.kind).toBe('image')
  })

  it('rejects a mismatched kind and relative paths', async () => {
    const video = join(work, 'clip.mp4')
    await writeFile(video, Buffer.from('v'))
    await expect(createCustomTemplate({ coverKind: 'image', coverPath: video })).rejects.toThrow(/图片/)
    await expect(createCustomTemplate({ coverKind: 'video', coverPath: 'relative.mp4' })).rejects.toThrow(/绝对路径/)
  })

  it('round-trips sections through the template list', async () => {
    const created = await createCustomTemplate({ name: '熔炼', sections: [{ title: '方法', body: '先量再改。' }] })
    const listed = await listCustomTemplates()
    expect(listed.find(item => item.id === created.id)?.sections).toEqual([{ title: '方法', body: '先量再改。' }])
  })
})
