import { describe, expect, it } from 'vitest'
import {
  escapeXml,
  exportNle,
  framesToTimecode,
  fromAipddCutProject,
  sanitizeEdlText,
  secondsToFrames,
  secondsToTimecode,
  toEdl,
  toFcpXml,
  toPremiereXml,
} from '../src/tools/aipddcut/nle-export.js'
import type { Project } from '../src/tools/aipddcut/types.js'

const project: Project = {
  schemaVersion: 1,
  id: 'p1',
  name: '测试 <项目> & 更多',
  width: 1080,
  height: 1920,
  fps: 30,
  profile: 'jianying_pro_10',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  items: [
    { id: 'a', kind: 'video', startUs: 0, durationUs: 2_000_000, track: 'v1', path: 'C:\\media\\开场 镜头.mp4', name: '开场', mediaDurationUs: 2_000_000, trimStartUs: 0 } as never,
    { id: 'b', kind: 'audio', startUs: 0, durationUs: 4_000_000, track: 'a1', path: 'C:\\media\\bgm.mp3', name: 'bgm', mediaDurationUs: 4_000_000, trimStartUs: 0 } as never,
    { id: 'c', kind: 'text', startUs: 1_000_000, durationUs: 1_500_000, track: 't1', text: '第一句字幕', fontSize: 60, color: '#FFFFFF', bold: true, backgroundColor: '', backgroundAlpha: 0, transformX: 0, transformY: 0, scale: 1 } as never,
  ],
}

describe('项目转中间模型', () => {
  it('按类型分成视频/音频/文字三轨并按开始时间排序', () => {
    const timeline = fromAipddCutProject(project)
    expect(timeline.tracks.map(track => track.kind)).toEqual(['video', 'audio', 'text'])
    expect(timeline).toMatchObject({ id: 'p1', fps: 30, width: 1080, height: 1920 })
    expect(timeline.tracks[2]?.clips[0]).toMatchObject({ start: 1, end: 2.5, text: '第一句字幕' })
  })

  it('微秒换算成秒', () => {
    expect(fromAipddCutProject(project).tracks[0]?.clips[0]).toMatchObject({ start: 0, end: 2, source: 'C:\\media\\开场 镜头.mp4' })
  })

  it('帧率无效时报错', () => {
    expect(() => fromAipddCutProject({ ...project, fps: 0 })).toThrow(/帧率无效/u)
  })

  it('不支持的素材类型明确报错，不静默丢弃', () => {
    const withEffect = { ...project, items: [{ id: 'e', kind: 'effect', startUs: 0, durationUs: 1000, track: 'x' }] } as unknown as Project
    expect(() => fromAipddCutProject(withEffect)).toThrow(/不支持的素材类型/u)
  })
})

describe('时间码', () => {
  it('秒转帧四舍五入，非丢帧时间码', () => {
    expect(secondsToFrames(1.02, 30)).toBe(31)
    expect(framesToTimecode(30 * 3661 + 7, 30)).toBe('01:01:01:07')
    expect(secondsToTimecode(90, 30)).toBe('00:01:30:00')
  })

  it('负值与非法帧率被防御', () => {
    expect(secondsToFrames(-5, 30)).toBe(0)
    expect(() => secondsToFrames(1, 0)).toThrow(/帧率无效/u)
    expect(framesToTimecode(-3, 30)).toBe('00:00:00:00')
  })
})

describe('文本转义', () => {
  it('XML 特殊字符全部转义，& 不会二次转义', () => {
    expect(escapeXml('<a & "b" \'c\'>')).toBe('&lt;a &amp; &quot;b&quot; &apos;c&apos;&gt;')
  })

  it('EDL 文本去掉换行并截断', () => {
    expect(sanitizeEdlText('第一行\n第二行')).toBe('第一行 第二行')
    expect(sanitizeEdlText('x'.repeat(200))).toHaveLength(70)
  })
})

describe('Premiere XML', () => {
  it('是合法结构的 xmeml，项目名被转义', () => {
    const xml = toPremiereXml(fromAipddCutProject(project))
    expect(xml).toMatch(/^<\?xml version="1.0"/u)
    expect(xml).toContain('<!DOCTYPE xmeml>')
    expect(xml).toMatch(/<xmeml version="4">[\s\S]*<\/xmeml>/u)
    expect(xml).toContain('测试 &lt;项目&gt; &amp; 更多')
    expect(xml).toContain('<width>1080</width>')
  })

  it('片段带 file 路径和文字滤镜', () => {
    const xml = toPremiereXml(fromAipddCutProject(project))
    expect(xml).toContain('<pathurl>file://localhost/C:/media/')
    expect(xml).toContain('<name>Text</name>')
    expect(xml).toContain('第一句字幕')
  })
})

describe('FCPXML 与 EDL', () => {
  it('FCP 版声明 xmeml v5', () => {
    expect(toFcpXml(fromAipddCutProject(project))).toContain('<xmeml version="5">')
  })

  it('EDL 含标题、帧模式与逐事件行', () => {
    const edl = toEdl(fromAipddCutProject(project))
    expect(edl.split('\n')[0]).toBe('TITLE: 测试 <项目> & 更多')
    expect(edl).toContain('FCM: NON-DROP FRAME')
    expect(edl).toMatch(/^001 {2}\S+ +V {4}C \d{2}:\d{2}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}:\d{2}$/mu)
    expect(edl).toContain('* FROM CLIP NAME: 第一句字幕')
  })

  it('未知格式明确报错', () => {
    expect(exportNle(fromAipddCutProject(project), 'edl')).toBe(toEdl(fromAipddCutProject(project)))
    expect(() => exportNle(fromAipddCutProject(project), 'mov' as never)).toThrow(/不支持的导出格式/u)
  })
})
