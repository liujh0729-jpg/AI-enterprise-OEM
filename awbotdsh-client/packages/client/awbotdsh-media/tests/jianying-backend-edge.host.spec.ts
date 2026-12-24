import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AipddCutService } from '../src/app/aipddcut-service.js'
import {
  draftCoverFile,
  draftsRoot,
  inspectDraft,
  listDrafts,
  listTrashedDrafts,
  purgeDraft,
  restoreDraft,
  runDraftAction,
  trashDraft,
} from '../src/tools/aipddcut/library.js'
import { bindRoot } from '../src/tools/aipddcut/paths.js'
import {
  editorDocumentFromDraft,
  loadEditorDocument,
  normalizeEditorDocument,
  saveEditorDocument,
} from '../src/tools/aipddcut/editor-persist.js'

const COVER_BYTES = Buffer.from('fake-cover-bytes')

let home = ''

function trashRoot(): string {
  return join(draftsRoot(), '.trash')
}

interface SeedDraftOptions {
  readonly name?: string
  readonly cover?: boolean
  readonly assetBytes?: number
  readonly content?: Record<string, unknown>
}

/** 在草稿区里造一份最小可识别的草稿目录（draft_content.json + 可选封面与素材）。 */
async function seedDraft(id: string, options: SeedDraftOptions = {}): Promise<string> {
  const dir = join(draftsRoot(), id)
  await mkdir(dir, { recursive: true })
  const content = options.content ?? {
    name: options.name ?? id,
    canvas_config: { width: 1080, height: 1920 },
    duration: 2_000_000,
    tracks: [],
    materials: {},
  }
  await writeFile(join(dir, 'draft_content.json'), JSON.stringify(content), 'utf8')
  if (options.cover !== false) await writeFile(join(dir, 'draft_cover.jpg'), COVER_BYTES)
  if (options.assetBytes !== undefined) {
    await mkdir(join(dir, 'assets', 'video'), { recursive: true })
    await writeFile(join(dir, 'assets', 'video', 'material.bin'), Buffer.alloc(options.assetBytes, 1))
  }
  return dir
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-jianying-edge-'))
  process.env.DSH_HOME = home
  bindRoot('')
})

afterEach(async () => {
  delete process.env.DSH_HOME
  bindRoot('')
  await rm(home, { recursive: true, force: true })
})

describe('草稿回收站', () => {
  it('trashDraft 把草稿目录移入 drafts/.trash/<id>，草稿列表不再包含它，最近删除带原名称与 deletedAt', async () => {
    await seedDraft('草稿甲', { name: '甲项目' })
    expect((await listDrafts()).map(draft => draft.id)).toContain('草稿甲')

    const result = await trashDraft('草稿甲')
    expect(result).toEqual({ ok: true, id: '草稿甲' })
    expect(existsSync(join(draftsRoot(), '草稿甲'))).toBe(false)
    expect(existsSync(join(trashRoot(), '草稿甲', 'draft_content.json'))).toBe(true)

    const drafts = await listDrafts()
    expect(drafts.map(draft => draft.id)).not.toContain('草稿甲')
    expect(drafts.some(draft => draft.id === '.trash')).toBe(false)

    const trashed = await listTrashedDrafts()
    expect(trashed).toHaveLength(1)
    expect(trashed[0]?.id).toBe('草稿甲')
    expect(trashed[0]?.name).toBe('甲项目')
    expect(trashed[0]?.deletedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    expect(Number.isNaN(Date.parse(trashed[0]?.deletedAt ?? ''))).toBe(false)
  })

  it('再次 trashDraft 同名 id 不会失败（恢复后再删除、手工同名回收项）', async () => {
    await seedDraft('重复删除', { name: '第一份' })
    await trashDraft('重复删除')
    await restoreDraft('重复删除')
    await trashDraft('重复删除')
    expect((await listTrashedDrafts()).map(item => item.id)).toEqual(['重复删除'])

    // 手工造一个同名回收项与过期索引条目：trashDraft 应先腾位置，再移入新草稿并刷新名称。
    await seedDraft('重复删除', { name: '第二份' })
    await writeFile(join(trashRoot(), '重复删除', 'stale.txt'), 'old', 'utf8')
    await writeFile(join(trashRoot(), 'index.json'), JSON.stringify({
      entries: [{ id: '重复删除', name: '旧名称', deletedAt: '2020-01-01T00:00:00.000Z' }],
    }), 'utf8')

    const result = await trashDraft('重复删除')
    expect(result).toEqual({ ok: true, id: '重复删除' })
    expect(existsSync(join(trashRoot(), '重复删除', 'stale.txt'))).toBe(false)
    expect(existsSync(join(trashRoot(), '重复删除', 'draft_content.json'))).toBe(true)
    const trashed = await listTrashedDrafts()
    expect(trashed).toHaveLength(1)
    expect(trashed[0]?.name).toBe('第二份')
    expect(trashed[0]?.deletedAt).not.toBe('2020-01-01T00:00:00.000Z')
  })

  it('restoreDraft 移回 drafts/<id> 并从最近删除消失；目标已存在时报错', async () => {
    await seedDraft('恢复测试', { name: '可恢复' })
    await trashDraft('恢复测试')

    // 同名草稿已在草稿区：恢复不能覆盖已有草稿。
    await seedDraft('恢复测试', { name: '占位草稿' })
    await expect(restoreDraft('恢复测试')).rejects.toThrow('已存在，无法恢复')
    expect(existsSync(join(trashRoot(), '恢复测试'))).toBe(true)
    expect((await listTrashedDrafts()).map(item => item.id)).toContain('恢复测试')

    await rm(join(draftsRoot(), '恢复测试'), { recursive: true, force: true })
    const restored = await restoreDraft('恢复测试')
    expect(restored.id).toBe('恢复测试')
    expect(restored.name).toBe('可恢复')
    expect(existsSync(join(draftsRoot(), '恢复测试', 'draft_content.json'))).toBe(true)
    expect(existsSync(join(trashRoot(), '恢复测试'))).toBe(false)
    expect((await listTrashedDrafts()).map(item => item.id)).not.toContain('恢复测试')

    await expect(restoreDraft('不存在草稿')).rejects.toThrow('最近删除里没有这份草稿')
  })

  it('purgeDraft 彻底删除回收项，不存在时报错', async () => {
    await seedDraft('彻底删除', { name: '待清理' })
    await trashDraft('彻底删除')
    expect(existsSync(join(trashRoot(), '彻底删除'))).toBe(true)

    expect(await purgeDraft('彻底删除')).toEqual({ ok: true, id: '彻底删除' })
    expect(existsSync(join(trashRoot(), '彻底删除'))).toBe(false)
    expect(await listTrashedDrafts()).toEqual([])
    expect((await listDrafts()).map(draft => draft.id)).not.toContain('彻底删除')

    await expect(purgeDraft('彻底删除')).rejects.toThrow('最近删除里没有这份草稿')
  })

  it('runDraftAction 的 trash/restore/purge 与直接函数等价', async () => {
    await seedDraft('动作甲', { name: '甲' })
    await seedDraft('动作乙', { name: '乙' })

    expect(await runDraftAction({ action: 'trash', id: '动作甲' })).toEqual({ ok: true, action: 'trash' })
    expect((await listDrafts()).map(draft => draft.id)).not.toContain('动作甲')
    expect((await listTrashedDrafts()).map(item => item.id)).toContain('动作甲')

    const restored = await runDraftAction({ action: 'restore', id: '动作甲' })
    expect(restored.ok).toBe(true)
    expect(restored.action).toBe('restore')
    expect(restored.draft?.id).toBe('动作甲')
    expect((await listDrafts()).map(draft => draft.id)).toContain('动作甲')
    expect((await listTrashedDrafts()).map(item => item.id)).not.toContain('动作甲')

    await runDraftAction({ action: 'trash', id: '动作乙' })
    expect(await runDraftAction({ action: 'purge', id: '动作乙' })).toEqual({ ok: true, action: 'purge' })
    expect(existsSync(join(trashRoot(), '动作乙'))).toBe(false)

    await expect(runDraftAction({ action: 'trash', id: '不存在' })).rejects.toThrow('草稿不存在')
    await expect(runDraftAction({ action: 'restore', id: '不存在' })).rejects.toThrow('最近删除里没有这份草稿')
    await expect(runDraftAction({ action: 'purge', id: '不存在' })).rejects.toThrow('最近删除里没有这份草稿')
  })

  it('draftCoverFile 在草稿进回收站后仍能返回封面文件', async () => {
    const dir = await seedDraft('封面草稿')
    expect(draftCoverFile('封面草稿')).toBe(join(dir, 'draft_cover.jpg'))

    await trashDraft('封面草稿')
    const trashedCover = draftCoverFile('封面草稿')
    expect(trashedCover).toBe(join(trashRoot(), '封面草稿', 'draft_cover.jpg'))
    expect(existsSync(trashedCover)).toBe(true)

    await purgeDraft('封面草稿')
    expect(() => draftCoverFile('封面草稿')).toThrow('草稿没有封面')

    await seedDraft('无封面草稿', { cover: false })
    expect(() => draftCoverFile('无封面草稿')).toThrow('草稿没有封面')
  })

  it('listDrafts 与 inspectDraft 的 sizeBytes 包含草稿内素材文件大小', async () => {
    const content = {
      name: '大小测试',
      canvas_config: { width: 1080, height: 1920 },
      duration: 2_000_000,
      tracks: [],
      materials: {},
    }
    await seedDraft('大小测试', { content, assetBytes: 4096 })
    const expected = Buffer.byteLength(JSON.stringify(content)) + COVER_BYTES.length + 4096

    const listed = (await listDrafts()).find(draft => draft.id === '大小测试')
    expect(listed?.sizeBytes).toBeGreaterThan(0)
    expect(listed?.sizeBytes).toBe(expected)
    const inspected = await inspectDraft('大小测试')
    expect(inspected.sizeBytes).toBe(expected)
    expect(inspected.sizeBytes).toBeGreaterThan(4096)
  })

  it('不安全的草稿 id 被 safeId 拒绝', async () => {
    const badIds = ['../evil', '..', '.', '', '   ', 'a/b', 'a\\b', 'a:b', 'a*b', 'a\u0000b']
    for (const id of badIds) {
      await expect(trashDraft(id)).rejects.toThrow('草稿标识无效')
      await expect(restoreDraft(id)).rejects.toThrow('草稿标识无效')
      await expect(purgeDraft(id)).rejects.toThrow('草稿标识无效')
      expect(() => draftCoverFile(id)).toThrow('草稿标识无效')
    }
  })

  it('带首尾空白的 id 重复移入回收站时，旧索引条目被替换且只保留一条记录', async () => {
    await seedDraft('空白草稿', { name: '第一份' })
    await trashDraft('空白草稿')
    await seedDraft('空白草稿', { name: '第二份' })

    // safeId 会 trim id，清理旧索引时也按 trim 后的 id 比较。
    expect(await trashDraft(' 空白草稿 ')).toEqual({ ok: true, id: '空白草稿' })
    const trashed = await listTrashedDrafts()
    expect(trashed.filter(item => item.id === '空白草稿')).toHaveLength(1)
    expect(trashed.map(item => item.name)).toEqual(['第二份'])
  })
})

describe('文档归一化与持久化', () => {
  it('normalizeEditorDocument 保留合法 markers、非法颜色回退 yellow、缺失 id 自动补全、超过 200 条截断，并保留 name', () => {
    const document = normalizeEditorDocument({
      name: '  我的工程  ',
      tracks: [{ id: 'video-1', kind: 'video', name: '视频 1' }],
      markers: [
        { id: 'custom-1', timeUs: 1_000_000, name: '高潮', color: 'purple' },
        { timeUs: -100, name: '缺 id 非法色', color: 'pink' },
        { id: '', timeUs: 'abc', name: 'x'.repeat(100), color: 'red' },
        { id: 'custom-4', timeUs: 2_000_000, name: '白', color: 'white' },
        { id: 'custom-5', timeUs: 3_000_000, name: '黄', color: 'yellow' },
        { id: 'custom-6', timeUs: 4_000_000, name: '绿', color: 'green' },
        { id: 'custom-7', timeUs: 5_000_000, name: '蓝', color: 'blue' },
      ],
    })
    expect(document.name).toBe('我的工程')
    expect(document.markers).toEqual([
      { id: 'custom-1', timeUs: 1_000_000, name: '高潮', color: 'purple' },
      { id: 'mk-2', timeUs: 0, name: '缺 id 非法色', color: 'yellow' },
      { id: 'mk-3', timeUs: 0, name: 'x'.repeat(60), color: 'red' },
      { id: 'custom-4', timeUs: 2_000_000, name: '白', color: 'white' },
      { id: 'custom-5', timeUs: 3_000_000, name: '黄', color: 'yellow' },
      { id: 'custom-6', timeUs: 4_000_000, name: '绿', color: 'green' },
      { id: 'custom-7', timeUs: 5_000_000, name: '蓝', color: 'blue' },
    ])

    const many = normalizeEditorDocument({
      markers: Array.from({ length: 205 }, (_, index) => ({
        id: `m-${index}`,
        timeUs: index,
        name: `标记 ${index}`,
        color: 'blue',
      })),
    })
    expect(many.markers).toHaveLength(200)
    expect(many.markers?.[0]?.id).toBe('m-0')
    expect(many.markers?.[199]?.id).toBe('m-199')

    expect(normalizeEditorDocument({ markers: [] }).markers).toBeUndefined()
    expect(normalizeEditorDocument({ markers: 'not-array' }).markers).toBeUndefined()
    expect(normalizeEditorDocument({ name: '   ' }).name).toBeUndefined()
    expect(normalizeEditorDocument({ name: 'a'.repeat(130) }).name).toHaveLength(120)
  })

  it('normalizeEditorDocument 保留合法 inUs/outUs，outUs <= inUs 时丢弃，负数钳制到 0', () => {
    const base = { tracks: [{ id: 'video-1', kind: 'video', name: '视频 1' }] }

    const valid = normalizeEditorDocument({ ...base, inUs: 500_000, outUs: 3_500_000 })
    expect(valid.inUs).toBe(500_000)
    expect(valid.outUs).toBe(3_500_000)

    const equal = normalizeEditorDocument({ ...base, inUs: 1_000_000, outUs: 1_000_000 })
    expect(equal.inUs).toBe(1_000_000)
    expect(equal.outUs).toBeUndefined()
    expect('outUs' in equal).toBe(false)

    const reversed = normalizeEditorDocument({ ...base, inUs: 2_000_000, outUs: 1_000_000 })
    expect(reversed.inUs).toBe(2_000_000)
    expect(reversed.outUs).toBeUndefined()
    expect('outUs' in reversed).toBe(false)

    const negativeIn = normalizeEditorDocument({ ...base, inUs: -100, outUs: 500 })
    expect(negativeIn.inUs).toBe(0)
    expect(negativeIn.outUs).toBe(500)

    const negativeBoth = normalizeEditorDocument({ ...base, inUs: -100, outUs: -50 })
    expect(negativeBoth.inUs).toBe(0)
    expect(negativeBoth.outUs).toBeUndefined()

    const onlyOutNegative = normalizeEditorDocument({ ...base, outUs: -50 })
    expect(onlyOutNegative.inUs).toBeUndefined()
    expect(onlyOutNegative.outUs).toBe(0)

    const onlyOut = normalizeEditorDocument({ ...base, outUs: 500 })
    expect(onlyOut.inUs).toBeUndefined()
    expect(onlyOut.outUs).toBe(500)

    const rounded = normalizeEditorDocument({ ...base, inUs: 100.4, outUs: 100.6 })
    expect(rounded.inUs).toBe(100)
    expect(rounded.outUs).toBe(101)
  })

  it('clipOf 保留全部新增片段字段，保存后 loadEditorDocument 读回逐字段相等', async () => {
    const expectedClip = {
      id: 'clip-full',
      trackId: 'video-1',
      name: '完整片段',
      path: join(home, 'media.mp4'),
      kind: 'video' as const,
      startUs: 0,
      durationUs: 4_000_000,
      trimStartUs: 0,
      speed: 1,
      volume: 1,
      text: '',
      fadeInCurve: 'easeIn' as const,
      fadeOutCurve: 'smooth' as const,
      eqBass: -3,
      eqMid: 2,
      eqTreble: 4,
      eqCutRumble: true,
      exposure: 1.5,
      contrast: 10,
      saturation: -20,
      temperature: 5,
      tint: -5,
      blendMode: 'multiply',
      fontSize: 48,
      bold: true,
      color: '#ff0000',
      outlineColor: '#00ff00',
      outlineWidth: 8,
      reversed: true,
      freezeFrame: true,
      voiceBeautify: true,
      voiceBeautifyLevel: 80,
      loudnessNormalize: true,
      audioTranslate: true,
      fadeInUs: 500_000,
      fadeOutUs: 300_000,
      scale: 150,
      uniformScale: true,
      positionX: 10,
      positionY: -20,
      rotation: 45,
      opacity: 0.8,
      stabilize: true,
    }
    const saved = await saveEditorDocument(normalizeEditorDocument({
      name: '完整工程',
      width: 1080,
      height: 1920,
      fps: 30,
      tracks: [{ id: 'video-1', kind: 'video', name: '视频 1', locked: false, muted: false, hidden: false }],
      clips: [expectedClip],
      markers: [{ id: 'mk-1', timeUs: 1_000_000, name: '高潮', color: 'red' }],
      inUs: 500_000,
      outUs: 3_500_000,
    }))

    const loaded = await loadEditorDocument(saved.id)
    expect(loaded.name).toBe('完整工程')
    expect(loaded.markers).toEqual([{ id: 'mk-1', timeUs: 1_000_000, name: '高潮', color: 'red' }])
    expect(loaded.inUs).toBe(500_000)
    expect(loaded.outUs).toBe(3_500_000)
    expect(loaded.clips).toHaveLength(1)
    expect(loaded.clips[0]).toEqual(expectedClip)
  })

  it('clipOf 对非法枚举/颜色丢弃该键，对越界数值钳制到范围', () => {
    const document = normalizeEditorDocument({
      tracks: [{ id: 'video-1', kind: 'video', name: '视频 1' }],
      clips: [{
        id: 'clip-bad',
        trackId: 'video-1',
        kind: 'video',
        durationUs: 2_000_000,
        blendMode: 'hack',
        fadeInCurve: 'bogus',
        fadeOutCurve: 'linear ',
        color: 'red',
        outlineColor: '#12',
        eqBass: 999,
        eqMid: -999,
        eqTreble: 13,
        exposure: 9,
        contrast: -999,
        saturation: 999,
        temperature: -999,
        tint: 999,
        opacity: -1,
        fontSize: 5,
        outlineWidth: 100,
        voiceBeautifyLevel: 200,
        scale: 0,
        positionX: 999,
        positionY: -999,
        rotation: 99_999,
        fadeInUs: 9_999_999,
        fadeOutUs: -10,
        bold: 'yes',
        reversed: 1,
        stabilize: 'true',
      }],
    })
    const clip = document.clips[0]!
    expect(clip).toBeDefined()

    expect(clip.blendMode).toBeUndefined()
    expect('blendMode' in clip).toBe(false)
    expect(clip.fadeInCurve).toBeUndefined()
    expect('fadeInCurve' in clip).toBe(false)
    expect(clip.fadeOutCurve).toBeUndefined()
    expect('fadeOutCurve' in clip).toBe(false)
    expect(clip.color).toBeUndefined()
    expect('color' in clip).toBe(false)
    expect(clip.outlineColor).toBeUndefined()
    expect('outlineColor' in clip).toBe(false)

    expect(clip.eqBass).toBe(12)
    expect(clip.eqMid).toBe(-12)
    expect(clip.eqTreble).toBe(12)
    expect(clip.exposure).toBe(2)
    expect(clip.contrast).toBe(-50)
    expect(clip.saturation).toBe(100)
    expect(clip.temperature).toBe(-50)
    expect(clip.tint).toBe(50)
    expect(clip.opacity).toBe(0)
    expect(clip.fontSize).toBe(10)
    expect(clip.outlineWidth).toBe(40)
    expect(clip.voiceBeautifyLevel).toBe(100)
    expect(clip.scale).toBe(1)
    expect(clip.positionX).toBe(100)
    expect(clip.positionY).toBe(-100)
    expect(clip.rotation).toBe(3600)
    expect(clip.fadeInUs).toBe(2_000_000)
    expect(clip.fadeOutUs).toBe(0)

    // 布尔字段只认 true，其余值归一为 false。
    expect(clip.bold).toBe(false)
    expect(clip.reversed).toBe(false)
    expect(clip.stabilize).toBe(false)

    // 合法大写十六进制颜色原样保留；数字字符串按数字解析。
    const valid = normalizeEditorDocument({
      tracks: [{ id: 'video-1', kind: 'video', name: '视频 1' }],
      clips: [{ id: 'clip-valid', trackId: 'video-1', kind: 'video', durationUs: 1_000_000, color: '#FF00AA', outlineColor: '#ABCDEF', eqBass: '5' }],
    })
    expect(valid.clips[0]?.color).toBe('#FF00AA')
    expect(valid.clips[0]?.outlineColor).toBe('#ABCDEF')
    expect(valid.clips[0]?.eqBass).toBe(5)
  })

  it('normalizeMarkers 丢弃非对象项，补 id 时避开已有 id', () => {
    const withGarbage = normalizeEditorDocument({ markers: ['not-an-object', null, 42] })
    expect(withGarbage.markers ?? []).toEqual([])

    const collision = normalizeEditorDocument({
      markers: [
        { id: 'mk-2', timeUs: 100, name: '已有', color: 'red' },
        { timeUs: 200, name: '缺 id', color: 'blue' },
      ],
    })
    expect(collision.markers?.map(marker => marker.id)).toEqual(['mk-2', 'mk-3'])
    expect(collision.markers?.map(marker => marker.name)).toEqual(['已有', '缺 id'])
  })

  it('editorDocumentFromDraft 对非法 id、缺少草稿内容文件与损坏 JSON 报错', async () => {
    for (const bad of ['../evil', '..', '.', '', '   ', 'a/b', 'a\\b', 'a:b']) {
      await expect(editorDocumentFromDraft(bad)).rejects.toThrow('草稿标识无效')
    }

    await expect(editorDocumentFromDraft('不存在草稿')).rejects.toThrow('草稿缺少 draft_content.json 或 draft_info.json')

    await mkdir(join(draftsRoot(), '空草稿目录'), { recursive: true })
    await expect(editorDocumentFromDraft('空草稿目录')).rejects.toThrow('草稿缺少 draft_content.json 或 draft_info.json')

    const broken = join(draftsRoot(), '损坏草稿')
    await mkdir(broken, { recursive: true })
    await writeFile(join(broken, 'draft_content.json'), '{not-json', 'utf8')
    await expect(editorDocumentFromDraft('损坏草稿')).rejects.toThrow('草稿缺少 draft_content.json 或 draft_info.json')
  })

  it('editorDocumentFromDraft 把草稿里轨道类型与素材类型不匹配的片段改放到匹配类型的轨道', async () => {
    const dir = join(draftsRoot(), '错轨草稿')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'draft_content.json'), JSON.stringify({
      name: '错轨草稿',
      canvas_config: { width: 1080, height: 1920 },
      fps: 30,
      tracks: [
        {
          // 草稿的音频轨里出现了视频素材
          type: 'audio',
          name: '草稿音频轨',
          segments: [{ material_id: 'video-1', target_timerange: { start: 0, duration: 2_000_000 } }],
        },
        {
          // 草稿的视频轨里出现了音频素材
          type: 'video',
          name: '草稿视频轨',
          segments: [
            { material_id: 'audio-1', target_timerange: { start: 0, duration: 2_000_000 } },
            { material_id: 'video-2', target_timerange: { start: 2_000_000, duration: 2_000_000 } },
          ],
        },
      ],
      materials: {
        videos: [
          { id: 'video-1', type: 'video', path: join(home, 'a.mp4'), material_name: '视频A' },
          { id: 'video-2', type: 'video', path: join(home, 'b.mp4'), material_name: '视频B' },
        ],
        audios: [{ id: 'audio-1', path: join(home, 'voice.mp3'), material_name: '配音' }],
      },
    }), 'utf8')

    const document = await editorDocumentFromDraft('错轨草稿')
    const trackKind = (trackId: string) => document.tracks.find(track => track.id === trackId)?.kind
    const clipOfKind = (kind: string) => document.clips.filter(item => item.kind === kind)
    // 两个视频素材都落在视频轨，音频素材落在音频轨；没有任何片段落在类型不匹配的轨道上。
    expect(clipOfKind('video').map(item => item.name)).toEqual(['视频A', '视频B'])
    for (const item of document.clips) expect(trackKind(item.trackId), item.name).toBe(item.kind === 'video' || item.kind === 'image' ? 'video' : item.kind)
    expect(clipOfKind('audio').every(item => trackKind(item.trackId) === 'audio')).toBe(true)
    // 复用草稿已有的同类轨道：视频素材回到视频轨、音频素材回到音频轨，不额外造轨道。
    expect(document.tracks.filter(track => track.kind === 'video')).toHaveLength(1)
    expect(document.tracks.filter(track => track.kind === 'audio')).toHaveLength(1)
    expect(clipOfKind('video').every(item => item.trackId === 'track-2-video')).toBe(true)
    expect(clipOfKind('audio').every(item => item.trackId === 'track-1-audio')).toBe(true)
  })
})

describe('AipddCutService 服务层', () => {
  function makeService(): AipddCutService {
    return Object.create(AipddCutService.prototype) as AipddCutService
  }

  it('aipddcutLibrary 返回 drafts 与 trashed，aipddcutDraftAction 的 trash/restore/purge 走通', async () => {
    const service = makeService()
    await seedDraft('服务草稿', { name: '服务草稿名' })
    await seedDraft('保留草稿', { name: '保留' })

    const before = await service.aipddcutLibrary() as {
      drafts: Array<{ id: string }>
      trashed: Array<{ id: string; name: string; deletedAt: string }>
      errors: Record<string, string>
    }
    expect(Array.isArray(before.trashed)).toBe(true)
    expect(before.trashed).toEqual([])
    expect(before.drafts.map(draft => draft.id).sort()).toEqual(['保留草稿', '服务草稿'].sort())
    expect(before.errors).toEqual({})

    expect(await service.aipddcutDraftAction({ action: 'trash', id: '服务草稿' })).toEqual({ ok: true, action: 'trash' })
    const afterTrash = await service.aipddcutLibrary() as typeof before
    expect(afterTrash.drafts.map(draft => draft.id)).toEqual(['保留草稿'])
    expect(afterTrash.trashed).toHaveLength(1)
    expect(afterTrash.trashed[0]?.id).toBe('服务草稿')
    expect(afterTrash.trashed[0]?.name).toBe('服务草稿名')

    const restored = await service.aipddcutDraftAction({ action: 'restore', id: '服务草稿' })
    expect(restored.ok).toBe(true)
    expect(restored.action).toBe('restore')
    const afterRestore = await service.aipddcutLibrary() as typeof before
    expect(afterRestore.trashed).toEqual([])
    expect(afterRestore.drafts.map(draft => draft.id).sort()).toEqual(['保留草稿', '服务草稿'].sort())

    await service.aipddcutDraftAction({ action: 'trash', id: '服务草稿' })
    expect(await service.aipddcutDraftAction({ action: 'purge', id: '服务草稿' })).toEqual({ ok: true, action: 'purge' })
    const afterPurge = await service.aipddcutLibrary() as typeof before
    expect(afterPurge.trashed).toEqual([])
    expect(afterPurge.drafts.map(draft => draft.id)).toEqual(['保留草稿'])

    await expect(service.aipddcutDraftAction({ action: 'unknown', id: '服务草稿' })).rejects.toThrow('不支持的草稿操作')
  })

  it('aipddcutLibrary 在最近删除索引含非法 id 时把错误放进 errors.trashed，其它区块照常返回', async () => {
    const service = makeService()
    await seedDraft('正常草稿')
    await mkdir(trashRoot(), { recursive: true })
    await writeFile(join(trashRoot(), 'index.json'), JSON.stringify({
      entries: [{ id: '../evil', name: '非法', deletedAt: '2026-01-01T00:00:00.000Z' }],
    }), 'utf8')

    const library = await service.aipddcutLibrary() as {
      drafts: Array<{ id: string }>
      trashed: unknown[]
      errors: Record<string, string>
    }
    expect(library.drafts.map(draft => draft.id)).toEqual(['正常草稿'])
    expect(library.trashed).toEqual([])
    expect(library.errors.trashed).toBe('最近删除读取失败：草稿标识无效')
  })

  it('aipddcutEditorAction 的 fromDraft 从草稿生成并保存剪辑文档，export 透传 width/height', async () => {
    const service = makeService()
    const draftId = '可转草稿'
    const dir = join(draftsRoot(), draftId)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'draft_content.json'), JSON.stringify({
      name: '内容名',
      canvas_config: { width: 1920, height: 1080 },
      fps: 25,
      duration: 2_000_000,
      tracks: [
        {
          type: 'video',
          name: '主视频',
          segments: [
            { material_id: 'video-1', target_timerange: { start: 0, duration: 2_000_000 }, source_timerange: { start: 0 } },
          ],
        },
      ],
      materials: {
        videos: [{ id: 'video-1', type: 'video', path: join(home, 'missing.mp4'), material_name: '镜头' }],
      },
    }), 'utf8')
    await writeFile(join(dir, 'draft_meta_info.json'), JSON.stringify({ draft_name: '元信息工程名' }), 'utf8')

    const created = await service.aipddcutEditorAction({ action: 'fromDraft', draftId }) as {
      ok: boolean
      document: {
        id: string
        name: string
        width: number
        height: number
        fps: number
        clips: Array<{ id: string; name: string; kind: string; durationUs: number }>
      }
    }
    expect(created.ok).toBe(true)
    expect(created.document.id).toMatch(/^vcedit-/)
    expect(created.document.name).toBe('元信息工程名')
    expect(created.document.width).toBe(1920)
    expect(created.document.height).toBe(1080)
    expect(created.document.fps).toBe(25)
    expect(created.document.clips).toHaveLength(1)
    expect(created.document.clips[0]).toMatchObject({ name: '镜头', kind: 'video', durationUs: 2_000_000 })

    const loaded = await loadEditorDocument(created.document.id)
    expect(loaded.name).toBe('元信息工程名')
    expect(loaded.clips[0]?.id).toBe(created.document.clips[0]?.id)
    // fromDraft 只读取草稿，不会把原草稿移入回收站。
    expect((await listDrafts()).map(draft => draft.id)).toContain(draftId)

    const exported = await service.aipddcutEditorAction({
      action: 'export',
      documentId: created.document.id,
      name: '服务导出',
      install: false,
      width: 1280,
      height: 720,
    }) as { ok: boolean; draftDir: string; installError: string | null }
    expect(exported.ok).toBe(true)
    expect(exported.installError).toBeNull()
    const canvas = JSON.parse(await readFile(join(exported.draftDir, 'draft_content.json'), 'utf8')) as {
      canvas_config?: { width?: number; height?: number }
    }
    expect(canvas.canvas_config?.width).toBe(1280)
    expect(canvas.canvas_config?.height).toBe(720)

    // 越界尺寸由 exportEditorDraft 回退到文档尺寸（1920×1080）。
    const fallback = await service.aipddcutEditorAction({
      action: 'export',
      documentId: created.document.id,
      name: '服务回退导出',
      install: false,
      width: 99999,
      height: 8,
    }) as { draftDir: string }
    const fallbackCanvas = JSON.parse(await readFile(join(fallback.draftDir, 'draft_content.json'), 'utf8')) as {
      canvas_config?: { width?: number; height?: number }
    }
    expect(fallbackCanvas.canvas_config?.width).toBe(1920)
    expect(fallbackCanvas.canvas_config?.height).toBe(1080)

    await expect(service.aipddcutEditorAction({ action: 'fromDraft' })).rejects.toThrow('缺少草稿 id')
  })
})
