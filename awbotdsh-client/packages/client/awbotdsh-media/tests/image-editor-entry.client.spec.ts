// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  consumeImageEditorEntry,
  entryImportRelative,
  IMAGE_EDITOR_ENTRY_KEY,
  IMAGE_EDITOR_ENTRY_TTL_MS,
  parseImageEditorEntry,
  readImageEditorEntry,
  watchImageEditorEntry,
  type ImageEditorEntry,
} from '../src/client/editor/entry-context.ts'

const panelDir = resolve(import.meta.dirname, '../panel')

function store(entry: unknown): void {
  window.localStorage.setItem(IMAGE_EDITOR_ENTRY_KEY, JSON.stringify(entry))
}

function entryOf(projectId: string, relative = ''): ImageEditorEntry {
  return { projectId, relative, at: Date.now() }
}

afterEach(() => {
  window.localStorage.clear()
})

describe('image editor entry context parsing', () => {
  it('keeps a valid project and normalizes the optional image path', () => {
    const now = 1_000
    expect(parseImageEditorEntry({ projectId: ' p1 ', relative: '\\assets\\uploads\\a.png', at: now }, now + 10))
      .toEqual({ projectId: 'p1', relative: 'assets/uploads/a.png', at: now })
    expect(parseImageEditorEntry({ projectId: 'p1', at: now }, now)).toEqual({ projectId: 'p1', relative: '', at: now })
  })

  it('rejects entries without a project, without a timestamp, or past the ttl', () => {
    const now = 1_000
    expect(parseImageEditorEntry({ relative: 'a.png', at: now }, now)).toBeNull()
    expect(parseImageEditorEntry({ projectId: '', at: now }, now)).toBeNull()
    expect(parseImageEditorEntry({ projectId: 'p1' }, now)).toBeNull()
    expect(parseImageEditorEntry({ projectId: 'p1', at: now }, now + IMAGE_EDITOR_ENTRY_TTL_MS + 1)).toBeNull()
    expect(parseImageEditorEntry('junk', now)).toBeNull()
    expect(parseImageEditorEntry(null, now)).toBeNull()
  })

  it('reads the stored entry once and removes it on consume', () => {
    store({ projectId: 'p1', relative: 'frames/f.png', at: Date.now() })
    expect(readImageEditorEntry()?.relative).toBe('frames/f.png')
    // 读取本身不删除：调用方可以先决定要不要用。
    expect(window.localStorage.getItem(IMAGE_EDITOR_ENTRY_KEY)).not.toBeNull()
    expect(consumeImageEditorEntry()?.projectId).toBe('p1')
    expect(window.localStorage.getItem(IMAGE_EDITOR_ENTRY_KEY)).toBeNull()
    expect(consumeImageEditorEntry()).toBeNull()
  })

  it('ignores unreadable storage payloads', () => {
    window.localStorage.setItem(IMAGE_EDITOR_ENTRY_KEY, '{not json')
    expect(readImageEditorEntry()).toBeNull()
    window.localStorage.setItem(IMAGE_EDITOR_ENTRY_KEY, '   ')
    expect(readImageEditorEntry()).toBeNull()
  })
})

describe('image editor entry import plan', () => {
  it('imports only the image the canvas asked for', () => {
    const images = [{ relative: 'frames/b.png' }, { relative: 'assets/a.png' }]
    expect(entryImportRelative(entryOf('p1', 'assets/a.png'), images)).toBe('assets/a.png')
  })

  it('never silently falls back to another image', () => {
    const images = [{ relative: 'frames/b.png' }]
    expect(entryImportRelative(entryOf('p1', 'assets/a.png'), images)).toBe('')
    expect(entryImportRelative(entryOf('p1', 'assets/a.png'), [])).toBe('')
    expect(entryImportRelative(entryOf('p1'), images)).toBe('')
    expect(entryImportRelative(null, images)).toBe('')
  })
})

describe('image editor entry subscription', () => {
  it('applies a canvas entry written after the editor mounted', () => {
    const seen: ImageEditorEntry[] = []
    const stop = watchImageEditorEntry(entry => seen.push(entry))
    store({ projectId: 'p1', relative: 'frames/f.png', at: Date.now() })

    window.dispatchEvent(new StorageEvent('storage', { key: IMAGE_EDITOR_ENTRY_KEY }))

    expect(seen).toHaveLength(1)
    expect(seen[0]?.projectId).toBe('p1')
    expect(seen[0]?.relative).toBe('frames/f.png')
    // 消费后不会因下一次事件重复导入。
    window.dispatchEvent(new StorageEvent('storage', { key: IMAGE_EDITOR_ENTRY_KEY }))
    expect(seen).toHaveLength(1)
    stop()
  })

  it('ignores unrelated keys', () => {
    const seen: ImageEditorEntry[] = []
    const stop = watchImageEditorEntry(entry => seen.push(entry))
    store({ projectId: 'p1', at: Date.now() })

    window.dispatchEvent(new StorageEvent('storage', { key: 'other-key' }))

    expect(seen).toHaveLength(0)
    stop()
  })
})

describe('panel and editor share one storage key', () => {
  it('is the literal the panel writes', () => {
    const source = readFileSync(resolve(panelDir, 'events.js'), 'utf8')
    expect(IMAGE_EDITOR_ENTRY_KEY).toBe('awbotdsh-media:image-editor-entry')
    expect(source).toContain(`'${IMAGE_EDITOR_ENTRY_KEY}'`)
    expect(source).toContain('data-project')
    expect(source).toContain('data-relative')
  })

  it('is the key the editor consumes and the image it imports', () => {
    const editor = readFileSync(resolve(panelDir, '../src/client/editor/ImageEditor.tsx'), 'utf8')
    expect(editor).toContain('consumeImageEditorEntry')
    expect(editor).toContain('watchImageEditorEntry')
    expect(editor).toContain('entryImportRelative')
    expect(editor).toContain('importProjectImage(relative)')
  })
})
