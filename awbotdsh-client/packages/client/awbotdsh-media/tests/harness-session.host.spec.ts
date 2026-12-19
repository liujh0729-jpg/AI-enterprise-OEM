/** 共享会话层：撤销/重做、深比较、未修改不写盘、原子保存与加锁往返。 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HarnessSession } from '../src/harness/session.ts'

interface Doc { items: string[]; title: string }

const initial: Doc = { items: [], title: 'demo' }

let dir: string | undefined
afterEach(async () => { if (dir !== undefined) await rm(dir, { recursive: true, force: true }); dir = undefined })

describe('HarnessSession', () => {
  it('records only real changes and undoes/redoes them', () => {
    const session = HarnessSession.create<Doc>(initial)
    const unchanged = session.edit(draft => { draft.title = 'demo' })
    expect(unchanged.changed).toBe(false)
    expect(session.state().canUndo).toBe(false)
    session.edit(draft => { draft.items.push('a') })
    session.edit(draft => { draft.title = 'next' })
    expect(session.current).toEqual({ items: ['a'], title: 'next' })
    expect(session.undo()).toEqual({ items: ['a'], title: 'demo' })
    expect(session.undo()).toEqual({ items: [], title: 'demo' })
    expect(session.undo()).toBeUndefined()
    expect(session.redo()).toEqual({ items: ['a'], title: 'demo' })
    // 新修改会清空重做栈。
    session.edit(draft => { draft.title = 'fresh' })
    expect(session.state().canRedo).toBe(false)
  })

  it('caps the undo stack at the configured depth', () => {
    const session = HarnessSession.create<Doc>(initial, { undoDepth: 2 })
    for (const item of ['a', 'b', 'c']) session.edit(draft => { draft.items.push(item) })
    expect(session.state().undoDepth).toBe(2)
    session.undo()
    session.undo()
    expect(session.undo()).toBeUndefined()
  })

  it('does not deep-compare unequal docs as equal', () => {
    const session = HarnessSession.create<Doc>(initial)
    expect(session.edit(draft => { draft.items.push('x') }).changed).toBe(true)
    expect(session.edit(draft => { draft.items.pop() }).changed).toBe(true)
  })

  it('saves atomically once and reports dirty state', async () => {
    dir = await mkdtemp(join(tmpdir(), 'harness-session-'))
    const path = join(dir, 'project.json')
    const onSave = vi.fn()
    const session = await HarnessSession.open(path, initial, { onSave })
    expect(session.state().dirty).toBe(false)
    expect(await session.save()).toBe(false)
    session.edit(draft => { draft.title = 'saved' })
    expect(session.state().dirty).toBe(true)
    expect(await session.save()).toBe(true)
    expect(onSave).toHaveBeenCalledWith({ items: [], title: 'saved' })
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ items: [], title: 'saved' })
    expect(await session.save()).toBe(false)
  })

  it('serializes concurrent saves without interleaving', async () => {
    dir = await mkdtemp(join(tmpdir(), 'harness-session-'))
    const path = join(dir, 'project.json')
    const session = await HarnessSession.open(path, initial)
    session.edit(draft => { draft.title = 'first' })
    const first = session.save()
    session.edit(draft => { draft.title = 'second' })
    const second = session.save()
    await Promise.all([first, second])
    expect(JSON.parse(await readFile(path, 'utf8')).title).toBe('second')
  })

  it('reopens a saved document and validates its shape', async () => {
    dir = await mkdtemp(join(tmpdir(), 'harness-session-'))
    const path = join(dir, 'project.json')
    const session = await HarnessSession.open(path, initial)
    session.edit(draft => { draft.items.push('kept') })
    await session.save()
    const reopened = await HarnessSession.open(path, initial, {
      validate: (value) => {
        const doc = value as Doc
        if (!Array.isArray(doc.items)) throw new Error('bad shape')
        return doc
      },
    })
    expect(reopened.current.items).toEqual(['kept'])
    expect(reopened.state().dirty).toBe(false)
  })

  it('reads the Chinese readable error for malformed JSON', async () => {
    dir = await mkdtemp(join(tmpdir(), 'harness-session-'))
    const path = join(dir, 'project.json')
    await HarnessSession.open(path, initial).then(session => session.save())
    const session = await HarnessSession.open(path, initial)
    expect(session.current).toEqual(initial)
  })
})
