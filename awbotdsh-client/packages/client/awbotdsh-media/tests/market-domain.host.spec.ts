import { describe, expect, it } from 'vitest'
import { categoryTabs, filterCategory, filterMarket, firstCover, paginate, sortMarket } from '../src/market/domain/catalog.js'
import { mediaLabel, mediaTypeOf, parseFileList, titleOfPath } from '../src/market/adapters/workflow-files.js'
import { encodeUserDataPath } from '../src/market/adapters/local-source.js'
import { checkCloudKey } from '../src/market/cloud-key.js'

const card = (overrides: Partial<Parameters<typeof sortMarket>[0][number]> = {}) => ({
  id: 'a', title: '咖啡工作流', summary: '一杯咖啡', category: 'image', categoryLabel: '图像',
  groupLabel: '', tags: ['KSampler'], mediaType: 'image', runnable: true, covers: [],
  author: '本机', runCount: 0, likeCount: 0, updatedAt: '2026-12-01T00:00:00.000Z', ...overrides,
})

describe('市场目录', () => {
  it('热门按运行+点赞，最新按更新时间，推荐保持原序', () => {
    const rows = [
      card({ id: 'a', runCount: 1, likeCount: 0, updatedAt: '2026-12-01T00:00:00.000Z' }),
      card({ id: 'b', runCount: 5, likeCount: 3, updatedAt: '2026-12-03T00:00:00.000Z' }),
      card({ id: 'c', runCount: 2, likeCount: 1, updatedAt: '2026-12-02T00:00:00.000Z' }),
    ]
    expect(sortMarket(rows, 'recommend').map(row => row.id)).toEqual(['a', 'b', 'c'])
    expect(sortMarket(rows, 'hot').map(row => row.id)).toEqual(['b', 'c', 'a'])
    expect(sortMarket(rows, 'new').map(row => row.id)).toEqual(['b', 'c', 'a'])
  })

  it('非法时间不抛错且排在最后', () => {
    const rows = [card({ id: 'bad', updatedAt: 'not-a-date' }), card({ id: 'ok', updatedAt: '2026-12-02T00:00:00.000Z' })]
    expect(sortMarket(rows, 'new').map(row => row.id)).toEqual(['ok', 'bad'])
  })

  it('关键字匹配标题、简介、标签与作者，忽略大小写', () => {
    const rows = [card({ id: 'a' }), card({ id: 'b', title: 'Street', summary: '夜景', tags: ['Neon'] })]
    expect(filterMarket(rows, '咖啡').map(row => row.id)).toEqual(['a'])
    expect(filterMarket(rows, 'neon').map(row => row.id)).toEqual(['b'])
    expect(filterMarket(rows, '  ').length).toBe(2)
  })

  it('分类过滤与空分类', () => {
    const rows = [card({ id: 'a', category: 'image' }), card({ id: 'b', category: 'video' })]
    expect(filterCategory(rows, 'video').map(row => row.id)).toEqual(['b'])
    expect(filterCategory(rows, '').length).toBe(2)
  })

  it('分页越界给空页', () => {
    const rows = Array.from({ length: 25 }, (_v, index) => card({ id: String(index) }))
    expect(paginate(rows, 1, 20).items.length).toBe(20)
    expect(paginate(rows, 2, 20).items.length).toBe(5)
    expect(paginate(rows, 9, 20).items).toEqual([])
    expect(paginate(rows, 1, 20).total).toBe(25)
  })

  it('封面兜底：空数组与空白字符串都给 null', () => {
    expect(firstCover([])).toBeNull()
    expect(firstCover(['  '])).toBeNull()
    expect(firstCover(['', 'a.png'])).toBe('a.png')
  })

  it('分类页签按出现顺序并计数', () => {
    const tabs = categoryTabs([card({ category: 'image', categoryLabel: '图像' }), card({ category: 'video', categoryLabel: '视频' }), card({ category: 'image', categoryLabel: '图像' })])
    expect(tabs).toEqual([{ key: 'image', label: '图像', count: 2 }, { key: 'video', label: '视频', count: 1 }])
  })
})

describe('工作流文件解析', () => {
  it('标题取文件名并去掉 .json', () => {
    expect(titleOfPath('workflows/sub/我的 工作流.json')).toBe('我的 工作流')
  })

  it('媒体类型按节点推断', () => {
    expect(mediaTypeOf({ nodes: [{ type: 'SaveImage' }] })).toBe('image')
    expect(mediaTypeOf({ nodes: [{ type: 'SaveVideo' }] })).toBe('video')
    expect(mediaTypeOf({ nodes: [{ type: 'SaveAudio' }] })).toBe('audio')
    expect(mediaTypeOf({ nodes: [{ type: 'SaveGLTF' }] })).toBe('3d')
    expect(mediaLabel('video')).toBe('视频')
  })

  it('文件清单兼容字符串与 full_info 两种形态，只留 .json', () => {
    expect(parseFileList(['workflows/a.json', 'workflows/b.png']).map(row => row.path)).toEqual(['workflows/a.json'])
    const rows = parseFileList([{ path: 'workflows/c.json', size: 12, modified: 1764556800 }])
    expect(rows[0]).toMatchObject({ path: 'workflows/c.json', title: 'c', bytes: 12 })
    expect(rows[0]?.modified).toMatch(/^202\d-/)
    expect(parseFileList({ not: 'array' })).toEqual([])
  })

  it('userdata 路径逐段编码并保留目录斜杠', () => {
    expect(encodeUserDataPath('workflows/我的 工作#1.json')).toBe('workflows/%E6%88%91%E7%9A%84%20%E5%B7%A5%E4%BD%9C%231.json')
  })
})

describe('Comfy Cloud Key 形状', () => {
  it('拒绝空、含空白与过短的值，首尾空白会被去掉', () => {
    expect(() => checkCloudKey('')).toThrow(/格式不正确/u)
    expect(() => checkCloudKey('abc def ghi')).toThrow(/格式不正确/u)
    expect(() => checkCloudKey('short')).toThrow(/格式不正确/u)
    expect(checkCloudKey('  eyJhbGciOiJIUzI1NiJ9  ')).toBe('eyJhbGciOiJIUzI1NiJ9')
  })
})
