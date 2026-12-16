/**
 * 自媒体运营：素材登记 / 筛选 / 分页、拆解成功与缺模型、导出格式、路径脱敏。
 *
 * 用临时目录做本插件的营销数据根，模型用假的 LlmRunner 注入：
 * 测试只验证本插件的编排与存储，不触网、不读真实模型配置。
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CreatorService } from '../../src/awb-marketing/creatorhub/service.ts'
import { MaterialLibrary, kindOf } from '../../src/awb-marketing/creatorhub/materials.ts'
import { CreatorStore, creatorStoreFile } from '../../src/awb-marketing/creatorhub/store.ts'
import { presetOf, renderPreset } from '../../src/awb-marketing/creatorhub/presets.ts'
import { normalizeFormat, renderExport, toSrt } from '../../src/awb-marketing/creatorhub/export.ts'
import type { LlmRunner } from '../../src/awb-marketing/llm.ts'
import type { MarketingSettings } from '../../src/awb-marketing/types.ts'

const directories: string[] = []
const previousHome = process.env.DSH_HOME

const settings: MarketingSettings = {
  parserSelection: null,
  modelBindings: {},
  wechat: { appId: '', author: '', thumbMediaId: '' },
}

/** 记录调用的假模型：可见提示词，可配置为缺模型报错。 */
function fakeLlm (options: { fail?: string; reply?: string } = {}): LlmRunner & { calls: Array<{ system: string; user: string }> } {
  const calls: Array<{ system: string; user: string }> = []
  return {
    calls,
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => {
      if (options.fail) throw new Error(options.fail)
      return { provider: 'deepseek', model: 'deepseek-chat' }
    },
    complete: async (input) => {
      if (options.fail) throw new Error(options.fail)
      calls.push({ system: input.system, user: input.user })
      return options.reply ?? '【拆解结果】'
    },
    json: async (input) => {
      const text = await (fakeLlm(options).complete as (i: unknown) => Promise<string>)(input)
      return JSON.parse(text) as unknown
    },
  }
}

async function newHome (): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'creatorhub-'))
  directories.push(home)
  process.env.DSH_HOME = home
  return home
}

async function newService (llm?: LlmRunner): Promise<CreatorService> {
  await newHome()
  const ctx = new Context()
  return CreatorService.create(ctx, () => settings, { llm: llm ?? fakeLlm() })
}

beforeEach(async () => {
  await newHome()
})

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('creator materials', () => {
  it('classifies by extension and mime', () => {
    expect(kindOf('a.mp4')).toBe('video')
    expect(kindOf('a.MP3')).toBe('audio')
    expect(kindOf('a.png')).toBe('image')
    expect(kindOf('a.md')).toBe('text')
    expect(kindOf('a.docx')).toBe('document')
    expect(kindOf('a.bin', 'video/webm')).toBe('video')
    expect(kindOf('a.bin')).toBe('other')
  })

  it('registers uploads and pasted copy, then filters and pages', async () => {
    const store = new CreatorStore(creatorStoreFile())
    await store.init()
    const library = new MaterialLibrary(store)
    const bytes = Buffer.from('第一句。第二句。')
    const first = await library.register({ name: 'C:\\Users\\me\\口播.txt', mime: 'text/plain', data: bytes.toString('base64') })
    // 文件名只保留最后一段，不保存目录。
    expect(first.fileName).toBe('口播.txt')
    expect(first.title).toBe('口播')
    expect(first.kind).toBe('text')
    expect(first.text).toBe('第一句。第二句。')
    expect(first.textStatus).toBe('READY')
    await library.register({ name: '粘贴.txt', text: '粘贴的文案', source: 'CONTENT' })
    await library.register({ name: '片段.mp4', mime: 'video/mp4', data: Buffer.from('fake-video').toString('base64') })
    await library.register({ name: '空的.txt' }).catch(() => undefined)

    expect(library.list({}).total).toBe(3)
    expect(library.list({ kind: 'video' }).items.map(row => row.kind)).toEqual(['video'])
    expect(library.list({ source: 'CONTENT' }).total).toBe(1)
    expect(library.list({ keyword: '粘贴' }).total).toBe(1)
    const page = library.list({ pageSize: 2, page: 2 })
    expect(page).toMatchObject({ total: 3, page: 2, pages: 2 })
    expect(page.items).toHaveLength(1)
    // 时间范围：未来起点筛掉全部。
    expect(library.list({ from: new Date(Date.now() + 86_400_000).toISOString() }).total).toBe(0)

    await library.remove(first.id)
    expect(library.list({}).total).toBe(2)
  })

  it('rejects oversized and empty uploads with actionable errors', async () => {
    const store = new CreatorStore(creatorStoreFile())
    await store.init()
    const library = new MaterialLibrary(store)
    await expect(library.register({ name: 'a.txt' })).rejects.toThrow('请上传文件或粘贴文案')
    await expect(library.register({ name: 'a.txt', text: '   ' })).rejects.toThrow('粘贴的文案为空')
    await expect(library.register({ name: 'big.mp4', data: Buffer.alloc(65 * 1024 * 1024).toString('base64') }))
      .rejects.toThrow('64 MB 上限')
  })

  it('persists across service instances and hides absolute paths', async () => {
    const service = await newService()
    await service.register({ name: '/home/user/clip.mp4', mime: 'video/mp4', data: Buffer.from('v').toString('base64') })
    const list = await service.materials({}) as { items: Array<Record<string, unknown>> }
    const row = list.items[0]
    expect(row?.fileName).toBe('clip.mp4')
    expect(JSON.stringify(row)).not.toContain('/home/user')
    const preview = await service.material(Number(row?.id)) as Record<string, unknown>
    expect(preview.file).toMatchObject({ name: 'clip.mp4' })
    // 数据文件里也没有绝对路径。
    const raw = await readFile(join(process.env.DSH_HOME as string, 'awbotdsh-ecosystem', 'marketing', 'creatorhub.json'), 'utf8')
    expect(raw).not.toContain('/home/user')
  })
})

describe('creator analyze', () => {
  it('renders presets and breaks copy down through the injected model', async () => {
    const llm = fakeLlm({ reply: '## 拆解\n- 钩子：一句' })
    const service = await newService(llm)
    const material = await service.register({ name: '稿.txt', text: '大家好，今天聊聊选品。' })
    const result = await service.analyze({ materialId: material.id, preset: 'viral-structure', extra: '保留原句' })
    expect(result.result).toContain('拆解')
    expect(result.presetLabel).toBe('爆款结构拆解')
    expect(result.model).toBe('deepseek/deepseek-chat')
    expect(llm.calls).toHaveLength(1)
    expect(llm.calls[0]?.user).toContain('大家好，今天聊聊选品。')
    expect(llm.calls[0]?.user).toContain('补充指令：保留原句')
    expect(presetOf('storyboard')?.label).toBe('分镜脚本')
    // 没有补充指令时不会追加「补充指令：」这一行。
    expect(renderPreset(presetOf('oral-polish')!, '原文', '').user).not.toMatch(/补充指令：\S/)
  })

  it('reports a missing model with an actionable hint', async () => {
    const llm = fakeLlm({ fail: '尚未配置文本模型：请到「设置 → 模型」选择默认模型后重试' })
    const service = await newService(llm)
    await expect(service.analyze({ text: '一段文案', preset: 'oral-polish' }))
      .rejects.toThrow('设置 → 模型')
  })

  it('rejects empty copy, unknown presets and empty material text', async () => {
    const service = await newService()
    await expect(service.analyze({ text: '  ', preset: 'oral-polish' })).rejects.toThrow('文案为空')
    await expect(service.analyze({ text: '文案', preset: 'nope' })).rejects.toThrow('未知的拆解模板')
    const clip = await service.register({ name: 'a.mp4', mime: 'video/mp4', data: Buffer.from('v').toString('base64') })
    await expect(service.analyze({ materialId: clip.id, preset: 'oral-polish' })).rejects.toThrow('还没有文本')
  })

  it('saves, edits and deletes content assets', async () => {
    const service = await newService()
    const asset = await service.saveAsset({ preset: 'oral-polish', result: '成品文案', sourceText: '原文', model: 'deepseek/deepseek-chat' })
    expect(asset.presetLabel).toBe('口播精校')
    const updated = await service.updateAsset(asset.id, { title: '新标题', result: '改后的文案' })
    expect(updated).toMatchObject({ title: '新标题', result: '改后的文案' })
    expect(await service.assets()).toHaveLength(1)
    await service.removeAsset(asset.id)
    expect(await service.assets()).toHaveLength(0)
    await expect(service.saveAsset({ result: ' ' })).rejects.toThrow('拆解结果为空')
  })
})

describe('creator export', () => {
  it('renders txt / srt / md / json', () => {
    const text = '第一句。第二句！'
    expect(renderExport('txt', { title: '标题', text }).content).toBe(`${text}\n`)
    const srt = renderExport('srt', { title: '标题', text }).content
    expect(srt).toContain('1\n00:00:00,000 --> ')
    expect(srt).toContain('第二句！')
    expect(toSrt('短句。')).toContain('--> 00:00:01,000')
    expect(renderExport('md', { title: '标题', text, presetLabel: '口播精校' }).content).toContain('- 模板：口播精校')
    const json = JSON.parse(renderExport('json', { title: '标题', text }).content) as Record<string, unknown>
    expect(json).toMatchObject({ title: '标题', text })
    expect(renderExport('txt', { title: 'a/b:c', text }).fileName).toBe('a_b_c.txt')
  })

  it('rejects unknown formats and empty content', () => {
    expect(normalizeFormat('MD')).toBe('md')
    expect(() => normalizeFormat('doc')).toThrow('不支持的导出格式')
    expect(() => renderExport('txt', { title: 'x', text: ' ' })).toThrow('没有可导出的内容')
  })

  it('exports a saved asset through the service', async () => {
    const service = await newService()
    const asset = await service.saveAsset({ preset: 'storyboard', result: '| 镜号 |\n| 1 |' })
    const file = await service.export({ assetId: asset.id, format: 'srt' })
    expect(file.fileName.endsWith('.srt')).toBe(true)
    expect(file.content).toContain('| 镜号 |')
  })
})
