/**
 * 导出弹窗 → 后端 → 剪映草稿的集成契约：
 * exportEditorDraft 接受导出画布尺寸（width/height），AipddCutService.aipddcutEditorAction
 * 的 export 分支透传 body.width/body.height，最终写入 draft_content.json 的 canvas_config，
 * 且不修改已保存的剪辑文档本身。
 */
import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AipddCutService } from '../src/app/aipddcut-service.js'
import { bindRoot } from '../src/tools/aipddcut/paths.js'
import {
  exportEditorDraft,
  loadEditorDocument,
  saveEditorDocument,
  type EditorDocumentRecord,
} from '../src/tools/aipddcut/editor-persist.js'

let home = ''

/** 最小合法 PNG 头（仅用于图片尺寸探测）。 */
function png(width = 64, height = 64): Buffer {
  const buffer = Buffer.alloc(33)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(buffer, 0)
  buffer.writeUInt32BE(13, 8)
  buffer.write('IHDR', 12, 'ascii')
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  return buffer
}

/** 构造并保存一份 1080×1920 的剪辑文档：一个 image 片段 + 一个文字片段。 */
async function seedEditorDocument(): Promise<EditorDocumentRecord> {
  const imagePath = join(home, 'photo.png')
  await writeFile(imagePath, png(64, 64))
  const now = new Date().toISOString()
  const saved = await saveEditorDocument({
    id: '',
    name: '导出集成测试',
    width: 1080,
    height: 1920,
    fps: 30,
    playheadUs: 0,
    tracks: [
      { id: 'video-1', kind: 'video', name: '视频 1', locked: false, muted: false, hidden: false },
      { id: 'text-1', kind: 'text', name: '文字 1', locked: false, muted: false, hidden: false },
    ],
    clips: [
      {
        id: 'clip-image',
        trackId: 'video-1',
        name: '图片',
        path: imagePath,
        kind: 'image',
        startUs: 0,
        durationUs: 3_000_000,
        trimStartUs: 0,
        speed: 1,
        volume: 1,
        text: '',
      },
      {
        id: 'clip-text',
        trackId: 'text-1',
        name: '标题',
        path: '',
        kind: 'text',
        startUs: 0,
        durationUs: 2_000_000,
        trimStartUs: 0,
        speed: 1,
        volume: 1,
        text: '标题字幕',
      },
    ],
    createdAt: now,
    updatedAt: now,
  })
  return loadEditorDocument(saved.id)
}

/** 读取草稿目录里 draft_content.json 的画布尺寸。 */
function readCanvas(draftDir: string): { width: number; height: number } {
  const content = JSON.parse(readFileSync(join(draftDir, 'draft_content.json'), 'utf8')) as {
    canvas_config?: { width?: number; height?: number }
  }
  return { width: content.canvas_config?.width ?? 0, height: content.canvas_config?.height ?? 0 }
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'jianying-export-integration-'))
  process.env.DSH_HOME = home
  bindRoot('')
})

afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

describe('exportEditorDraft：画布尺寸', () => {
  it('不带尺寸时草稿使用文档尺寸（1080×1920）', async () => {
    const document = await seedEditorDocument()
    const result = await exportEditorDraft(document, { name: '导出测试', install: false })
    expect(result.draftDir).toContain('导出测试')
    expect(result.installError).toBeNull()
    expect(result.warnings.filter(warning => !warning.includes('photo.png'))).toEqual([])
    expect(readCanvas(result.draftDir)).toEqual({ width: 1080, height: 1920 })
  })

  it('带 width/height 时草稿使用导出尺寸，且不修改原文档对象', async () => {
    const document = await seedEditorDocument()
    const before = JSON.stringify(document)
    const result = await exportEditorDraft(document, {
      name: '横屏导出',
      install: false,
      width: 1920,
      height: 1080,
    })
    expect(readCanvas(result.draftDir)).toEqual({ width: 1920, height: 1080 })
    expect(document.width).toBe(1080)
    expect(document.height).toBe(1920)
    expect(JSON.stringify(document)).toBe(before)
    const reloaded = await loadEditorDocument(document.id)
    expect({ width: reloaded.width, height: reloaded.height }).toEqual({ width: 1080, height: 1920 })
  })

  it('尺寸四舍五入，边界 16..7680 有效', async () => {
    const document = await seedEditorDocument()
    const rounded = await exportEditorDraft(document, {
      name: '取整导出',
      install: false,
      width: 1280.6,
      height: 720.4,
    })
    expect(readCanvas(rounded.draftDir)).toEqual({ width: 1281, height: 720 })
    const min = await exportEditorDraft(document, { name: '最小导出', install: false, width: 16, height: 16 })
    expect(readCanvas(min.draftDir)).toEqual({ width: 16, height: 16 })
    const max = await exportEditorDraft(document, { name: '最大导出', install: false, width: 7680, height: 7680 })
    expect(readCanvas(max.draftDir)).toEqual({ width: 7680, height: 7680 })
  })

  it('非法尺寸（0、负数、NaN、Infinity、越界）被忽略并回退到文档尺寸', async () => {
    const document = await seedEditorDocument()
    const cases: Array<{ name: string; width?: number; height?: number }> = [
      { name: '零尺寸', width: 0, height: 0 },
      { name: '负数尺寸', width: -1920, height: -1080 },
      { name: 'NaN 尺寸', width: Number.NaN, height: Number.NaN },
      { name: 'Infinity 尺寸', width: Number.POSITIVE_INFINITY, height: Number.NEGATIVE_INFINITY },
      { name: '过小尺寸', width: 15, height: 15 },
      { name: '过大尺寸', width: 7681, height: 99999 },
      { name: '只给宽度', width: 1920 },
      { name: '只给高度', height: 1080 },
    ]
    for (const item of cases) {
      const result = await exportEditorDraft(document, {
        name: item.name,
        install: false,
        ...(item.width === undefined ? {} : { width: item.width }),
        ...(item.height === undefined ? {} : { height: item.height }),
      })
      const expected = {
        width: item.width === undefined || item.width < 16 || item.width > 7680 || !Number.isFinite(item.width) ? 1080 : Math.round(item.width),
        height: item.height === undefined || item.height < 16 || item.height > 7680 || !Number.isFinite(item.height) ? 1920 : Math.round(item.height),
      }
      expect(readCanvas(result.draftDir), item.name).toEqual(expected)
    }
  })
})

describe('AipddCutService.aipddcutEditorAction：export 透传 width/height', () => {
  function makeService(): AipddCutService {
    return Object.create(AipddCutService.prototype) as AipddCutService
  }

  it('透传 body.width/body.height 到生成的草稿', async () => {
    const document = await seedEditorDocument()
    const service = makeService()
    const result = await service.aipddcutEditorAction({
      action: 'export',
      documentId: document.id,
      install: false,
      name: '服务导出',
      width: 1920,
      height: 1080,
    }) as { ok: boolean; draftDir: string; installError: string | null }
    expect(result.ok).toBe(true)
    expect(result.installError).toBeNull()
    expect(readCanvas(result.draftDir)).toEqual({ width: 1920, height: 1080 })
    const reloaded = await loadEditorDocument(document.id)
    expect({ width: reloaded.width, height: reloaded.height }).toEqual({ width: 1080, height: 1920 })
  })

  it('缺省或非法 body.width/body.height 不传，草稿回退到文档尺寸', async () => {
    const document = await seedEditorDocument()
    const service = makeService()
    const omitted = await service.aipddcutEditorAction({
      action: 'export',
      documentId: document.id,
      install: false,
      name: '服务缺省导出',
    }) as { draftDir: string }
    expect(readCanvas(omitted.draftDir)).toEqual({ width: 1080, height: 1920 })
    const invalid = await service.aipddcutEditorAction({
      action: 'export',
      documentId: document.id,
      install: false,
      name: '服务非法导出',
      width: 0,
      height: Number.NaN,
    }) as { draftDir: string }
    expect(readCanvas(invalid.draftDir)).toEqual({ width: 1080, height: 1920 })
    const nonNumeric = await service.aipddcutEditorAction({
      action: 'export',
      documentId: document.id,
      install: false,
      name: '服务字符串导出',
      width: '1920',
      height: '1080',
    }) as { draftDir: string }
    expect(readCanvas(nonNumeric.draftDir)).toEqual({ width: 1080, height: 1920 })
  })
})
