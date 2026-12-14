import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  FOLLOW_MODEL_VALUE,
  RECENT_TOOLS_KEY,
  RECENT_TOOLS_LIMIT,
  TOOL_CATEGORIES,
  TOOL_FACTS,
  copyText,
  filterTools,
  matchesQuery,
  normalizeText,
  pushRecentTool,
  readRecentTools,
  sortByRecent,
  splitModelChoice,
  taskFailureText,
  toolAvailability,
  toolFacts,
  writeRecentTools,
  type RecentStorage,
  type ToolSearchItem,
} from '../src/client/toolbox/catalog.ts'
import { toolboxEn } from '../src/client/toolbox/locales.ts'
import { ToolboxPage } from '../src/client/toolbox/ToolboxPage.tsx'

/** Kinds declared by the host tool catalog; read as text so the client face does not compile the host module. */
const TOOL_KINDS = [...readFileSync(resolve(import.meta.dirname, '../src/toolbox/spec.ts'), 'utf8').matchAll(/\bkind: '([a-z0-9-]+)'/g)]
  .map(match => match[1]!)

function item(overrides: Partial<ToolSearchItem> & Pick<ToolSearchItem, 'kind' | 'title'>): ToolSearchItem {
  return {
    desc: '',
    keywords: '',
    categories: ['video'],
    environments: [],
    input: '输入视频',
    availability: 'ready',
    ...overrides,
  }
}

const WATERMARK = item({
  kind: 'video-watermark',
  title: '视频去水印',
  desc: '对多个视频批量去除水印/字幕',
  keywords: '去水印 logo 擦除',
  categories: ['video', 'post'],
  environments: ['ffmpeg'],
})
const IMAGE = item({
  kind: 'image-generate',
  title: '文生图',
  desc: '用提示词生成图片',
  keywords: '文生图 画图 出图 海报',
  categories: ['image'],
  input: '文本输入',
})
const MUSIC = item({
  kind: 'music-create',
  title: '音乐创作',
  desc: '五种音乐创作方式',
  keywords: '音乐 作曲 歌词 翻唱 哼唱',
  categories: ['audio'],
  input: '文本输入',
})
const ALL = [WATERMARK, IMAGE, MUSIC]

function memoryStorage(initial: Record<string, string> = {}): RecentStorage & { data: Record<string, string> } {
  const data = { ...initial }
  return {
    data,
    getItem: key => (Object.hasOwn(data, key) ? data[key]! : null),
    setItem: (key, value) => { data[key] = value },
  }
}

describe('toolbox tool search', () => {
  it('normalizes case and whitespace', () => {
    expect(normalizeText('  Video   MIX ')).toBe('video mix')
  })

  it('matches the localized name, use, keywords and kind tokens', () => {
    expect(matchesQuery(WATERMARK, '去水印')).toBe(true)
    expect(matchesQuery(WATERMARK, '批量')).toBe(true)
    expect(matchesQuery(WATERMARK, 'logo')).toBe(true)
    expect(matchesQuery(WATERMARK, 'video watermark')).toBe(true)
    expect(matchesQuery(WATERMARK, '音乐')).toBe(false)
  })

  it('requires every query token to match', () => {
    expect(matchesQuery(WATERMARK, '视频 水印')).toBe(true)
    expect(matchesQuery(WATERMARK, '视频 音乐')).toBe(false)
    expect(matchesQuery(WATERMARK, '   ')).toBe(true)
  })

  it('filters by category and keeps multi-category tools in both buckets', () => {
    expect(filterTools(ALL, { category: 'image' }).map(entry => entry.kind)).toEqual(['image-generate'])
    expect(filterTools(ALL, { category: 'post' }).map(entry => entry.kind)).toEqual(['video-watermark'])
    expect(filterTools(ALL, { category: 'all' })).toHaveLength(3)
  })

  it('combines the query with the category filter', () => {
    expect(filterTools(ALL, { query: '音乐', category: 'video' })).toEqual([])
    expect(filterTools(ALL, { query: '音乐', category: 'audio' }).map(entry => entry.kind)).toEqual(['music-create'])
  })
})

describe('toolbox recent-use ordering', () => {
  it('lifts recent tools first and keeps the rest in source order', () => {
    const sorted = sortByRecent(ALL, ['music-create'])
    expect(sorted.map(entry => entry.kind)).toEqual(['music-create', 'video-watermark', 'image-generate'])
    expect(filterTools(ALL, { recent: ['image-generate'] }).map(entry => entry.kind))
      .toEqual(['image-generate', 'video-watermark', 'music-create'])
  })

  it('moves a kind to the front without duplicates and caps the list', () => {
    expect(pushRecentTool(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c'])
    const many = Array.from({ length: RECENT_TOOLS_LIMIT + 2 }, (_, index) => `k${index}`)
    expect(pushRecentTool(many, 'fresh')).toHaveLength(RECENT_TOOLS_LIMIT)
    expect(pushRecentTool(many, 'fresh')[0]).toBe('fresh')
  })

  it('round-trips through storage and survives malformed state', () => {
    const storage = memoryStorage()
    writeRecentTools(storage, ['music-create', 'image-generate'])
    expect(JSON.parse(storage.data[RECENT_TOOLS_KEY]!)).toEqual(['music-create', 'image-generate'])
    expect(readRecentTools(storage)).toEqual(['music-create', 'image-generate'])

    expect(readRecentTools(memoryStorage({ [RECENT_TOOLS_KEY]: '{oops' }))).toEqual([])
    expect(readRecentTools(memoryStorage({ [RECENT_TOOLS_KEY]: '{"a":1}' }))).toEqual([])
    expect(readRecentTools(memoryStorage({ [RECENT_TOOLS_KEY]: '["a",2,"b",null,"c","d","e","f","g"]' })))
      .toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
    expect(readRecentTools(null)).toEqual([])
    writeRecentTools(null, ['a'])
    expect(readRecentTools(null)).toEqual([])
  })

  it('ignores a storage that rejects writes', () => {
    const blocked: RecentStorage = {
      getItem: () => null,
      setItem: () => { throw new Error('quota') },
    }
    expect(() => { writeRecentTools(blocked, ['a']) }).not.toThrow()
  })
})

describe('toolbox environment tags', () => {
  it('describes every tool the host catalog declares', () => {
    const kinds = TOOL_KINDS
    expect(Object.keys(TOOL_FACTS).sort()).toEqual([...kinds].sort())
    const categories = new Set(TOOL_CATEGORIES.map(entry => entry.id))
    for (const kind of kinds) {
      const facts = toolFacts(kind)
      expect(facts.categories.length, kind).toBeGreaterThan(0)
      for (const category of facts.categories) expect(categories.has(category), kind).toBe(true)
      for (const environment of facts.environments) {
        expect(['ffmpeg', 'browser', 'gateway', 'engine']).toContain(environment)
      }
    }
  })

  it('tags tools with the local environment they really need', () => {
    expect(toolFacts('video-watermark').environments).toContain('ffmpeg')
    expect(toolFacts('whiteboard-animation').environments).toEqual(['browser', 'ffmpeg'])
    expect(toolFacts('video-dubbing').environments).toContain('gateway')
    expect(toolFacts('face-swap-live').environments).toEqual(['engine'])
    expect(toolFacts('image-generate').environments).toEqual([])
  })

  it('falls back to no tags for an unknown kind', () => {
    expect(toolFacts('future-tool')).toEqual({ categories: [], environments: [] })
    expect(toolFacts('toString')).toEqual({ categories: [], environments: [] })
  })
})

describe('toolbox availability', () => {
  it('reports a missing executor before a missing model', () => {
    expect(toolAvailability({ available: false, needsModel: true, modelCount: 0 })).toBe('missing-executor')
  })

  it('reports a missing model only when the picker is empty and required', () => {
    expect(toolAvailability({ available: true, needsModel: true, modelCount: 0 })).toBe('missing-model')
    expect(toolAvailability({ available: true, needsModel: false, modelCount: 0 })).toBe('ready')
    expect(toolAvailability({ available: true, needsModel: true, modelCount: null })).toBe('ready')
    expect(toolAvailability({ available: true, needsModel: true, modelCount: 3 })).toBe('ready')
  })
})

describe('toolbox model picker', () => {
  it('splits the channel from a labeled option', () => {
    expect(splitModelChoice({ id: 'p|m', name: 'Provider / Model X' })).toEqual({ channel: 'Provider', model: 'Model X' })
    expect(splitModelChoice({ id: 'p|m', name: 'm' })).toEqual({ channel: 'p', model: 'm' })
    expect(splitModelChoice({ id: 'plain', name: 'plain' })).toEqual({ channel: '', model: 'plain' })
  })

  it('keeps the follow-settings sentinel distinct from a model id', () => {
    expect(FOLLOW_MODEL_VALUE).not.toBe('')
    expect(splitModelChoice({ id: FOLLOW_MODEL_VALUE, name: FOLLOW_MODEL_VALUE }).channel).toBe('')
  })
})

describe('toolbox task failure reason', () => {
  it('trims the stored error and tolerates a missing one', () => {
    expect(taskFailureText({ error: '  ffmpeg 未安装 \n' })).toBe('ffmpeg 未安装')
    expect(taskFailureText({ error: '   ' })).toBe('')
    expect(taskFailureText({})).toBe('')
  })
})

describe('toolbox clipboard helper', () => {
  it('copies through the async clipboard API', async () => {
    const written: string[] = []
    await expect(copyText('参数', { writeText: async (text) => { written.push(text) } })).resolves.toBe(true)
    expect(written).toEqual(['参数'])
  })

  it('reports a rejected or unavailable clipboard instead of throwing', async () => {
    await expect(copyText('x', { writeText: async () => { throw new Error('denied') } })).resolves.toBe(false)
    await expect(copyText('x', undefined)).resolves.toBe(false)
    await expect(copyText('', { writeText: async () => {} })).resolves.toBe(false)
  })
})

describe('toolbox page shell', () => {
  it('renders the search shell and loading skeletons before the catalog arrives', () => {
    const t = (key: string): string => toolboxEn[key as keyof typeof toolboxEn] ?? key
    const html = renderToStaticMarkup(createElement(ToolboxPage, {
      t,
      locale: 'en',
      initialProjectId: '',
      onBack: () => undefined,
    }))
    expect(html).toContain('Search tools')
    expect(html).toContain('Loading the tool catalog')
    expect(html).toContain('aria-busy="true"')
  })
})
