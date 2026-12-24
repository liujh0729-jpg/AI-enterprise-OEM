/**
 * 剪辑文档真实导出渲染（src/tools/aipddcut/editor-render.ts）的契约：
 * 导出区间计算、输出文件名净化与导出目录限定、文字滤镜转义、
 * FCPXML 时间线转换与真实文件输出、非法参数拒绝。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  audioFilters,
  clipSpan,
  editorDocumentToTimeline,
  editorExportRoot,
  escapeFilterText,
  exportBaseName,
  exportRange,
  ffmpegAvailable,
  gradeFilters,
  loudnessFilter,
  pickFontFile,
  renderEditorDocument,
  renderExtension,
  videoFilterChain,
} from '../src/tools/aipddcut/editor-render.js'
import { bindRoot } from '../src/tools/aipddcut/paths.js'
import type { EditorDocumentRecord } from '../src/tools/aipddcut/editor-persist.js'

let home = ''
const now = '2026-01-01T00:00:00.000Z'

function makeDoc(clips: EditorDocumentRecord['clips'], extra: Partial<EditorDocumentRecord> = {}): EditorDocumentRecord {
  return {
    id: 'vcedit-render01',
    name: '渲染测试',
    width: 1080,
    height: 1920,
    fps: 30,
    playheadUs: 0,
    tracks: [
      { id: 'video-1', kind: 'video', name: '视频 1', locked: false, muted: false, hidden: false },
      { id: 'audio-1', kind: 'audio', name: '音频 1', locked: false, muted: false, hidden: false },
      { id: 'text-1', kind: 'text', name: '文字 1', locked: false, muted: false, hidden: false },
    ],
    clips,
    createdAt: now,
    updatedAt: now,
    ...extra,
  }
}

function clip(overrides: Partial<EditorDocumentRecord['clips'][number]>): EditorDocumentRecord['clips'][number] {
  return {
    id: 'clip-1',
    trackId: 'video-1',
    name: '片段',
    path: 'C:/media/a.mp4',
    kind: 'video',
    startUs: 0,
    durationUs: 2_000_000,
    trimStartUs: 0,
    speed: 1,
    volume: 1,
    text: '',
    ...overrides,
  }
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'jianying-render-'))
  process.env.DSH_HOME = home
  bindRoot('')
})

afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

describe('exportRange', () => {
  it('未开启 rangeOnly 时取整条时间线', () => {
    const doc = makeDoc([clip({ startUs: 1_000_000, durationUs: 4_000_000 })], { inUs: 1_000_000, outUs: 3_000_000 })
    expect(exportRange(doc, false)).toEqual({ startUs: 0, endUs: 5_000_000 })
  })

  it('开启 rangeOnly 且有合法入出点时取区间，并裁剪到时间线长度', () => {
    const doc = makeDoc([clip({ startUs: 0, durationUs: 5_000_000 })], { inUs: 1_000_000, outUs: 9_000_000 })
    expect(exportRange(doc, true)).toEqual({ startUs: 1_000_000, endUs: 5_000_000 })
  })

  it('入出点非法或缺失时回退整条时间线', () => {
    const bad = makeDoc([clip({ startUs: 0, durationUs: 2_000_000 })], { inUs: 1_500_000, outUs: 1_000_000 })
    expect(exportRange(bad, true)).toEqual({ startUs: 0, endUs: 2_000_000 })
    const missing = makeDoc([clip({ startUs: 0, durationUs: 2_000_000 })])
    expect(exportRange(missing, true)).toEqual({ startUs: 0, endUs: 2_000_000 })
  })
})

describe('exportBaseName 与导出目录', () => {
  it('去掉非法字符与路径片段，空串回退', () => {
    expect(exportBaseName('a/b\\c:d*e?f"g<h>i|j', 'fallback')).toBe('abcdefghij')
    expect(exportBaseName('  ..  ', 'fallback')).toBe('..')
    expect(exportBaseName('   ', 'fallback')).toBe('fallback')
    expect(exportBaseName(undefined, 'project')).toBe('project')
    expect(exportBaseName('x'.repeat(300), 'project')).toHaveLength(120)
  })

  it('导出目录落在 <aipddcut 根>/editor/exports/<documentId>', () => {
    expect(editorExportRoot('vcedit-abc')).toBe(join(home, 'awbotdsh-aipddcut', 'editor', 'exports', 'vcedit-abc'))
  })
})

describe('escapeFilterText', () => {
  it('按 filtergraph 引号规则转义：冒号、方括号、单引号与换行', () => {
    expect(escapeFilterText("It's 100%: ok\nnext")).toBe("It'\\''s 100%\\: ok next")
    expect(escapeFilterText('a\\b')).toBe('a/b')
    expect(escapeFilterText('C:\\a')).toBe('C\\:/a')
    expect(escapeFilterText('a:b')).toBe('a\\:b')
    expect(escapeFilterText('50%: x')).toBe('50%\\: x')
    expect(escapeFilterText('[x]')).toBe('\\[x\\]')
  })
})

describe('renderExtension', () => {
  it('三种格式的扩展名', () => {
    expect(renderExtension('mp4')).toBe('.mp4')
    expect(renderExtension('wav')).toBe('.wav')
    expect(renderExtension('fcpxml')).toBe('.fcpxml')
  })
})

describe('pickFontFile', () => {
  it('返回本机存在的字体文件，找不到时返回空串', () => {
    const bold = pickFontFile(true)
    const regular = pickFontFile(false)
    expect(typeof bold).toBe('string')
    expect(typeof regular).toBe('string')
    if (regular !== '') expect(existsSync(regular)).toBe(true)
    if (bold !== '') expect(existsSync(bold)).toBe(true)
  })
})

describe('editorDocumentToTimeline', () => {
  it('按轨道顺序和起始时间映射，文字片段带 text，无路径片段不带 source', () => {
    const doc = makeDoc([
      clip({ id: 'c1', trackId: 'video-1', path: 'C:/a.mp4', startUs: 0, durationUs: 2_000_000 }),
      clip({ id: 'c2', trackId: 'text-1', kind: 'text', path: '', name: '标题', text: '你好', startUs: 500_000, durationUs: 1_000_000 }),
      clip({ id: 'c3', trackId: 'audio-1', kind: 'audio', path: 'C:/b.mp3', startUs: 0, durationUs: 3_000_000 }),
    ])
    const timeline = editorDocumentToTimeline(doc)
    expect(timeline).toEqual({
      id: 'vcedit-render01',
      name: '渲染测试',
      width: 1080,
      height: 1920,
      fps: 30,
      tracks: [
        { kind: 'video', clips: [{ start: 0, end: 2, source: 'C:/a.mp4' }] },
        { kind: 'audio', clips: [{ start: 0, end: 3, source: 'C:/b.mp3' }] },
        { kind: 'text', clips: [{ start: 0.5, end: 1.5, text: '你好' }] },
      ],
    })
  })

  it('空轨道不输出', () => {
    const doc = makeDoc([clip({ id: 'c1', trackId: 'video-1' })])
    expect(editorDocumentToTimeline(doc).tracks.map(track => track.kind)).toEqual(['video'])
  })
})

describe('renderEditorDocument', () => {
  it('空时间线拒绝', async () => {
    await expect(renderEditorDocument(makeDoc([]))).rejects.toThrow('时间线为空，先添加素材')
  })

  it('导出的时间范围为空时拒绝', async () => {
    const doc = makeDoc([clip({ startUs: 0, durationUs: 2_000_000 })], { inUs: 2_000_000, outUs: 3_000_000 })
    await expect(renderEditorDocument(doc, { format: 'mp4', rangeOnly: true })).rejects.toThrow('导出的时间范围为空')
  })

  it('FCPXML 生成真实文件并返回路径与尺寸', async () => {
    const doc = makeDoc([
      clip({ id: 'c1', trackId: 'video-1', kind: 'video', path: 'C:/media/a.mp4', startUs: 0, durationUs: 2_000_000 }),
      clip({ id: 'c2', trackId: 'text-1', kind: 'text', path: '', name: '标题', text: '你好', startUs: 0, durationUs: 1_000_000 }),
    ])
    const result = await renderEditorDocument(doc, { format: 'fcpxml', name: '我的成片', width: 1920, height: 1080 })
    expect(result.format).toBe('fcpxml')
    expect(result.width).toBe(1920)
    expect(result.height).toBe(1080)
    expect(result.durationUs).toBe(2_000_000)
    expect(result.warnings).toEqual([])
    expect(existsSync(result.outputPath)).toBe(true)
    expect(result.outputPath.startsWith(editorExportRoot(doc.id))).toBe(true)
    expect(result.outputPath.endsWith('我的成片.fcpxml')).toBe(true)
    const content = readFileSync(result.outputPath, 'utf8')
    expect(content).toContain('<xmeml version="5">')
    expect(content).toContain('你好')
  })

  it('WAV 在没有音频片段时拒绝', async () => {
    const doc = makeDoc([clip({ id: 'c1', trackId: 'video-1', kind: 'video' })])
    await expect(renderEditorDocument(doc, { format: 'wav' })).rejects.toThrow('没有音频片段，无法导出 WAV')
  })

  it('显式 outputPath 时写到指定位置', async () => {
    const doc = makeDoc([clip({ id: 'c1', trackId: 'video-1', path: '' })])
    const outputPath = join(home, 'custom', 'out.fcpxml')
    const result = await renderEditorDocument(doc, { format: 'fcpxml', outputPath })
    expect(result.outputPath).toBe(outputPath)
    expect(existsSync(outputPath)).toBe(true)
  })

  it('画布尺寸限制在 16..7680：越界或非法时回退到文档尺寸', async () => {
    const doc = makeDoc([clip({ id: 'c1', trackId: 'video-1', path: '' })])
    const ok = await renderEditorDocument(doc, { format: 'fcpxml', width: 1920, height: 1080 })
    expect({ width: ok.width, height: ok.height }).toEqual({ width: 1920, height: 1080 })
    const tooBig = await renderEditorDocument(doc, { format: 'fcpxml', width: 100_000_000, height: 100_000_000 })
    expect({ width: tooBig.width, height: tooBig.height }).toEqual({ width: 1080, height: 1920 })
    const tooSmall = await renderEditorDocument(doc, { format: 'fcpxml', width: 2, height: 2 })
    expect({ width: tooSmall.width, height: tooSmall.height }).toEqual({ width: 1080, height: 1920 })
    const max = await renderEditorDocument(doc, { format: 'fcpxml', width: 7680, height: 7680 })
    expect({ width: max.width, height: max.height }).toEqual({ width: 7680, height: 7680 })
  })
})

describe('clipSpan', () => {
  it('片段完全在导出区间内：保留原位置与时长', () => {
    const span = clipSpan(
      clip({ startUs: 1_000_000, durationUs: 2_000_000, trimStartUs: 0 }),
      { startUs: 0, endUs: 10_000_000 },
    )
    expect(span).toEqual({ sourceStartUs: 0, localStartUs: 1_000_000, durationUs: 2_000_000 })
  })

  it('部分重叠：区间入点晚于片段起点时裁剪源偏移与时长', () => {
    const span = clipSpan(
      clip({ startUs: 0, durationUs: 4_000_000, trimStartUs: 0 }),
      { startUs: 1_000_000, endUs: 3_000_000 },
    )
    expect(span).toEqual({ sourceStartUs: 1_000_000, localStartUs: 0, durationUs: 2_000_000 })
  })

  it('trimStartUs 非零时叠加到源偏移上', () => {
    const span = clipSpan(
      clip({ startUs: 0, durationUs: 2_000_000, trimStartUs: 250_000 }),
      { startUs: 500_000, endUs: 1_500_000 },
    )
    expect(span).toEqual({ sourceStartUs: 750_000, localStartUs: 0, durationUs: 1_000_000 })
  })

  it('片段完全在区间外时 durationUs 为 0', () => {
    const after = clipSpan(
      clip({ startUs: 5_000_000, durationUs: 1_000_000, trimStartUs: 0 }),
      { startUs: 0, endUs: 2_000_000 },
    )
    expect(after.durationUs).toBe(0)

    const before = clipSpan(
      clip({ startUs: 0, durationUs: 1_000_000, trimStartUs: 0 }),
      { startUs: 3_000_000, endUs: 5_000_000 },
    )
    expect(before.durationUs).toBe(0)
  })
})

describe('videoFilterChain', () => {
  const fullRange = { startUs: 0, endUs: 10_000_000 }

  it('基本片段输出 trim、setpts=PTS-STARTPTS、scale、format=rgba，不含 settb/rotate/eq', () => {
    const chain = videoFilterChain(
      clip({ startUs: 0, durationUs: 2_000_000, trimStartUs: 0 }),
      { startUs: 0, endUs: 2_000_000 },
      1080,
      1920,
      30,
    )
    expect(chain).toBe(
      'trim=start=0.000000:duration=2.000000,setpts=PTS-STARTPTS,' +
      'scale=1080:1920:force_original_aspect_ratio=decrease,format=rgba,colorchannelmixer=aa=1.0000',
    )
    expect(chain).toContain('trim=start=0.000000:duration=2.000000')
    expect(chain).toContain('setpts=PTS-STARTPTS')
    expect(chain).toContain('scale=1080:1920:force_original_aspect_ratio=decrease')
    expect(chain).toContain('format=rgba')
    expect(chain).not.toContain('settb=')
    expect(chain).not.toContain('rotate=')
    expect(chain).not.toContain('eq=')
  })

  it('片段起点在区间内非零时追加 settb=1/1000000 与 setpts=PTS+localStartUs', () => {
    const chain = videoFilterChain(
      clip({ startUs: 2_000_000, durationUs: 2_000_000, trimStartUs: 0 }),
      fullRange,
      1080,
      1920,
      30,
    )
    expect(chain).toContain('trim=start=0.000000:duration=2.000000')
    expect(chain).toContain('settb=1/1000000')
    expect(chain).toContain('setpts=PTS+2000000')
    expect(chain.endsWith(',settb=1/1000000,setpts=PTS+2000000')).toBe(true)
  })

  it('localStartUs 为 0 时不追加 settb', () => {
    const chain = videoFilterChain(
      clip({ startUs: 0, durationUs: 2_000_000, trimStartUs: 0 }),
      fullRange,
      1080,
      1920,
      30,
    )
    expect(chain).not.toContain('settb=')
    expect(chain).not.toContain('setpts=PTS+')
  })

  it('scale 是百分比：100 不追加二级缩放，200 输出 2 倍', () => {
    const normal = videoFilterChain(
      clip({ startUs: 0, durationUs: 2_000_000, scale: 100 }),
      fullRange,
      1080,
      1920,
      30,
    )
    expect(normal).not.toContain('scale=iw*')
    const doubled = videoFilterChain(
      clip({ startUs: 0, durationUs: 2_000_000, scale: 200 }),
      fullRange,
      1080,
      1920,
      30,
    )
    expect(doubled).toContain('scale=iw*2.0000:ih*2.0000')
    const half = videoFilterChain(
      clip({ startUs: 0, durationUs: 2_000_000, scale: 50 }),
      fullRange,
      1080,
      1920,
      30,
    )
    expect(half).toContain('scale=iw*0.5000:ih*0.5000')
  })

  it('rotation 非零时追加 rotate 滤镜', () => {
    const chain = videoFilterChain(
      clip({ startUs: 0, durationUs: 2_000_000, rotation: 90 }),
      fullRange,
      1080,
      1920,
      30,
    )
    expect(chain).toContain('rotate=90*PI/180:ow=rotw(iw):oh=roth(ih):c=none')
  })

  it('exposure/contrast/saturation 非零时追加 eq 滤镜', () => {
    const exposure = videoFilterChain(
      clip({ startUs: 0, durationUs: 2_000_000, exposure: -1 }),
      fullRange,
      1080,
      1920,
      30,
    )
    expect(exposure).toContain('eq=brightness=-0.1500')
    const contrast = videoFilterChain(
      clip({ startUs: 0, durationUs: 2_000_000, contrast: 50 }),
      fullRange,
      1080,
      1920,
      30,
    )
    expect(contrast).toContain('eq=contrast=1.5000')
    const saturation = videoFilterChain(
      clip({ startUs: 0, durationUs: 2_000_000, saturation: -100 }),
      fullRange,
      1080,
      1920,
      30,
    )
    expect(saturation).toContain('eq=saturation=0.0000')
    const all = videoFilterChain(
      clip({ startUs: 0, durationUs: 2_000_000, exposure: -1, contrast: 50, saturation: -100 }),
      fullRange,
      1080,
      1920,
      30,
    )
    expect(all).toContain('eq=brightness=-0.1500:contrast=1.5000:saturation=0.0000')
  })

  it('opacity=0.5 时 colorchannelmixer 输出 aa=0.5000', () => {
    const chain = videoFilterChain(
      clip({ startUs: 0, durationUs: 2_000_000, opacity: 0.5 }),
      fullRange,
      1080,
      1920,
      30,
    )
    expect(chain).toContain('colorchannelmixer=aa=0.5000')
  })
})

describe('audioFilters', () => {
  it('volume=0.5 输出 volume=0.5000，volume=1 不输出 volume', () => {
    expect(audioFilters(clip({ kind: 'audio', trackId: 'audio-1', volume: 0.5 }), 0)).toEqual(['volume=0.5000'])
    expect(audioFilters(clip({ kind: 'audio', trackId: 'audio-1', volume: 1 }), 0)).toEqual([])
  })

  it('fadeInUs/fadeOutUs 输出对应的 afade，fadeOut 起点按 startUs + durationUs - fadeOut 计算', () => {
    const filters = audioFilters(
      clip({
        kind: 'audio',
        trackId: 'audio-1',
        startUs: 1_000_000,
        durationUs: 2_000_000,
        fadeInUs: 500_000,
        fadeOutUs: 250_000,
      }),
      0,
    )
    expect(filters).toEqual([
      'afade=t=in:st=1.000000:d=0.500000',
      'afade=t=out:st=2.750000:d=0.250000',
    ])
  })

  it('baseUs 非零时淡入淡出起点相对区间起点计算', () => {
    const filters = audioFilters(
      clip({
        kind: 'audio',
        trackId: 'audio-1',
        startUs: 1_000_000,
        durationUs: 2_000_000,
        fadeInUs: 500_000,
        fadeOutUs: 250_000,
      }),
      500_000,
    )
    expect(filters).toEqual([
      'afade=t=in:st=0.500000:d=0.500000',
      'afade=t=out:st=2.250000:d=0.250000',
    ])
  })

  it('eqBass/eqMid/eqTreble 非零时输出三个 equalizer', () => {
    const filters = audioFilters(
      clip({ kind: 'audio', trackId: 'audio-1', eqBass: 3, eqMid: -2, eqTreble: 1.5 }),
      0,
    )
    expect(filters).toEqual([
      'equalizer=f=120:t=q:w=1:g=3.00',
      'equalizer=f=1000:t=q:w=1:g=-2.00',
      'equalizer=f=8000:t=q:w=1:g=1.50',
    ])
  })

  it('eqCutRumble=true 时输出 highpass=f=80，false/缺省时不输出', () => {
    expect(audioFilters(clip({ kind: 'audio', trackId: 'audio-1', eqCutRumble: true }), 0)).toEqual(['highpass=f=80'])
    expect(audioFilters(clip({ kind: 'audio', trackId: 'audio-1', eqCutRumble: false }), 0)).toEqual([])
    expect(audioFilters(clip({ kind: 'audio', trackId: 'audio-1' }), 0)).toEqual([])
  })
})

describe('gradeFilters', () => {
  it('exposure=-1 → brightness=-0.1500；contrast=50 → contrast=1.5000；saturation=-100 → saturation=0.0000', () => {
    expect(gradeFilters(clip({ exposure: -1 }))).toEqual(['eq=brightness=-0.1500'])
    expect(gradeFilters(clip({ contrast: 50 }))).toEqual(['eq=contrast=1.5000'])
    expect(gradeFilters(clip({ saturation: -100 }))).toEqual(['eq=saturation=0.0000'])
  })

  it('全为 0 或未设置时返回空数组', () => {
    expect(gradeFilters(clip({ exposure: 0, contrast: 0, saturation: 0 }))).toEqual([])
    expect(gradeFilters(clip({}))).toEqual([])
  })
})

describe('loudnessFilter', () => {
  it('非法值、none 与 undefined 返回空串', () => {
    expect(loudnessFilter('none')).toBe('')
    expect(loudnessFilter('abc')).toBe('')
    expect(loudnessFilter(undefined)).toBe('')
  })

  it('匹配负数（含整数）时输出 loudnorm，仅接受整数位数字', () => {
    expect(loudnessFilter('-8')).toBe('loudnorm=I=-8:TP=-1.5:LRA=11')
    expect(loudnessFilter('-14')).toBe('loudnorm=I=-14:TP=-1.5:LRA=11')
  })
})

describe('renderEditorDocument 进程级：ffmpeg 缺失时的降级', () => {
  const restoreFfmpegPath = (previous: string | undefined): void => {
    if (previous === undefined) delete process.env.FFMPEG_PATH
    else process.env.FFMPEG_PATH = previous
  }

  it('MP4：FFMPEG_PATH 无效时报「未找到 ffmpeg」且不留下成品或临时文件', async () => {
    const previous = process.env.FFMPEG_PATH
    process.env.FFMPEG_PATH = join(home, 'no-such-dir', 'ffmpeg')
    try {
      const doc = makeDoc([clip({ id: 'c1', trackId: 'text-1', kind: 'text', path: '', name: '字幕', text: '你好' })])
      await expect(renderEditorDocument(doc, { format: 'mp4' })).rejects.toThrow('未找到 ffmpeg')
      const dir = editorExportRoot(doc.id)
      expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([])
    } finally {
      restoreFfmpegPath(previous)
    }
  })

  it('WAV：FFMPEG_PATH 无效时报「未找到 ffmpeg」且不留下成品或临时文件', async () => {
    const previous = process.env.FFMPEG_PATH
    process.env.FFMPEG_PATH = join(home, 'no-such-dir', 'ffmpeg')
    try {
      const doc = makeDoc([clip({ id: 'c1', trackId: 'audio-1', kind: 'audio', path: 'C:/media/a.mp3' })])
      await expect(renderEditorDocument(doc, { format: 'wav' })).rejects.toThrow('未找到 ffmpeg')
      expect(existsSync(editorExportRoot(doc.id))).toBe(false)
    } finally {
      restoreFfmpegPath(previous)
    }
  })

  it('ffmpegAvailable：FFMPEG_PATH 无效时返回 false', async () => {
    const previous = process.env.FFMPEG_PATH
    process.env.FFMPEG_PATH = join(home, 'no-such-dir', 'ffmpeg')
    try {
      expect(await ffmpegAvailable()).toBe(false)
    } finally {
      restoreFfmpegPath(previous)
    }
  })
})
