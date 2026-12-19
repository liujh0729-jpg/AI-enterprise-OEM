import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LocalTableStore } from '../../src/daily/local-tables.ts'
import { PresentationService, type PresentationSources } from '../../src/daily/presentation/service.ts'
import { renderPresentationHtml, resolveFrame } from '../../src/daily/presentation/html.ts'

/** 最小化的引用源：只实现演示画布真正读取的方法。 */
function sourcesOf(tables: LocalTableStore): PresentationSources {
  return {
    ppt: {
      get: (id: number) => ({
        id,
        title: '汇报',
        slides: [{ id: 's1', elements: [{ text: '要点' }] }],
      }),
    } as unknown as PresentationSources['ppt'],
    tables,
    mindmap: {
      export: async () => ({ filename: '路线图.md', type: 'md', body: '# 路线图\n- 阶段一' }),
    } as unknown as PresentationSources['mindmap'],
    prototype: {
      list: () => [{ id: 'p1', title: '原型' }],
    } as unknown as PresentationSources['prototype'],
  }
}

let dir = ''
let tables: LocalTableStore
let service: PresentationService

function deckFile(): string {
  return join(dir, 'presentation-decks.json')
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daily-presentation-'))
  tables = new LocalTableStore(join(dir, 'local-tables.json'))
  await tables.init()
  service = new PresentationService(sourcesOf(tables), deckFile())
  await service.init()
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('演示画布：项目', () => {
  it('新建返回编号、标题与默认画布尺寸，列表带帧数', async () => {
    const deck = await service.create({ title: '季度汇报' })
    expect(deck.id).toBe(1)
    expect(deck.title).toBe('季度汇报')
    expect(deck.width).toBe(1280)
    expect(deck.height).toBe(720)
    expect(deck.background).toBe('#FFFFFF')
    expect(deck.frames).toEqual([])
    expect(service.list()).toEqual([expect.objectContaining({ id: 1, title: '季度汇报', frameCount: 0 })])
  })

  it('读取不存在的画布报错', () => {
    expect(() => service.get(99)).toThrow('演示画布 #99 不存在')
  })
})

describe('演示画布：加帧', () => {
  it('六种来源都能成帧', async () => {
    const deck = await service.create({ title: '多来源' })
    const table = await tables.create('客户表')
    const cases: Array<Record<string, unknown> & { kind: string }> = [
      { kind: 'ppt-slide', deckId: 1, slideId: 's1' },
      { kind: 'table-view', tableId: table.id },
      { kind: 'markdown', markdown: '# 标题\n正文' },
      { kind: 'html', prototypeId: 'p1' },
      { kind: 'mindmap', mindmapId: 'm1' },
      { kind: 'embed', url: 'https://example.com/demo' },
    ]
    for (const source of cases) {
      const frame = await service.addFrame(deck.id, { source })
      expect(frame.source.kind).toBe(source.kind)
    }
    const frames = service.get(deck.id).frames
    expect(frames).toHaveLength(6)
    expect(frames.map(frame => frame.order)).toEqual([0, 1, 2, 3, 4, 5])
    expect(frames[5]?.source).toEqual({ kind: 'embed', url: 'https://example.com/demo' })
  })

  it('内网嵌入地址被拒并给出原因', async () => {
    const deck = await service.create()
    await expect(service.addFrame(deck.id, { source: { kind: 'embed', url: 'http://10.0.0.1/' } }))
      .rejects.toThrow(/嵌入地址不可用：私网地址/)
    expect(service.get(deck.id).frames).toEqual([])
  })

  it('无效 source 被拒', async () => {
    const deck = await service.create()
    await expect(service.addFrame(deck.id, { source: { kind: 'video' } })).rejects.toThrow('帧内容无效')
    await expect(service.addFrame(deck.id, { source: { kind: 'ppt-slide' } })).rejects.toThrow('帧内容无效')
    await expect(service.addFrame(deck.id, {})).rejects.toThrow('帧内容无效')
  })
})

describe('演示画布：版式', () => {
  it('左右版式不重叠，显式坐标覆盖版式', async () => {
    const deck = await service.create()
    const left = await service.addFrame(deck.id, { source: { kind: 'markdown', markdown: '左' }, layout: 'left' })
    const right = await service.addFrame(deck.id, { source: { kind: 'markdown', markdown: '右' }, layout: 'right' })
    const full = await service.addFrame(deck.id, { source: { kind: 'markdown', markdown: '整' }, layout: 'full' })
    expect(left.x).not.toBe(right.x)
    expect(left.w).toBeLessThan(full.w)
    expect(left.x + left.w).toBeLessThanOrEqual(right.x)
    const moved = await service.addFrame(deck.id, { source: { kind: 'markdown', markdown: '挪' }, layout: 'left', x: 200 })
    expect(moved.x).toBe(200)
    expect(moved.w).toBe(left.w)
  })
})

describe('演示画布：编辑帧', () => {
  it('修改标题与隐藏', async () => {
    const deck = await service.create()
    const frame = await service.addFrame(deck.id, { source: { kind: 'markdown', markdown: '正文' }, title: '旧标题' })
    const updated = await service.updateFrame(deck.id, frame.id, { title: '新标题', hidden: true })
    expect(updated.title).toBe('新标题')
    expect(updated.hidden).toBe(true)
    expect(service.get(deck.id).frames[0]?.title).toBe('新标题')
  })

  it('上移后顺序连续，删除帧与整个画布', async () => {
    const deck = await service.create()
    const first = await service.addFrame(deck.id, { source: { kind: 'markdown', markdown: '一' } })
    const second = await service.addFrame(deck.id, { source: { kind: 'markdown', markdown: '二' } })
    const third = await service.addFrame(deck.id, { source: { kind: 'markdown', markdown: '三' } })
    const moved = await service.moveFrame(deck.id, third.id, { direction: 'up' })
    // moveFrame 重排的是 order 值，deck.frames 数组本身保持插入顺序，因此按 order 排序后核对。
    expect([...moved.frames].sort((a, b) => a.order - b.order).map(frame => frame.order)).toEqual([0, 1, 2])
    expect([...moved.frames].sort((a, b) => a.order - b.order).map(frame => frame.id)).toEqual([first.id, third.id, second.id])
    await service.removeFrame(deck.id, third.id)
    expect(service.get(deck.id).frames.map(frame => frame.id)).toEqual([first.id, second.id])
    await service.remove(deck.id)
    expect(service.list()).toEqual([])
  })
})

describe('演示画布：放映页', () => {
  it('按 order 排列、跳过隐藏帧', async () => {
    const deck = await service.create({ title: '放映' })
    const a = await service.addFrame(deck.id, { source: { kind: 'markdown', markdown: '甲' }, title: '甲' })
    const b = await service.addFrame(deck.id, { source: { kind: 'markdown', markdown: '乙' }, title: '乙' })
    const c = await service.addFrame(deck.id, { source: { kind: 'markdown', markdown: '丙' }, title: '丙' })
    await service.moveFrame(deck.id, c.id, { order: 0 })
    await service.updateFrame(deck.id, b.id, { hidden: true })
    const html = await service.presentHtml(deck.id)
    const ids = [...html.matchAll(/data-frame="([^"]+)"/g)].map(match => match[1])
    expect(ids).toEqual([c.id, a.id])
  })

  it('Markdown 里的 HTML 被转义', async () => {
    const deck = await service.create()
    await service.addFrame(deck.id, { source: { kind: 'markdown', markdown: '<script>alert(1)</script>\n\n[链接](javascript:alert(2))' } })
    const html = await service.presentHtml(deck.id)
    expect(html).not.toContain('<script>alert')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  })

  it('嵌入帧是沙箱 iframe，缺失的原型显示占位', async () => {
    const deck = await service.create()
    await service.addFrame(deck.id, { source: { kind: 'embed', url: 'https://example.com/page' } })
    await service.addFrame(deck.id, { source: { kind: 'html', prototypeId: '不存在' } })
    const html = await service.presentHtml(deck.id)
    expect(html).toMatch(/<iframe class="embed" src="https:\/\/example\.com\/page" sandbox="[^"]*"/)
    expect(html).toContain('class="missing"')
  })

  it('嵌入帧只放行外部 https：宿主自身 origin 与本机地址回落占位', async () => {
    const resolver = {
      pptSlide: () => null,
      table: () => null,
      mindmap: async () => null,
      prototypePage: () => null,
    }
    const frame = (url: string) => ({ id: 'f', title: '嵌入', source: { kind: 'embed' as const, url }, x: 0, y: 0, w: 100, h: 100, order: 0 })
    for (const url of [
      'http://127.0.0.1:3080/api/intelligent-work/daily/presentation/present',
      'https://localhost/x',
      'https://10.0.0.1/',
      'https://[::1]/',
      'https://dsh-dev.internal/',
      'https://some-host/',
    ]) {
      const content = await resolveFrame(frame(url), resolver)
      expect(content.html).toContain('class="missing"')
      expect(content.html).not.toContain('<iframe')
    }
    const outside = await resolveFrame(frame('https://example.com/demo?a=1&b=2'), resolver)
    expect(outside.html).toContain('<iframe class="embed" src="https://example.com/demo?a=1&amp;b=2"')
    expect(outside.html).toContain('sandbox="allow-scripts allow-forms"')
    expect(outside.html).not.toContain('allow-same-origin')
  })

  it('直接渲染 html 模块同样转义用户内容', async () => {
    const deck = await service.create({ title: '<b>标题</b>' })
    await service.addFrame(deck.id, { source: { kind: 'markdown', markdown: '# 一级' } })
    const html = await service.presentHtml(deck.id)
    expect(html).toContain('&lt;b&gt;标题&lt;/b&gt;')
    expect(html).toContain('<h2>一级</h2>')
    expect(renderPresentationHtml).toBeTypeOf('function')
  })
})

describe('演示画布：大纲成帧', () => {
  it('按一二级标题分帧', async () => {
    const deck = await service.create()
    const frames = await service.fromOutline(deck.id, { outline: '# 背景\n正文\n## 方案\n- 点一' })
    expect(frames).toHaveLength(2)
    expect(frames.map(frame => frame.title)).toEqual(['背景', '方案'])
    expect(frames[1]?.source).toEqual({ kind: 'markdown', markdown: '## 方案\n- 点一' })
  })

  it('replace 先清空，空大纲报错', async () => {
    const deck = await service.create()
    await service.addFrame(deck.id, { source: { kind: 'markdown', markdown: '旧' } })
    await service.fromOutline(deck.id, { outline: '# 新', replace: true })
    expect(service.get(deck.id).frames).toHaveLength(1)
    expect(service.get(deck.id).frames[0]?.title).toBe('新')
    // 空大纲必须走 Promise 拒绝：声明返回 Promise 的接口不允许同步抛出。
    await expect(service.fromOutline(deck.id, { outline: '  ' })).rejects.toThrow('大纲为空')
  })
})

describe('演示画布：持久化', () => {
  it('同一文件重开数据一致', async () => {
    const deck = await service.create({ title: '持久' })
    await service.addFrame(deck.id, { source: { kind: 'markdown', markdown: '内容' }, layout: 'left' })
    const reopened = new PresentationService(sourcesOf(tables), deckFile())
    await reopened.init()
    expect(reopened.get(deck.id)).toEqual(service.get(deck.id))
  })

  it('失效嵌入地址只丢弃该条记录', async () => {
    const good = await service.create({ title: '保留' })
    const bad = await service.create({ title: '丢弃' })
    await service.addFrame(bad.id, { source: { kind: 'embed', url: 'https://example.com/x' } })
    await service.addFrame(good.id, { source: { kind: 'markdown', markdown: '还在' } })
    const raw = JSON.parse(await readFile(deckFile(), 'utf8')) as { decks: Array<{ id: number; frames: Array<{ source: { kind: string; url?: string } }> }> }
    const target = raw.decks.find(item => item.id === bad.id)
    const embed = target?.frames.find(frame => frame.source.kind === 'embed')
    if (!embed) throw new Error('embed frame missing')
    embed.source.url = 'http://10.0.0.1/'
    await writeFile(deckFile(), JSON.stringify(raw), 'utf8')
    const reopened = new PresentationService(sourcesOf(tables), deckFile())
    await reopened.init()
    expect(reopened.list().map(item => item.id)).toEqual([good.id])
    expect(reopened.get(good.id).frames).toHaveLength(1)
  })
})
