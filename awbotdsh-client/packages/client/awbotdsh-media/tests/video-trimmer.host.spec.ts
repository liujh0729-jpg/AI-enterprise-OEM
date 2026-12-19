import { describe, expect, it } from 'vitest'
import { checkPlatform, combineFilters, concatList, cutWindow, parseTimePoint, rotationFor, videoTrimmerExecutor } from '../src/toolbox/impl/video-trimmer.ts'
import { CRT_PRESETS, crtFilter } from '../src/pipeline/crt-effect.ts'

describe('画面转正', () => {
  it('横倒素材转竖屏时旋转 90 度', () => {
    expect(rotationFor(1920, 1080, 'portrait')).toBe(90)
  })

  it('竖素材转横屏时旋转 270 度', () => {
    expect(rotationFor(1080, 1920, 'landscape')).toBe(270)
  })

  it('方向已正确或选择自动时不旋转', () => {
    expect(rotationFor(1920, 1080, 'auto')).toBe(0)
    expect(rotationFor(1080, 1920, 'portrait')).toBe(0)
    expect(rotationFor(1920, 1080, 'landscape')).toBe(0)
  })

  it('尺寸未知时不旋转', () => {
    expect(rotationFor(0, 0, 'portrait')).toBe(0)
    expect(rotationFor(Number.NaN, 1080, 'portrait')).toBe(0)
  })
})

describe('平台导出校验', () => {
  it('未指定平台时不校验', () => {
    expect(checkPlatform('', { durationSec: 9999, sizeMb: 9999 })).toEqual([])
  })

  it('时长超过平台上限时报错并给出改法', () => {
    // Shorts 上限 180 秒。
    expect(() => checkPlatform('shorts', { durationSec: 240, sizeMb: 10 })).toThrow(/180 秒.*缩短区间/u)
  })

  it('大小超限只提醒不阻断', () => {
    const notes = checkPlatform('bilibili', { durationSec: 60, sizeMb: 9000 })
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain('8192 MB')
  })

  it('合规时没有提示', () => {
    expect(checkPlatform('douyin', { durationSec: 60, sizeMb: 20 })).toEqual([])
  })

  it('未知平台明确报错', () => {
    expect(() => checkPlatform('tiktok', { durationSec: 1, sizeMb: 1 })).toThrow(/未知平台/u)
  })
})

describe('视频裁剪与拼接：纯逻辑', () => {
  it('解析时间点：秒、mm:ss、hh:mm:ss', () => {
    expect(parseTimePoint('90')).toBe(90)
    expect(parseTimePoint('01:30')).toBe(90)
    expect(parseTimePoint('00:01:30.5')).toBe(90.5)
  })

  it('非法时间返回 null', () => {
    expect(parseTimePoint('')).toBeNull()
    expect(parseTimePoint('1:2:3:4')).toBeNull()
    expect(parseTimePoint('abc')).toBeNull()
    expect(parseTimePoint('1::2')).toBeNull()
  })

  it('区间缺省与越界夹取', () => {
    expect(cutWindow('', '', 60)).toEqual({ start: 0, end: 60 })
    expect(cutWindow('10', '', 60)).toEqual({ start: 10, end: 60 })
    expect(cutWindow('10', '20', 60)).toEqual({ start: 10, end: 20 })
    // 起点超出总长：夹到结尾后区间为空。
    expect(cutWindow('70', '90', 60)).toBeNull()
  })

  it('空区间返回 null', () => {
    expect(cutWindow('10', '10', 60)).toBeNull()
    expect(cutWindow('30', '20', 60)).toBeNull()
  })

  it('非法时间格式明确报错', () => {
    expect(() => cutWindow('abc', '', 60)).toThrow(/时间格式无效/u)
  })

  it('concat 清单用正斜杠并转义单引号', () => {
    expect(concatList(['C:\\a b\\1.mp4', "D:\\it's\\2.mp4"])).toBe(
      "file 'C:/a b/1.mp4'\nfile 'D:/it'\\''s/2.mp4'\n",
    )
  })
})

describe('视频裁剪与拼接：CRT 后期融合', () => {
  const setpts = 'setpts=(PTS-STARTPTS)/2.0000'

  it('CRT 滤镜排在 setpts 变速之后', () => {
    const crt = crtFilter(CRT_PRESETS.crt)
    expect(crt).not.toBe('')
    const merged = combineFilters([setpts], crt)
    expect(merged).toHaveLength(2)
    expect(merged[0]).toBe(setpts)
    expect(merged[1]).toBe(crt)
    expect(merged.join(',')).toBe(`${setpts},${crt}`)
  })

  it('不选 CRT 时滤镜保持不变', () => {
    expect(combineFilters([setpts], '')).toEqual([setpts])
    expect(combineFilters([], '')).toEqual([])
    // 只有 CRT、没有变速时也单独成串。
    const crt = crtFilter(CRT_PRESETS.vhs)
    expect(combineFilters([], crt)).toEqual([crt])
  })

  it('空滤镜串与空白项被忽略', () => {
    expect(combineFilters(['', setpts, '  '], '')).toEqual([setpts])
    expect(combineFilters([setpts], '   ')).toEqual([setpts])
  })

  it('工具字段提供可选 CRT 预设且默认为空', () => {
    const field = videoTrimmerExecutor.fields.find(item => item.key === 'crt')
    expect(field?.type).toBe('select')
    expect(field?.defaultValue).toBe('')
    expect(field?.options?.map(option => option.value)).toEqual(['', 'vhs', 'crt', 'subtle'])
  })
})
