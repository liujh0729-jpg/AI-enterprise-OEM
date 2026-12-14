import { describe, expect, it } from 'vitest'
import {
  RECENT_ASSET_LIMIT,
  RECENT_PROJECT_KEY,
  recentAssetImages,
  recentAssetsState,
  recentProjectStore,
} from '../src/client/editor/recent-assets.ts'
import type { ProjectAssetImage } from '../src/client/editor/project-assets.ts'

function image(name: string): ProjectAssetImage {
  return { id: name, name, relative: `images/${name}`, kind: 'uploads' }
}

function memoryStorage(seed: Record<string, string> = {}): {
  storage: { getItem(key: string): string | null; setItem(key: string, value: string): void }
  data: Record<string, string>
} {
  const data = { ...seed }
  return {
    data,
    storage: {
      getItem: (key: string) => (key in data ? data[key] ?? null : null),
      setItem: (key: string, value: string) => { data[key] = value },
    },
  }
}

describe('editor recent project images', () => {
  it('keeps the newest images at the head of the list and caps the strip', () => {
    const rows = Array.from({ length: RECENT_ASSET_LIMIT + 4 }, (_, index) => image(`${index}.png`))
    const recent = recentAssetImages(rows)
    expect(recent).toHaveLength(RECENT_ASSET_LIMIT)
    expect(recent[0]?.name).toBe('0.png')
    expect(recentAssetImages(rows, 2).map(row => row.name)).toEqual(['0.png', '1.png'])
    expect(recentAssetImages(rows, 0)).toEqual([])
    expect(recentAssetImages([])).toEqual([])
  })

  it('explains empty, loading, missing project and network failures', () => {
    expect(recentAssetsState({ projectId: '', loading: false, error: '', count: 0 }).kind).toBe('no-project')
    expect(recentAssetsState({ projectId: 'p', loading: true, error: '', count: 0 }).kind).toBe('loading')
    expect(recentAssetsState({ projectId: 'p', loading: false, error: '', count: 0 }).kind).toBe('empty')
    expect(recentAssetsState({ projectId: 'p', loading: false, error: '', count: 3 })).toEqual({
      kind: 'ready', zh: '3 张最近图片', en: '3 recent images',
    })

    const failed = recentAssetsState({
      projectId: 'p', loading: false, error: 'Failed to fetch', count: 0,
    })
    expect(failed.kind).toBe('error')
    // The network reason stays visible instead of collapsing into one toast.
    expect(failed.zh).toContain('Failed to fetch')
    expect(failed.en).toContain('Failed to fetch')
    // An error wins over loading so the user learns why nothing arrived.
    expect(recentAssetsState({ projectId: 'p', loading: true, error: 'offline', count: 0 }).kind).toBe('error')
  })

  it('remembers the last project and tolerates broken storage', () => {
    const { storage, data } = memoryStorage()
    const store = recentProjectStore(storage)
    expect(store.read()).toBe('')
    store.write(' proj-9 ')
    expect(data[RECENT_PROJECT_KEY]).toBe('proj-9')
    expect(store.read()).toBe('proj-9')
    store.write('   ')
    expect(store.read()).toBe('proj-9')

    const throwing = {
      getItem: () => { throw new Error('denied') },
      setItem: () => { throw new Error('quota') },
    }
    const broken = recentProjectStore(throwing)
    expect(() =>{  broken.write('proj-1') }).not.toThrow()
    expect(broken.read()).toBe('')
    expect(recentProjectStore(null).read()).toBe('')
  })
})
