import { describe, expect, it } from 'vitest'
import {
  analyzeAudioEnergy,
  duckingFilter,
  energyProfile,
  loudnormArgs,
  needsLoop,
  parseEbur128,
  recommendOffset,
} from '../src/pipeline/audio.ts'

const EBU_STDERR = [
  '[Parsed_ebur128_0 @ 0000] t: 0.1  TARGET:-23 LUFS  M:-120.7 S:-120.7 I:-120.7 LRA: 0.0 LUFS',
  '[Parsed_ebur128_0 @ 0000] t: 0.2  TARGET:-23 LUFS  M:-70.0 S:-70.0 I:-70.0 LRA: 0.0 LUFS',
  '[Parsed_ebur128_0 @ 0000] t: 0.3  TARGET:-23 LUFS  M:-18.2 S:-18.2 I:-18.2 LRA: 0.0 LUFS',
  '[Parsed_ebur128_0 @ 0000] t: 0.4  TARGET:-23 LUFS  M:-17.5 S:-17.5 I:-17.5 LRA: 0.0 LUFS',
  'size=N/A time=00:00:00.40 bitrate=N/A speed=  20x',
].join('\n')

describe('ebur128 解析', () => {
  it('提取时间与瞬时响度，跳过 -inf 与非响度行', () => {
    const parsed = parseEbur128(EBU_STDERR)
    expect(parsed).toHaveLength(4)
    expect(parsed[1]).toEqual({ t: 0.2, lufs: -70 })
    expect(parsed[2]?.lufs).toBe(-18.2)
  })

  it('空输出返回空数组', () => {
    expect(parseEbur128('')).toEqual([])
  })
})

describe('能量曲线', () => {
  it('按窗口求均值', () => {
    const samples = parseEbur128(EBU_STDERR)
    const profile = energyProfile(samples, { windowSec: 0.2 })
    expect(profile).toHaveLength(2)
    expect(profile[0]?.meanLufs).toBeCloseTo((-120.7 + -70) / 2, 1)
    expect(profile[1]?.meanLufs).toBeCloseTo((-18.2 + -17.5) / 2, 1)
  })

  it('没有采样点时不生成区间', () => {
    expect(energyProfile([])).toEqual([])
  })
})

describe('偏移建议', () => {
  it('返回第一个持续高于阈值的区间起点', () => {
    const samples = Array.from({ length: 60 }, (_, index) => ({ t: index * 0.1, lufs: index < 10 ? -60 : -12 }))
    const hit = recommendOffset(samples, { minSec: 2, thresholdLufs: -30 })
    expect(hit.found).toBe(true)
    expect(hit.offsetSec).toBeCloseTo(1.0, 1)
    expect(hit.reason).toContain('-30 LUFS')
  })

  it('没有足够长的响区间时如实返回未找到', () => {
    const samples = Array.from({ length: 10 }, (_, index) => ({ t: index * 0.1, lufs: -60 }))
    expect(recommendOffset(samples, { minSec: 3 })).toMatchObject({ found: false, offsetSec: 0 })
  })
})

describe('循环判断', () => {
  it('音乐短于视频需要循环', () => {
    expect(needsLoop(30, 60)).toBe(true)
    expect(needsLoop(90, 60)).toBe(false)
    expect(needsLoop(0, 60)).toBe(false)
  })
})

describe('混音参数', () => {
  it('ducking 片段包含音量与 sidechaincompress', () => {
    const filter = duckingFilter({ bgmVolume: 0.25, thresholdDb: -18 })
    expect(filter).toContain('volume=0.250')
    expect(filter).toContain('sidechaincompress=threshold=-18dB')
    expect(filter).toContain('[ducked]')
  })

  it('音量被夹到 0-1，非法值回落 0.2', () => {
    expect(duckingFilter({ bgmVolume: 3 })).toContain('volume=1.000')
    expect(duckingFilter({ bgmVolume: Number.NaN })).toContain('volume=0.200')
  })

  it('loudnorm 参数串保留一位小数', () => {
    expect(loudnormArgs({ targetLufs: -14, truePeak: -1.5, lra: 11 })).toBe('loudnorm=I=-14.0:TP=-1.5:LRA=11.0')
  })
})

describe('分析封装', () => {
  it('把捕获的 stderr 转成采样与建议', async () => {
    const result = await analyzeAudioEnergy(async () => ({ code: 0, stdout: '', stderr: EBU_STDERR }), 'bgm.mp3', { thresholdLufs: -30, minSec: 0.1 })
    expect(result.samples).toHaveLength(4)
    expect(result.recommendation.found).toBe(true)
    expect(result.recommendation.offsetSec).toBeCloseTo(0.3, 1)
  })
})
