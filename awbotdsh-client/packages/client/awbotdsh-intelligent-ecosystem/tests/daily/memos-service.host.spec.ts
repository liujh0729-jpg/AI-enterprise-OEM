import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MemoService } from '../../src/daily/memos-service.ts'

let dir = ''
let service: MemoService

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daily-memos-'))
  service = new MemoService(join(dir, 'memos.json'), join(dir, 'files'))
  await service.init()
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('memo service', () => {
  it('creates a memo, derives #tags, and lists it', async () => {
    const memo = await service.create({ content: '周三前把报价单发给张总 #客户 #待办' })
    expect(memo.id).toBe(1)
    expect(memo.tags).toEqual(expect.arrayContaining(['客户', '待办']))
    const state = service.list()
    expect(state.total).toBe(1)
    expect(state.tags.map(tag => tag.tag).sort()).toEqual(['客户', '待办'].sort())
  })

  it('rejects an empty memo', async () => {
    await expect(service.create({ content: '   ' })).rejects.toThrow()
  })

  it('updates content, pins, archives and keeps tags in sync', async () => {
    const memo = await service.create({ content: '初稿 #甲' })
    const pinned = await service.update(memo.id, { pinned: true })
    expect(pinned.pinned).toBe(true)
    const edited = await service.update(memo.id, { content: '改过的内容 #乙' })
    expect(edited.tags).toEqual(['乙'])
    const archived = await service.update(memo.id, { archived: true })
    expect(archived.archived).toBe(true)
    expect(service.list().archived).toBe(1)
  })

  it('toggles reactions and removes the memo', async () => {
    const memo = await service.create({ content: '聊聊 #产品' })
    const liked = await service.toggleReaction(memo.id, '👍')
    expect(liked.reactions.find(item => item.emoji === '👍')).toMatchObject({ count: 1, reacted: true })
    const unliked = await service.toggleReaction(memo.id, '👍')
    // 再点一次即撤销：计数归零的表情直接移除，不留 0 计数条目。
    expect(unliked.reactions.find(item => item.emoji === '👍')).toBeUndefined()
    await service.remove(memo.id)
    expect(service.list().total).toBe(0)
    await expect(service.remove(memo.id)).rejects.toThrow()
  })

  it('stores an attachment and rejects invalid base64', async () => {
    const attachment = await service.addAttachment({ name: 'note.txt', mime: 'text/plain', base64: 'aGVsbG8=' })
    expect(attachment.name).toBe('note.txt')
    expect(attachment.size).toBe(5)
    await expect(service.addAttachment({ name: 'bad.bin', base64: '!!!' })).rejects.toThrow()
  })
})
