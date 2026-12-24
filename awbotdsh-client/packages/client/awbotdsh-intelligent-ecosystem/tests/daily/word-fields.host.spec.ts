import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { WordService } from '../../src/daily/word-service.ts'

let dir = ''
let service: WordService

function makeLlm(): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: vi.fn(async () => ''),
    json: vi.fn(async () => ({})),
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'word-fields-'))
  service = new WordService({ llm: makeLlm(), knowledge: () => '', skill: async () => '' }, join(dir, 'word.json'))
  await service.init()
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('word field manager', () => {
  it('lists, edits and removes footnotes with their reference blocks', async () => {
    const doc = await service.create({ title: '域' })
    await service.importText(doc.id, { text: '第一段。\n第二段。', format: 'markdown' })
    const withNote = await service.addFootnote(doc.id, { text: '注释正文', index: 1 })
    const footnoteId = withNote.footnotes?.[0]?.id ?? ''
    const fields = service.fieldsOf(doc.id)
    expect(fields.footnotes).toHaveLength(1)
    expect(fields.footnotes[0]).toMatchObject({ footnoteId, number: 1, text: '注释正文' })
    const edited = await service.updateFootnote(doc.id, footnoteId, '改过的注释')
    expect(edited.footnotes?.[0]?.text).toBe('改过的注释')
    const removed = await service.removeFootnote(doc.id, footnoteId)
    expect(removed.footnotes).toBeUndefined()
    expect(removed.blocks.some(block => block.type === 'footnote-ref')).toBe(false)
  })

  it('renames a bookmark and keeps cross references pointing at it', async () => {
    const doc = await service.create({ title: '书签' })
    await service.addBookmark(doc.id, { name: 'Intro' })
    await service.addBookmark(doc.id, { name: 'SeeIntro', target: 'Intro', text: '见前文' })
    const renamed = await service.renameBookmark(doc.id, 'Intro', 'Chapter1')
    const bookmarks = renamed.blocks.filter(block => block.type === 'bookmark')
    expect(bookmarks.some(block => block.type === 'bookmark' && block.name === 'Chapter1' && !block.target)).toBe(true)
    expect(bookmarks.some(block => block.type === 'bookmark' && block.target === 'Chapter1')).toBe(true)
    await expect(service.renameBookmark(doc.id, 'Chapter1', 'SeeIntro')).rejects.toThrow('已存在')
  })
})
