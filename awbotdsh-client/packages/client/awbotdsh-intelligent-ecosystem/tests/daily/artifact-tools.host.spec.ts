/**
 * 产物聚合与图片库的 Agent 工具：daily_artifact_list / daily_artifact_get /
 * daily_artifact_history / daily_image_save / daily_image_ocr。
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { dailyTools } from '../../src/daily/tools.ts'
import type { DailyService } from '../../src/daily/service.ts'
import type { ArtifactHistoryItem, ArtifactListResult, ArtifactSummary } from '../../src/daily/artifacts.ts'
import { removeTreeTolerant } from '../helpers/cleanup.host.ts'

const exec = { signal: new AbortController().signal } as never

let home: string
let originHome: string | undefined

beforeAll(() => {
  originHome = process.env.DSH_HOME
  home = mkdtempSync(join(tmpdir(), 'awb-tool-'))
  process.env.DSH_HOME = home
})

afterEach(() => {
  // 每个用例保持同一个 DSH_HOME；单个用例内产生的图片库文件随进程结束统一清理。
  process.env.DSH_HOME = home
})

afterAll(async () => {
  if (originHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originHome
  await removeTreeTolerant(home)
})

const AT = '2026-01-02T00:00:00.000Z'

function fakeService () {
  return {
    word: {
      list: () => [
        { id: 1, title: '年度总结', blockCount: 3, charCount: 120, createdAt: AT, updatedAt: '2026-01-05T00:00:00.000Z' },
      ],
      revisions: (_id: number) => [{ label: 'AI 改写摘要', instruction: '精简', at: '2026-01-03T00:00:00.000Z', canRevert: true }],
      trackedRevisions: (_id: number) => [
        { id: 'r1', blockId: 'b1', kind: 'replace', summary: '替换段落', author: 'me', createdAt: AT, status: 'pending' },
      ],
    },
    ppt: {
      list: () => [
        { id: 2, title: '季度汇报', slideCount: 8, styleName: '商务蓝', createdAt: AT, updatedAt: '2026-01-04T00:00:00.000Z' },
      ],
      revisions: (_id: number) => [{ label: 'AI 生成大纲', index: 1, canRevert: true }],
    },
    excel: {
      list: () => [
        { id: 3, title: '预算表', sheetCount: 2, rowCount: 40, createdAt: AT, updatedAt: '2026-01-03T00:00:00.000Z' },
      ],
      revisions: (_id: number) => [{ label: 'AI 添加公式', at: '2026-01-03T06:00:00.000Z', canRevert: true }],
    },
    pdf: {
      list: () => [
        { id: 4, name: '合同.pdf', pages: 5, encrypted: false, bytes: 2048, createdAt: AT, updatedAt: '2026-01-02T00:00:00.000Z' },
      ],
      snapshots: async () => [{ id: 's-pdf', label: '快照 v1', at: '2026-01-02T01:00:00.000Z', bytes: 1024 }],
    },
    mindmap: {
      list: () => [
        { id: 'mm1', title: '产品规划', nodeCount: 6, updatedAt: '2026-01-02T12:00:00.000Z' },
      ],
    },
    flowchart: {
      list: () => [
        { id: 'fc1', title: '审批流程', nodeCount: 4, edgeCount: 3, updatedAt: '2026-01-02T13:00:00.000Z' },
      ],
    },
    prototype: {
      list: () => [
        { id: 'pr1', title: '登录原型', pageCount: 2, nodeCount: 9, updatedAt: '2026-01-02T14:00:00.000Z' },
      ],
    },
    presentation: {
      list: () => [
        { id: 5, title: '演示画布', frameCount: 3, createdAt: AT, updatedAt: '2026-01-02T15:00:00.000Z' },
      ],
    },
    local: {
      list: () => [
        { id: 6, name: '客户台账', rowCount: 12, createdAt: AT, updatedAt: '2026-01-02T16:00:00.000Z' },
      ],
    },
    memos: {
      list: () => ({
        memos: [
          { id: 7, name: '会议备忘', content: '记录本周要点', createdAt: AT, updatedAt: '2026-01-02T17:00:00.000Z' },
        ],
        total: 1,
      }),
    },
  }
}

function toolOf (tools: ToolDefinition[], name: string): ToolDefinition {
  const found = tools.find(tool => tool.name === name)
  if (!found) throw new Error(`tool missing: ${name}`)
  return found
}

const PNG_BASE64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')

describe('artifact & image daily tools', () => {
  it('declares the 5 artifact tools as bilingual deferred tools', () => {
    const tools = dailyTools(fakeService() as unknown as DailyService)
    const names = ['daily_artifact_list', 'daily_artifact_get', 'daily_artifact_history', 'daily_image_save', 'daily_image_ocr']
    for (const name of names) {
      const tool = toolOf(tools, name)
      expect(tool.deferLoading).toBe(true)
      expect(tool.description).toMatch(/[\u4e00-\u9fff]/)
      expect(tool.description).toMatch(/英文[:：]\s*[A-Za-z]/)
    }
  })

  it('lists all artifacts across domains and supports kind filter, keyword search and paging', async () => {
    const tools = dailyTools(fakeService() as unknown as DailyService)
    const list = toolOf(tools, 'daily_artifact_list')

    const all = await list.execute({}, exec) as ArtifactListResult
    expect(all.total).toBe(10)
    expect(all.items.map(item => item.kind).sort()).toEqual([
      'excel', 'flowchart', 'memo', 'mindmap', 'pdf', 'ppt', 'presentation', 'prototype', 'table', 'word',
    ])
    expect(all.counts.word).toBe(1)
    expect(all.counts.mindmap).toBe(1)

    const words = await list.execute({ kind: 'word' }, exec) as ArtifactListResult
    expect(words.total).toBe(1)
    expect(words.items[0]).toMatchObject({ id: 'word:1', kind: 'word', rawId: 1, title: '年度总结' })

    const searched = await list.execute({ q: '流程' }, exec) as ArtifactListResult
    expect(searched.items.map(item => item.id)).toEqual(['flowchart:fc1'])

    const paged = await list.execute({ limit: 2, offset: 1 }, exec) as ArtifactListResult
    expect(paged.items).toHaveLength(2)
    expect(paged.total).toBe(10)
  })

  it('gets one artifact summary by kind and id', async () => {
    const tools = dailyTools(fakeService() as unknown as DailyService)
    const get = toolOf(tools, 'daily_artifact_get')

    const word = await get.execute({ kind: 'word', id: '1' }, exec) as ArtifactSummary
    expect(word).toMatchObject({ id: 'word:1', kind: 'word', rawId: 1, title: '年度总结', editable: true })

    const missing = await get.execute({ kind: 'word', id: '999' }, exec)
    expect(missing).toBeNull()
  })

  it('lists history entries for word (ai history + tracked revisions), ppt/excel (ai history) and pdf (snapshots)', async () => {
    const tools = dailyTools(fakeService() as unknown as DailyService)
    const history = toolOf(tools, 'daily_artifact_history')

    const wordHistory = await history.execute({ kind: 'word', id: '1' }, exec) as ArtifactHistoryItem[]
    expect(wordHistory).toEqual([
      { id: 'ai:0', label: 'AI 改写摘要', at: '2026-01-03T00:00:00.000Z', kind: 'ai-history', canRevert: true },
      { id: 'revision:r1', label: '替换段落', at: AT, kind: 'revision', canRevert: true },
    ])

    const pptHistory = await history.execute({ kind: 'ppt', id: '2' }, exec) as ArtifactHistoryItem[]
    expect(pptHistory).toEqual([{ id: 'ai:1', label: 'AI 生成大纲', at: '', kind: 'ai-history', canRevert: true }])

    const excelHistory = await history.execute({ kind: 'excel', id: '3' }, exec) as ArtifactHistoryItem[]
    expect(excelHistory).toEqual([
      { id: 'ai:2026-01-03T06:00:00.000Z', label: 'AI 添加公式', at: '2026-01-03T06:00:00.000Z', kind: 'ai-history', canRevert: true },
    ])

    const pdfHistory = await history.execute({ kind: 'pdf', id: '4' }, exec) as ArtifactHistoryItem[]
    expect(pdfHistory).toEqual([{ id: 's-pdf', label: '快照 v1', at: '2026-01-02T01:00:00.000Z', kind: 'snapshot', canRevert: true }])

    const empty = await history.execute({ kind: 'table', id: '6' }, exec) as ArtifactHistoryItem[]
    expect(empty).toEqual([])
  })

  it('saves an image artifact from base64 and exposes it in the artifact list', async () => {
    const tools = dailyTools(fakeService() as unknown as DailyService)
    const save = toolOf(tools, 'daily_image_save')

    const saved = await save.execute({
      name: 'diagram.png',
      base64: `data:image/png;base64,${PNG_BASE64}`,
      source: 'upload',
    }, exec) as ArtifactSummary
    expect(saved.kind).toBe('image')
    expect(saved.title).toBe('diagram.png')
    expect(saved.rawId).toMatch(/^img-/)
    expect(saved.size).toBe(8)
    expect(saved.editable).toBe(false)
    expect(saved.previewKind).toBe('image')
    expect(saved.previewUrl).toBe(`/api/intelligent-work/daily/download?what=image&id=${encodeURIComponent(String(saved.rawId))}`)

    const list = toolOf(tools, 'daily_artifact_list')
    const images = await list.execute({ kind: 'image' }, exec) as ArtifactListResult
    expect(images.items.some(item => item.id === saved.id)).toBe(true)
    expect(images.counts.image).toBeGreaterThanOrEqual(1)

    const get = toolOf(tools, 'daily_artifact_get')
    const fetched = await get.execute({ kind: 'image', id: String(saved.rawId) }, exec) as ArtifactSummary
    expect(fetched).toEqual(saved)
  })

  it('rejects unsupported image extensions without writing files', async () => {
    const tools = dailyTools(fakeService() as unknown as DailyService)
    const save = toolOf(tools, 'daily_image_save')
    await expect(save.execute({ name: 'notes.txt', base64: PNG_BASE64 }, exec)).rejects.toThrow(/不支持的图片格式/)
  })

  it('daily_image_ocr reports a missing image before spawning tesseract', async () => {
    const tools = dailyTools(fakeService() as unknown as DailyService)
    const ocr = toolOf(tools, 'daily_image_ocr')
    await expect(ocr.execute({ id: 'img-missing' }, exec)).rejects.toThrow(/图片不存在/)
  })
})
