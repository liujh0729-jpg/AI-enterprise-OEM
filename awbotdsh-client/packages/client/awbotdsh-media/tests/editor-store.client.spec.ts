import { describe, expect, it, vi } from 'vitest'
import { createEditorStore, EDITOR_HISTORY_LIMIT } from '../src/client/editor/editor-store.ts'
import type { EditorDoc } from '../src/client/editor/types.ts'

/** 只需要可区分的文档身份；空图层避免依赖 canvas。 */
function docOf(name: string): EditorDoc {
  return { name, width: 10, height: 10, layers: [], groups: [], activeLayerId: null }
}

describe('editor store: document/view/selection ownership', () => {
  it('starts empty with no history and no dirty flag', () => {
    const store = createEditorStore()
    const snapshot = store.getSnapshot()
    expect(snapshot.document).toBeNull()
    expect(snapshot.selection).toBeNull()
    expect(snapshot.view).toEqual({ zoom: 1, panX: 0, panY: 0 })
    expect(snapshot.historyIndex).toBe(-1)
    expect(snapshot.historyLength).toBe(0)
    expect(snapshot.canUndo).toBe(false)
    expect(snapshot.canRedo).toBe(false)
    expect(snapshot.dirty).toBe(false)
    expect(snapshot.revision).toBe(0)
  })

  it('keeps one stable snapshot reference until the next publish', () => {
    const store = createEditorStore()
    const first = store.getSnapshot()
    expect(store.getSnapshot()).toBe(first)
    store.setView({ zoom: 2, panX: 4, panY: 5 })
    expect(store.getSnapshot()).not.toBe(first)
    expect(store.getSnapshot()).toBe(store.getSnapshot())
    expect(store.getView()).toEqual({ zoom: 2, panX: 4, panY: 5 })
  })

  it('publishes document, selection and view writes to every subscriber', () => {
    const store = createEditorStore()
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)

    store.setDocument(docOf('a'))
    store.setSelection({ shape: 'rect', x: 0, y: 0, width: 4, height: 4 })
    store.patchView({ zoom: 1.5 })

    expect(listener).toHaveBeenCalledTimes(3)
    expect(store.getDocument()?.name).toBe('a')
    expect(store.getSelection()).toEqual({ shape: 'rect', x: 0, y: 0, width: 4, height: 4 })
    expect(store.getView()).toMatchObject({ zoom: 1.5, panX: 0, panY: 0 })

    unsubscribe()
    store.setDocument(null)
    expect(listener).toHaveBeenCalledTimes(3)
    expect(store.getDocument()).toBeNull()
  })

  it('updates documents functionally and ignores updates without a document', () => {
    const store = createEditorStore()
    const listener = vi.fn()
    store.subscribe(listener)
    store.updateDocument(current => ({ ...current, name: 'ignored' }))
    expect(listener).not.toHaveBeenCalled()

    store.setDocument(docOf('a'))
    store.updateDocument(current => ({ ...current, name: `${current.name}!` }))
    expect(store.getDocument()?.name).toBe('a!')
  })
})

describe('editor store: history boundaries', () => {
  it('commits cloned snapshots and steps back and forth', () => {
    const store = createEditorStore()
    const first = docOf('first')
    store.setDocument(first)
    store.commit(docOf('first'))
    expect(store.canUndo()).toBe(false)
    expect(store.getSnapshot().dirty).toBe(false)

    store.setDocument(docOf('second'))
    store.commit(docOf('second'))
    expect(store.canUndo()).toBe(true)
    expect(store.canRedo()).toBe(false)
    expect(store.getSnapshot().dirty).toBe(true)

    expect(store.undo()).toBe(true)
    expect(store.getDocument()?.name).toBe('first')
    expect(store.canUndo()).toBe(false)
    expect(store.canRedo()).toBe(true)

    expect(store.redo()).toBe(true)
    expect(store.getDocument()?.name).toBe('second')
    expect(store.redo()).toBe(false)
    expect(store.undo()).toBe(true)
    expect(store.undo()).toBe(false)
  })

  it('drops the redo branch once a new edit is committed', () => {
    const store = createEditorStore()
    store.commit(docOf('a'))
    store.commit(docOf('b'))
    store.undo()
    expect(store.canRedo()).toBe(true)

    store.setDocument(docOf('c'))
    store.commit(docOf('c'))
    expect(store.canRedo()).toBe(false)
    expect(store.getHistory().map(doc => doc.name)).toEqual(['a', 'c'])
    expect(store.getDocument()?.name).toBe('c')
  })

  it(`caps the stack at ${EDITOR_HISTORY_LIMIT} entries`, () => {
    const store = createEditorStore()
    for (let index = 0; index < EDITOR_HISTORY_LIMIT + 6; index += 1) store.commit(docOf(`d${index}`))
    expect(store.getHistory()).toHaveLength(EDITOR_HISTORY_LIMIT)
    expect(store.getSnapshot().historyIndex).toBe(EDITOR_HISTORY_LIMIT - 1)
    expect(store.getHistory()[0]?.name).toBe('d6')
    // 只能回退到仍保留的最早一份。
    while (store.undo()) { /* walk to the bottom */ }
    expect(store.getDocument()?.name).toBe('d6')
  })

  it('keeps committed history isolated from later mutations of the snapshot', () => {
    const store = createEditorStore()
    const snapshot = docOf('before')
    store.commit(snapshot)
    store.commit(docOf('after'))
    snapshot.name = 'mutated'

    expect(store.undo()).toBe(true)
    expect(store.getDocument()?.name).toBe('before')
  })

  it('resets history to a single snapshot, or clears it', () => {
    const store = createEditorStore()
    store.commit(docOf('a'))
    store.commit(docOf('b'))
    store.resetHistory(docOf('opened'))
    expect(store.getHistory()).toHaveLength(1)
    expect(store.canUndo()).toBe(false)
    expect(store.getSnapshot().dirty).toBe(false)

    store.resetHistory(null)
    expect(store.getHistory()).toHaveLength(0)
    expect(store.getSnapshot().historyIndex).toBe(-1)
    expect(store.undo()).toBe(false)
    expect(store.redo()).toBe(false)
  })

  it('notifies once per undo and leaves document untouched at the boundary', () => {
    const store = createEditorStore()
    store.commit(docOf('a'))
    store.commit(docOf('b'))
    store.commit(docOf('c'))
    const listener = vi.fn()
    store.subscribe(listener)
    expect(store.undo()).toBe(true)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(store.undo()).toBe(true)
    expect(listener).toHaveBeenCalledTimes(2)
    expect(store.undo()).toBe(false)
    expect(listener).toHaveBeenCalledTimes(2)
    expect(store.getDocument()?.name).toBe('a')
  })
})

describe('editor store: transactions', () => {
  it('coalesces multiple writes into a single notification', () => {
    const store = createEditorStore()
    const listener = vi.fn()
    store.subscribe(listener)
    store.transaction(() => {
      store.setDocument(docOf('a'))
      store.setView({ zoom: 2, panX: 1, panY: 2 })
      store.setSelection({ shape: 'rect', x: 1, y: 1, width: 2, height: 2 })
      store.commit(docOf('a'))
      store.setDocument(docOf('b'))
      store.commit(docOf('b'))
    })
    expect(listener).toHaveBeenCalledTimes(1)
    const snapshot = store.getSnapshot()
    expect(snapshot.document?.name).toBe('b')
    expect(snapshot.canUndo).toBe(true)
    expect(snapshot.revision).toBe(6)
  })

  it('flushes on throw and rethrows the error', () => {
    const store = createEditorStore()
    const listener = vi.fn()
    store.subscribe(listener)
    expect(() => store.transaction(() => {
      store.setView({ zoom: 3, panX: 0, panY: 0 })
      throw new Error('boom')
    })).toThrow('boom')
    expect(listener).toHaveBeenCalledTimes(1)
    expect(store.getView().zoom).toBe(3)
  })

  it('supports nested transactions with a single notification', () => {
    const store = createEditorStore()
    const listener = vi.fn()
    store.subscribe(listener)
    store.transaction(() => {
      store.setView({ zoom: 2, panX: 0, panY: 0 })
      store.transaction(() => { store.setView({ zoom: 3, panX: 0, panY: 0 }) })
    })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(store.getView().zoom).toBe(3)
  })
})
