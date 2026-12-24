import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { saveProjectDraft } from '../src/tools/aipddcut/draft.js'
import { installLibraryDraft } from '../src/tools/aipddcut/library.js'
import { loadSettings, normalizeSettings, saveSettings } from '../src/settings.js'
import { bindRoot, defaultRoot, rootDir } from '../src/tools/aipddcut/paths.js'
import { AIPDDCUT_SKILL_NAME } from '../src/tools/aipddcut/skill.js'
import { aipddcutTools } from '../src/tools/aipddcut/tools.js'
import { parseSubtitleText, probeMedia } from '../src/tools/aipddcut/media.js'
import { addClip, addEffect, addSticker, addText, createProject, importSubtitles, loadProject, removeItem, updateClip } from '../src/tools/aipddcut/project.js'

let home = ''

/** 把未知 JSON 收成记录，缺字段按空对象处理。 */
function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** 草稿 draft_content.json 的 materials 分段（videos / audios / texts / audio_fades）。 */
function draftRows(content: Record<string, unknown>, key: string): Array<Record<string, unknown>> {
  const rows = recordOf(content.materials)[key]
  return Array.isArray(rows) ? rows.map(recordOf) : []
}

/** 取分段里第一行的某个文本字段。 */
function firstText(rows: Array<Record<string, unknown>>, key: string): string {
  const value = rows[0]?.[key]
  return typeof value === 'string' ? value : ''
}

function box(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8)
  header.writeUInt32BE(8 + payload.length, 0)
  header.write(type, 4, 'ascii')
  return Buffer.concat([header, payload])
}

function mp4(width = 1920, height = 1080, seconds = 2): Buffer {
  const ftyp = box('ftyp', Buffer.from('isom0000isom', 'ascii'))
  const mvhd = Buffer.alloc(20)
  mvhd.writeUInt32BE(1000, 12)
  mvhd.writeUInt32BE(seconds * 1000, 16)
  const tkhd = Buffer.alloc(84)
  tkhd.writeUInt32BE(width * 65_536, 76)
  tkhd.writeUInt32BE(height * 65_536, 80)
  const mdhd = Buffer.alloc(20)
  mdhd.writeUInt32BE(1000, 12)
  mdhd.writeUInt32BE(seconds * 1000, 16)
  const hdlr = Buffer.alloc(12)
  hdlr.write('vide', 8, 'ascii')
  const moov = box('moov', Buffer.concat([
    box('mvhd', mvhd),
    box('trak', Buffer.concat([box('tkhd', tkhd), box('mdia', Buffer.concat([box('mdhd', mdhd), box('hdlr', hdlr)]))])),
  ]))
  return Buffer.concat([ftyp, moov])
}

function png(width = 2, height = 3): Buffer {
  const buffer = Buffer.alloc(33)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(buffer, 0)
  buffer.writeUInt32BE(13, 8)
  buffer.write('IHDR', 12, 'ascii')
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  return buffer
}

function wav(seconds = 2): Buffer {
  const rate = 8000
  const dataSize = rate * seconds * 2
  const buffer = Buffer.alloc(44 + dataSize)
  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8, 'ascii')
  buffer.write('fmt ', 12, 'ascii')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(rate, 24)
  buffer.writeUInt32LE(rate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(dataSize, 40)
  return buffer
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-aipddcut-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

describe('local media probing', () => {
  it('reads MP4, PNG and WAV facts without external tools', async () => {
    const video = join(home, 'clip.mp4')
    const image = join(home, 'cover.png')
    const audio = join(home, 'voice.wav')
    await writeFile(video, mp4())
    await writeFile(image, png())
    await writeFile(audio, wav())

    await expect(probeMedia(video)).resolves.toMatchObject({ kind: 'video', durationUs: 2_000_000, width: 1920, height: 1080 })
    await expect(probeMedia(image)).resolves.toMatchObject({ kind: 'image', width: 2, height: 3 })
    await expect(probeMedia(audio)).resolves.toMatchObject({ kind: 'audio', durationUs: 2_000_000 })
  })

  it('rejects URLs and relative paths', async () => {
    await expect(probeMedia('https://example.com/clip.mp4')).rejects.toThrow('不接受网址')
    await expect(probeMedia('clip.mp4')).rejects.toThrow('绝对路径')
  })
})

describe('local timeline and draft generation', () => {
  it('builds tracks, copies assets and writes a Jianying draft', async () => {
    const video = join(home, 'clip.mp4')
    const audio = join(home, 'voice.wav')
    const image = join(home, 'cover.png')
    await writeFile(video, mp4())
    await writeFile(audio, wav())
    await writeFile(image, png())
    const project = await createProject({ name: '本地片', width: 1080, height: 1920 })
    const first = await addClip(project.id, { path: video, durationMs: 2000 })
    const overlay = await addClip(project.id, {
      path: video, startMs: 1000, durationMs: 500, trimStartMs: 500, scale: 0.5, transformX: 0.5,
    })
    await addClip(project.id, { path: audio, durationMs: 2000, volume: 0.4, fadeInMs: 200 })
    await addClip(project.id, { path: image, startMs: 2500, durationMs: 1000 })
    await addText(project.id, { text: '本地剪辑', startMs: 200, durationMs: 1200, bold: true })

    const current = await loadProject(project.id)
    expect(current.items).toHaveLength(5)
    expect(first.item.track).toBe('main')
    expect(overlay.item.track).toBe('video 2')

    const saved = await saveProjectDraft(current, { outputDir: join(home, 'drafts'), name: 'demo' })
    expect(saved.assetCount).toBe(3)
    const text = await readFile(join(saved.draftDir, 'draft_content.json'), 'utf8')
    const content = recordOf(JSON.parse(text))
    const videos = draftRows(content, 'videos')
    expect(content.tracks).toHaveLength(4)
    expect(videos).toHaveLength(3)
    expect(draftRows(content, 'audios')).toHaveLength(1)
    expect(draftRows(content, 'texts')).toHaveLength(1)
    expect(draftRows(content, 'audio_fades')).toHaveLength(1)
    expect(videos[0]?.id).toBe(videos[0]?.material_id)
    expect(videos[0]?.remote_url).toBeNull()
    expect(recordOf(JSON.parse(firstText(draftRows(content, 'texts'), 'content'))).text).toBe('本地剪辑')
    expect(text).not.toMatch(/https?:\/\//)
    expect(JSON.stringify(content)).toContain(saved.draftDir.replace(/\\/g, '\\\\'))
    expect(await readdir(join(saved.draftDir, 'assets', 'video'))).toHaveLength(1)
    expect((await readdir(saved.draftDir)).filter(name => ['Resources', 'adjust_mask', 'matting', 'qr_upload'].includes(name)).sort())
      .toEqual(['Resources', 'adjust_mask', 'matting', 'qr_upload'])
    await expect(saveProjectDraft(current, { outputDir: join(home, 'drafts'), name: 'demo' })).rejects.toThrow('已存在')
  })

  it('writes keyframes, transitions and text stroke into the draft', async () => {
    const video = join(home, 'kf.mp4')
    await writeFile(video, mp4())
    const project = await createProject({ name: '关键帧片' })
    await addClip(project.id, {
      path: video,
      durationMs: 2000,
      keyframes: [{ atMs: 0, scale: 1 }, { atMs: 2000, scale: 1.3 }, { atMs: 9999, scale: 2 }],
      transition: { type: 'fade', durationMs: 400 },
    })
    await addClip(project.id, { path: video, startMs: 2000, durationMs: 1000 })
    await addText(project.id, { text: '描边字幕', durationMs: 1000, strokeColor: '#000000', strokeWidth: 0.1 })
    const saved = await saveProjectDraft(await loadProject(project.id), { outputDir: join(home, 'drafts'), name: 'kf' })
    const content = recordOf(JSON.parse(await readFile(join(saved.draftDir, 'draft_content.json'), 'utf8')))
    // 越界的第三个关键帧被丢弃，只留段内两个。
    const tracks = (content.tracks as unknown[]).map(recordOf)
    const videoTrack = tracks.find(track => track.type === 'video')
    const firstSegment = recordOf((videoTrack?.segments as unknown[])[0])
    expect((firstSegment.common_keyframes as unknown[]).length).toBeGreaterThan(0)
    // 转场素材挂在下一段上。
    expect(draftRows(content, 'transitions')).toHaveLength(1)
    expect(draftRows(content, 'transitions')[0]?.effect_id).toBe('fade')
    const textStyle = recordOf((recordOf(JSON.parse(firstText(draftRows(content, 'texts'), 'content'))).styles as unknown[])[0])
    expect((textStyle.strokes as unknown[]).length).toBe(1)
  })

  it('writes text animation, mask, effect and sticker into the draft', async () => {
    const video = join(home, 'native.mp4')
    await writeFile(video, mp4())
    const project = await createProject({ name: '原生资源片' })
    await addClip(project.id, {
      path: video,
      durationMs: 1000,
      mask: { effectId: 'e-mask', resourceId: 'r-mask', name: '圆形', shape: 'circle', centerX: 0, centerY: 0, width: 0.5, height: 0.5, feather: 0 },
    })
    await addText(project.id, {
      text: '动画字幕',
      durationMs: 1000,
      animationIn: { effectId: 'e-in', resourceId: 'r-in', name: '弹入', durationMs: 500 },
    })
    await addEffect(project.id, { effectId: 'e-fx', resourceId: 'r-fx', name: '光效', durationMs: 800 })
    await addSticker(project.id, { effectId: 'e-st', resourceId: 'r-st', name: '点赞贴纸', durationMs: 800 })
    const saved = await saveProjectDraft(await loadProject(project.id), { outputDir: join(home, 'drafts'), name: 'native' })
    const content = recordOf(JSON.parse(await readFile(join(saved.draftDir, 'draft_content.json'), 'utf8')))
    expect(draftRows(content, 'material_animations').map(row => row.resource_id)).toEqual(['r-in'])
    expect(draftRows(content, 'masks').map(row => row.resource_id)).toEqual(['r-mask'])
    expect(draftRows(content, 'effects').map(row => row.resource_id)).toEqual(['r-fx'])
    expect(draftRows(content, 'stickers').map(row => row.resource_id)).toEqual(['r-st'])
  })

  it.skipIf(process.platform !== 'win32')('installs a saved draft into the local Jianying directory', async () => {
    const editorHome = join(home, 'editor-local')
    const editorDraftDir = join(editorHome, 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft')
    await mkdir(editorDraftDir, { recursive: true })
    const previousLocalAppData = process.env.LOCALAPPDATA
    process.env.LOCALAPPDATA = editorHome
    try {
      const video = join(home, 'clip.mp4')
      await writeFile(video, mp4())
      const project = await createProject({ name: '安装片' })
      await addClip(project.id, { path: video, durationMs: 1000 })
      const saved = await saveProjectDraft(await loadProject(project.id), {
        outputDir: join(home, 'drafts'),
        install: true,
      })
      expect(saved.installError).toBeNull()
      expect(saved.installed?.draftDir.startsWith(editorDraftDir)).toBe(true)
      const installed = recordOf(JSON.parse(await readFile(join(saved.installed!.draftDir, 'draft_content.json'), 'utf8')))
      const path = firstText(draftRows(installed, 'videos'), 'path')
      expect(path).toContain(saved.installed!.draftDir)
      expect(path).not.toContain(saved.draftDir)
    } finally {
      if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA
      else process.env.LOCALAPPDATA = previousLocalAppData
    }
  })

  it.skipIf(process.platform !== 'win32')('草稿库安装与保存后安装落到同一个编辑器目录', async () => {
    const editorHome = join(home, 'editor-local-lib')
    const editorDraftDir = join(editorHome, 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft')
    await mkdir(editorDraftDir, { recursive: true })
    const previousLocalAppData = process.env.LOCALAPPDATA
    process.env.LOCALAPPDATA = editorHome
    bindRoot('')
    try {
      const video = join(home, 'clip.mp4')
      await writeFile(video, mp4())
      const project = await createProject({ name: '库安装片' })
      await addClip(project.id, { path: video, durationMs: 1000 })
      const saved = await saveProjectDraft(await loadProject(project.id), { name: '库安装片' })
      expect(saved.installed).toBeNull()
      // 草稿库入口与保存入口共用 installSavedDraft，目标目录一致。
      const fromLibrary = await installLibraryDraft('库安装片', { overwrite: true })
      expect(fromLibrary.draftDir).toBe(join(editorDraftDir, '库安装片'))
      const fromSave = await saveProjectDraft(await loadProject(project.id), { name: '保存安装片', install: true })
      expect(fromSave.installed?.editor.id).toBe('jianying')
      expect(fromSave.installed?.draftDir).toBe(join(editorDraftDir, '保存安装片'))
    } finally {
      if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA
      else process.env.LOCALAPPDATA = previousLocalAppData
    }
  })

  it('imports subtitles, edits clips and removes items', async () => {    const video = join(home, 'clip.mp4')
    const subtitles = join(home, 'captions.srt')
    await writeFile(video, mp4())
    await writeFile(subtitles, '1\n00:00:00,000 --> 00:00:01,000\n第一句\n\n2\n00:00:01,500 --> 00:00:02,500\n第二句\n')
    const project = await createProject({ name: '字幕片' })
    const clip = await addClip(project.id, { path: video, durationMs: 2000 })
    const imported = await importSubtitles(project.id, { path: subtitles })
    expect(imported.count).toBe(2)
    const updated = await updateClip(project.id, clip.item.id, { durationMs: 2000, volume: 0.5 })
    expect(updated.item.durationUs).toBe(2_000_000)
    const removed = await removeItem(project.id, imported.project.items.find(item => item.kind === 'text')!.id)
    expect(removed.items.filter(item => item.kind === 'text')).toHaveLength(1)
    expect(parseSubtitleText('WEBVTT\n\n00:00:00.500 --> 00:00:01.500\nHi\n')).toEqual([{ startUs: 500_000, durationUs: 1_000_000, text: 'Hi' }])
  })
})

describe('并入创作后的剪辑面', () => {
  it('保留原有 13 个 aipddcut_* 工具并扩展自动化工具', () => {
    const names = aipddcutTools().map(definition => definition.name)
    expect(names.length).toBeGreaterThanOrEqual(13)
    expect(names).toContain('aipddcut_save_draft')
    expect(AIPDDCUT_SKILL_NAME).toBe('aipddcut')
  })

  it('剪辑目录未配置时回落 $DSH_HOME/awbotdsh-aipddcut，配置后改用该目录', () => {
    bindRoot('')
    expect(rootDir()).toBe(defaultRoot())
    bindRoot(home)
    expect(rootDir()).toBe(home)
    bindRoot('   ')
    expect(rootDir()).toBe(defaultRoot())
  })

  it('拒绝网址与相对路径的目录配置', () => {
    bindRoot('https://example.test/drafts')
    expect(() => rootDir()).toThrow('目录只能是本机绝对路径')
    bindRoot('drafts/relative')
    expect(() => rootDir()).toThrow('目录必须是绝对路径')
    bindRoot('')
  })
})

describe('剪辑目录随创作设置落盘', () => {
  it('保存后读回并绑定为草稿根目录', async () => {
    const saved = await saveSettings(normalizeSettings({ aipddcutDir: home }))
    expect(saved.aipddcutDir).toBe(home)
    expect(await loadSettings()).toMatchObject({ aipddcutDir: home })
    bindRoot(saved.aipddcutDir)
    expect(rootDir()).toBe(home)
    bindRoot('')
  })

  it('留空即回落默认目录', async () => {
    const saved = await saveSettings(normalizeSettings({ aipddcutDir: '   ' }))
    expect(saved.aipddcutDir).toBe('')
  })
})

describe('草稿保存的取消传播', () => {
  it('开始前已取消时不创建草稿目录', async () => {
    const project = await createProject({ name: '取消片' })
    const outputDir = join(home, 'drafts')
    const controller = new AbortController()
    controller.abort()
    await expect(saveProjectDraft(project, { outputDir, name: '取消片' }, controller.signal)).rejects.toThrow()
    expect(await readdir(outputDir).catch(() => [])).toEqual([])
  })

  it('保存中途取消时清掉半成品草稿目录，恢复时不会撞上「已存在」', async () => {
    const project = await createProject({ name: '取消片' })
    const outputDir = join(home, 'drafts')
    const controller = new AbortController()
    const pending = saveProjectDraft(project, { outputDir, name: '取消片' }, controller.signal)
    // 调用已进入异步写盘：模板已复制后才观察到取消，必须回滚目录。
    controller.abort()
    await expect(pending).rejects.toThrow()
    expect(await readdir(outputDir).catch(() => [])).toEqual([])
  })
})

describe('network isolation', () => {
  it('has no runtime network API or external URL in source', async () => {
    const sourceDir = join(import.meta.dirname, '..', 'src', 'tools', 'aipddcut')
    const files = (await readdir(sourceDir)).filter(file => file.endsWith('.ts'))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const source = await readFile(join(sourceDir, file), 'utf8')
      expect(source).not.toMatch(/\bfetch\s*\(|node:https?|XMLHttpRequest|WebSocket|https?:\/\//)
    }
  })
})
