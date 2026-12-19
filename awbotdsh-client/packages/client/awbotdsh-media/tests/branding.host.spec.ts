import { describe, expect, it } from 'vitest'
import { normalizeSubtitleText, outroArgs, watermarkArgs, watermarkOverlayPosition } from '../src/pipeline/branding.ts'

const canvas = { width: 1080, height: 1920 }

describe('角标水印', () => {
  it('四个角的坐标表达式', () => {
    expect(watermarkOverlayPosition('top-left')).toBe('40:40')
    expect(watermarkOverlayPosition('top-right')).toBe('W-w-40:40')
    expect(watermarkOverlayPosition('bottom-left')).toBe('40:H-h-40')
    expect(watermarkOverlayPosition('bottom-right', 10)).toBe('W-w-10:H-h-10')
  })

  it('没有水印路径时返回 null', () => {
    expect(watermarkArgs('in.mp4', {}, canvas)).toBeNull()
    expect(watermarkArgs('in.mp4', { watermarkPath: '  ' }, canvas)).toBeNull()
  })

  it('宽度按比例取偶数，默认右上角', () => {
    const result = watermarkArgs('in.mp4', { watermarkPath: 'logo.png', watermarkScale: 0.1 }, canvas)
    expect(result?.filter).toContain('scale=108:-1')
    expect(result?.filter).toContain('overlay=W-w-40:40')
    expect(result?.args).toEqual(expect.arrayContaining(['-map', '0:a?']))
  })

  it('比例被夹在 0.02-1', () => {
    const huge = watermarkArgs('in.mp4', { watermarkPath: 'logo.png', watermarkScale: 5 }, canvas)
    expect(huge?.filter).toContain('scale=1080:-1')
    const tiny = watermarkArgs('in.mp4', { watermarkPath: 'logo.png', watermarkScale: 0 }, canvas)
    expect(tiny?.filter).toContain('scale=22:-1')
  })
})

describe('片尾卡', () => {
  it('没有片尾文字时返回 null', () => {
    expect(outroArgs('in.mp4', {}, canvas)).toBeNull()
  })

  it('时长被夹在 0.5-15 秒，文字按 filtergraph 规则转义', () => {
    const short = outroArgs('in.mp4', { outroText: "50%: it's done", outroSec: 0.1 }, canvas)
    expect(short?.durationSec).toBe(0.5)
    // 引号内不能出现裸 `'`：必须闭合引号、写字面量、再重开。
    expect(short?.args.join(' ')).toContain("text='50%\\: it'\\''s done'")
    const long = outroArgs('in.mp4', { outroText: '谢谢观看', outroSec: 99 }, canvas)
    expect(long?.durationSec).toBe(15)
    expect(long?.args.join(' ')).toContain('concat=n=2:v=1:a=0')
  })

  it('给了临时文件路径时改用 textfile=，文本不进入滤镜表达式', () => {
    const result = outroArgs('in.mp4', { outroText: "a:b 'c'", outroSec: 1 }, canvas, { textFilePath: 'E:/tmp/outro.txt' })
    expect(result?.args.join(' ')).toContain("drawtext=textfile='E\\:/tmp/outro.txt'")
    expect(result?.args.join(' ')).not.toContain("a:b 'c'")
  })
})

describe('字幕文本整理', () => {
  it('去 BOM、统一换行、去行尾空白、压缩空行', () => {
    const raw = '\uFEFF1\r\n00:00:01,000 --> 00:00:02,000   \r\n你好\r\n\r\n\r\n\r\n2\r\n'
    expect(normalizeSubtitleText(raw)).toBe('1\n00:00:01,000 --> 00:00:02,000\n你好\n\n2')
  })
})
