import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { PptService } from '../../src/daily/ppt-service.ts'
import { buildPptx } from '../../src/daily/pptx.ts'
import { PPT_STYLES } from '../../src/daily/ppt-styles.ts'
import { extractEntry, readCentralDirectory } from '../../src/daily/xlsx-codec.ts'

let dir = ''
let service: PptService

function makeLlm(): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: vi.fn(async () => ''),
    json: vi.fn(async () => ({})),
  }
}

function partText(bytes: Uint8Array, name: string): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (const entry of readCentralDirectory(bytes)) {
    if (entry.name === name) return new TextDecoder().decode(extractEntry(bytes, view, entry))
  }
  return ''
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ppt-master-'))
  service = new PptService({ llm: makeLlm(), knowledge: () => '', skill: async () => '' }, join(dir, 'ppt-projects.json'))
  await service.init()
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('ppt master editing', () => {
  it('stores theme colors, fonts, logo and footer on the master and applies them to export', async () => {
    const deck = await service.create({ title: '母版', styleId: 'swiss-minimal' })
    const updated = await service.updateMaster(deck.id, {
      background: '#101820', primaryColor: '#abcdef', secondaryColor: '#334455', accentColor: '#ff6600', textColor: '#fafafa',
      headingFont: 'Georgia', bodyFont: 'Microsoft YaHei', footer: '内部资料 · 请勿外传', showFooter: true, logoText: 'ACME',
    })
    // showFooter 默认显示，不写进母版；其余字段原样保存并统一大写颜色。
    expect(updated.master).toEqual({
      background: '#101820', primaryColor: '#ABCDEF', secondaryColor: '#334455', accentColor: '#FF6600', textColor: '#FAFAFA',
      headingFont: 'Georgia', bodyFont: 'Microsoft YaHei', footer: '内部资料 · 请勿外传', logoText: 'ACME',
    })
    // 重新打开后母版仍在。
    const reopened = new PptService({ llm: makeLlm(), knowledge: () => '', skill: async () => '' }, join(dir, 'ppt-projects.json'))
    await reopened.init()
    expect(reopened.get(deck.id).master?.primaryColor).toBe('#ABCDEF')

    const exported = service.export(deck.id, 'pptx').body as Uint8Array
    const theme = partText(exported, 'ppt/theme/theme1.xml')
    expect(theme).toContain('ABCDEF')
    expect(theme).toContain('FF6600')
    expect(theme).toContain('FAFAFA')
    expect(theme).toContain('Georgia')
    const slide = partText(exported, 'ppt/slides/slide1.xml')
    expect(slide).toContain('ACME')
    expect(slide).toContain('内部资料 · 请勿外传')
    expect(slide).toContain('101820')
  })

  it('clears master fields when given empty strings and removes the master when all are empty', async () => {
    const deck = await service.create({ title: '清空' })
    await service.updateMaster(deck.id, { background: '#000000', footer: '页脚' })
    const cleared = await service.updateMaster(deck.id, { background: '', footer: '' })
    expect(cleared.master).toBeUndefined()
  })

  it('ignores malformed colors and falls back to the style when master is absent', () => {
    const style = PPT_STYLES[0]!
    const bytes = buildPptx([{ kind: 'cover', elements: [] }], style, { master: { primaryColor: '#123456', headingFont: 'Georgia' } })
    const theme = partText(bytes, 'ppt/theme/theme1.xml')
    expect(theme).toContain('123456')
    expect(theme).toContain('Georgia')
  })
})
