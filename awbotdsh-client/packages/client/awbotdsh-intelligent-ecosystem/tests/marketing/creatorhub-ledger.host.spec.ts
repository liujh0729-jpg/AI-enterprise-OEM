/**
 * 发布台账：CRUD、筛选分页、四种导出格式、从拆解建草稿、路径脱敏、损坏文件不崩溃。
 *
 * 用临时目录做本插件的营销数据根，模型用假的 LlmRunner 注入：
 * 测试只验证台账的编排与存储，不触网、不读真实模型配置。
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CreatorService } from '../../src/awb-marketing/creatorhub/service.ts'
import { CreatorStore, creatorStoreFile } from '../../src/awb-marketing/creatorhub/store.ts'
import { PublishLedger, normalizePlatform, platformChoices, platformLabel, statusLabel } from '../../src/awb-marketing/creatorhub/ledger.ts'
import { normalizeLedgerFormat, renderLedgerExport } from '../../src/awb-marketing/creatorhub/export.ts'
import type { LlmRunner } from '../../src/awb-marketing/llm.ts'
import type { MarketingSettings } from '../../src/awb-marketing/types.ts'

const directories: string[] = []
const previousHome = process.env.DSH_HOME

const settings: MarketingSettings = {
  parserSelection: null,
  modelBindings: {},
  wechat: { appId: '', author: '', thumbMediaId: '' },
}

/** 假的模型：台账不调模型，这里只满足服务构造。 */
function fakeLlm (): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    complete: async () => '【拆解结果】',
    json: async () => ({}),
  }
}

async function newHome (): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'creatorhub-ledger-'))
  directories.push(home)
  process.env.DSH_HOME = home
  return home
}

async function newService (): Promise<CreatorService> {
  await newHome()
  return CreatorService.create(new Context(), () => settings, { llm: fakeLlm() })
}

/** 库文件在营销数据根下的实际位置。 */
async function storePath (): Promise<string> {
  return creatorStoreFile()
}

beforeEach(async () => {
  await newHome()
})

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('creator publish ledger', () => {
  it('creates, reads, updates and deletes records', async () => {
    const service = await newService()
    const created = await service.createRecord({
      title: '选品口播',
      summary: '三句话讲清楚怎么选品。',
      platform: { code: 'douyin', label: '抖音', publishUrl: 'https://ignored.example' },
      status: 'ready',
      plannedAt: '2026-12-20T10:00:00+08:00',
      url: 'https://example.com/post/1',
      note: '晚上黄金档',
      materialId: 3,
      assetId: 7,
    })
    expect(created).toMatchObject({
      id: 1,
      title: '选品口播',
      status: 'ready',
      materialId: 3,
      assetId: 7,
      url: 'https://example.com/post/1',
    })
    // 平台只存 code / label，多余的字段被丢弃。
    expect(created.platform).toEqual({ code: 'douyin', label: '抖音' })
    // 计划时间统一成 ISO。
    expect(created.plannedAt).toBe(new Date('2026-12-20T10:00:00+08:00').toISOString())

    const detail = await service.record(created.id) as Record<string, unknown>
    expect(detail.title).toBe('选品口播')

    const updated = await service.updateRecord(created.id, { status: 'published', url: 'https://example.com/post/2', note: '' })
    expect(updated).toMatchObject({ status: 'published', url: 'https://example.com/post/2', note: '' })

    await service.removeRecord(created.id)
    expect((await service.records()) as { total: number }).toMatchObject({ total: 0 })
    await expect(service.record(created.id)).rejects.toThrow('发布记录不存在')
    await expect(service.removeRecord(created.id)).rejects.toThrow('发布记录不存在')
  })

  it('validates status, link and planned time with actionable errors', async () => {
    const service = await newService()
    const row = await service.createRecord({ title: '草稿', platform: { code: 'weibo', label: '微博' } })
    await expect(service.updateRecord(row.id, { status: 'nope' })).rejects.toThrow('未知的发布状态')
    await expect(service.updateRecord(row.id, { url: 'file:///C:/secret.txt' })).rejects.toThrow('http')
    await expect(service.updateRecord(row.id, { plannedAt: '不是时间' })).rejects.toThrow('计划时间格式不正确')
    await expect(service.updateRecord(row.id, { title: '  ' })).rejects.toThrow('标题为空')
    // 标题缺省时用摘要首行兜底。
    const fallback = await service.createRecord({ summary: '第一行摘要\n第二行' })
    expect(fallback.title).toBe('第一行摘要')
  })

  it('filters by status, platform and keyword, then pages', async () => {
    const service = await newService()
    for (let index = 1; index <= 5; index += 1) {
      await service.createRecord({
        title: `记录 ${index}`,
        platform: index % 2 ? { code: 'douyin', label: '抖音' } : { code: 'xiaohongshu', label: '小红书' },
        status: index <= 2 ? 'published' : 'draft',
        summary: index === 5 ? '特殊关键词在这里' : '',
      })
    }
    const all = await service.records({}) as { total: number }
    expect(all.total).toBe(5)
    expect((await service.records({ status: 'published' }) as { total: number }).total).toBe(2)
    expect((await service.records({ platform: 'douyin' }) as { total: number }).total).toBe(3)
    expect((await service.records({ keyword: '特殊关键词' }) as { total: number }).total).toBe(1)
    const page = await service.records({ pageSize: 2, page: 3 }) as { total: number; page: number; pages: number; items: unknown[] }
    expect(page).toMatchObject({ total: 5, page: 3, pages: 3 })
    expect(page.items).toHaveLength(1)
    // 状态中文名与平台清单供界面下拉使用。
    expect(statusLabel('published')).toBe('已发布')
    const state = await service.state() as { platforms: Array<{ code: string; label: string }>; publishStatuses: Array<{ value: string }> }
    // 平台清单与分发注册表同口径，但只给 code / label（没有发布地址）。
    expect(state.platforms.find(item => item.code === 'douyin')).toEqual({ code: 'douyin', label: '抖音' })
    expect(Object.keys(state.platforms[0] ?? {}).sort()).toEqual(['code', 'label'])
    expect(state.publishStatuses.map(item => item.value)).toContain('archived')
  })

  it('saves a breakdown result as a draft, referencing ids only', async () => {
    const service = await newService()
    const material = await service.register({ name: '稿子.txt', text: '原文' })
    const asset = await service.saveAsset({ materialId: material.id, preset: 'oral-polish', result: '整理后的口播稿' })
    const draft = await service.draftFromAsset({ assetId: asset.id, platform: { code: 'weixin', label: '公众号' } })
    expect(draft).toMatchObject({ status: 'draft', materialId: material.id, assetId: asset.id, summary: '整理后的口播稿' })
    expect(draft.title).toBe(asset.title)
    expect(draft.platform).toEqual({ code: 'weixin', label: '公众号' })
    const detail = await service.record(draft.id) as Record<string, unknown>
    expect(detail.materialTitle).toBe(material.title)
    expect(detail.assetTitle).toBe(asset.title)
    await expect(service.draftFromAsset({ assetId: 999 })).rejects.toThrow('拆解结果不存在')
    await expect(service.draftFromAsset({})).rejects.toThrow('请先选择一条拆解结果')
  })

  it('exports one record or a filtered batch as md / txt / json / csv', async () => {
    const service = await newService()
    const first = await service.createRecord({
      title: '公众号长文',
      summary: '正文摘要',
      platform: { code: 'weixin', label: '公众号' },
      status: 'published',
      url: 'https://example.com/a',
      note: '阅读 1.2 万',
    })
    await service.createRecord({ title: '抖音口播', platform: { code: 'douyin', label: '抖音' }, status: 'draft' })

    const md = await service.exportRecords({ format: 'md' })
    expect(md.fileName.endsWith('.md')).toBe(true)
    expect(md.content).toContain('## 公众号长文')
    expect(md.content).toContain('- 状态：已发布')
    expect(md.content).toContain('- 发布链接：https://example.com/a')
    expect(md.content).toContain('> 结果备注：阅读 1.2 万')

    const txt = await service.exportRecords({ format: 'txt', status: 'draft' })
    expect(txt.content).toContain('[#2] 抖音口播')
    expect(txt.content).not.toContain('公众号长文')

    const json = JSON.parse((await service.exportRecords({ format: 'json', id: first.id })).content) as {
      count: number
      scope: string
      records: Array<Record<string, unknown>>
    }
    expect(json.count).toBe(1)
    expect(json.scope).toContain('#1')
    expect(json.records[0]).toMatchObject({ title: '公众号长文', platform: '公众号', statusLabel: '已发布', url: 'https://example.com/a' })

    const csv = await service.exportRecords({ format: 'csv' })
    expect(csv.content.startsWith('\ufeff')).toBe(true)
    const lines = csv.content.replace(/^\ufeff/, '').trim().split('\n')
    expect(lines).toHaveLength(3)
    expect(lines[0]).toContain('"发布链接"')
    // 按 id 倒序：最新的记录在第一行。
    expect(lines[1]).toContain('"抖音口播"')
    expect(lines[2]).toContain('"公众号长文"')
    // 引号被转义：带引号的备注仍是一个单元格。
    const quoted = await service.createRecord({ title: '带"引号"的标题', note: 'a,"b"' })
    const quotedCsv = (await service.exportRecords({ format: 'csv', id: quoted.id })).content
    expect(quotedCsv).toContain('"带""引号""的标题"')
    expect(quotedCsv).toContain('"a,""b"""')
    await expect(service.exportRecords({ format: 'doc' })).rejects.toThrow('不支持的导出格式')
  })

  it('never writes absolute paths into the ledger or its exports', async () => {
    const service = await newService()
    // 素材登记只留文件名：台账引用它时也不应带出目录。
    const material = await service.register({ name: 'C:\\Users\\me\\clip.mp4', mime: 'video/mp4', data: Buffer.from('v').toString('base64') })
    const asset = await service.saveAsset({ materialId: material.id, result: '结果' })
    const record = await service.createRecord({ title: '本地素材发布', materialId: material.id, assetId: asset.id })
    const detail = await service.record(record.id) as Record<string, unknown>
    expect(detail.materialTitle).toBe('clip')
    expect(JSON.stringify(detail)).not.toContain('Users')
    const file = await service.exportRecords({ format: 'json' })
    const parsed = JSON.parse(file.content) as { records: Array<Record<string, unknown>> }
    expect(parsed.records[0]?.materialTitle).toBe('clip')
    expect(file.content).not.toContain('Users')
    // 数据文件里同样没有素材目录，只有文件名。
    const raw = await readFile(await storePath(), 'utf8')
    expect(raw).toContain('clip.mp4')
    expect(raw).not.toContain('Users')
    expect(raw).not.toContain('creatorhub/materials')
  })

  it('reads a legacy v1 file and survives a corrupted one', async () => {
    const file = await storePath()
    await mkdir(join(file, '..'), { recursive: true })
    // 旧文件：只有素材与资产，没有台账字段。
    await writeFile(file, JSON.stringify({
      version: 1,
      counters: { materials: 1, assets: 0 },
      materials: [{
        id: 1, title: '旧素材', source: 'UPLOAD', kind: 'text', fileName: 'a.txt', mime: 'text/plain', bytes: 2,
        text: '旧', textStatus: 'READY', textError: '', note: '', hasFile: false,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      assets: [],
    }), 'utf8')
    const service = CreatorService.create(new Context(), () => settings, { llm: fakeLlm() })
    const state = await service.state() as { counts: { materials: number; records: number } }
    expect(state.counts).toMatchObject({ materials: 1, records: 0 })
    const created = await service.createRecord({ title: '新记录' })
    expect(created.id).toBe(1)

    // 损坏的 JSON：按空库启动，不抛错；写入时覆盖成合法文件。
    await writeFile(file, '{ 这不是 JSON', 'utf8')
    const store = new CreatorStore(file)
    await store.init()
    expect(store.snapshot()).toMatchObject({ version: 2, records: [], materials: [] })
    const ledger = new PublishLedger(store)
    await ledger.create({ title: '恢复后新建' })
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ version: 2, counters: { records: 1 } })
  })

  it('renders exports without a service and normalizes helpers', () => {
    expect(normalizePlatform('douyin')).toEqual({ code: 'douyin', label: '抖音' })
    expect(normalizePlatform({ code: 'unknown-code', label: '' })).toEqual({ code: 'unknown-code', label: '' })
    expect(normalizePlatform(null)).toEqual({ code: '', label: '' })
    expect(platformLabel('xiaohongshu')).toBe('小红书')
    expect(platformChoices().length).toBeGreaterThan(0)
    expect(normalizeLedgerFormat('CSV')).toBe('csv')
    const empty = renderLedgerExport('md', [], { scope: '全部记录' })
    expect(empty.content).toContain('（没有符合条件的记录）')
    expect(empty.fileName.startsWith('发布台账-')).toBe(true)
  })
})
