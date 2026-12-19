import { describe, expect, it } from 'vitest'
import { CRT_PRESETS, crtFilter, normalizePreset, powerOnFade } from '../src/pipeline/crt-effect.ts'

/** ffmpeg 里真实存在、本模块允许使用的滤镜。 */
const ALLOWED = new Set(['boxblur', 'rgbashift', 'unsharp', 'drawgrid', 'vignette', 'noise', 'eq', 'fade'])

/** 取出滤镜串里的滤镜名。 */
function filterNames(chain: string): string[] {
  return chain.split(',').filter(Boolean).map(part => part.split('=')[0]!.trim())
}

describe('预设规整', () => {
  it('超范围的值被夹取', () => {
    const p = normalizePreset({ ...CRT_PRESETS.crt, scanlines: 3, noise: -2, redShift: 99, vignette: Number.NaN })
    expect(p.scanlines).toBe(1)
    expect(p.noise).toBe(0)
    expect(p.redShift).toBe(8)
    expect(p.vignette).toBe(0)
  })

  it('三个预设都在合法范围', () => {
    for (const preset of Object.values(CRT_PRESETS)) {
      const p = normalizePreset(preset)
      for (const [key, value] of Object.entries(p)) expect(value, key).toBeGreaterThanOrEqual(0)
    }
  })
})

describe('滤镜串', () => {
  it('只使用真实存在的滤镜', () => {
    for (const preset of Object.values(CRT_PRESETS)) {
      for (const name of filterNames(crtFilter(preset))) expect(ALLOWED.has(name), name).toBe(true)
    }
  })

  it('vhs 含红移与噪点，crt 含扫描线与暗角', () => {
    expect(filterNames(crtFilter(CRT_PRESETS.vhs))).toEqual(expect.arrayContaining(['rgbashift', 'noise']))
    expect(filterNames(crtFilter(CRT_PRESETS.crt))).toEqual(expect.arrayContaining(['drawgrid', 'vignette']))
  })

  it('全零参数返回空串', () => {
    expect(crtFilter({ scanlines: 0, grille: 0, chromaBleed: 0, redShift: 0, bloom: 0, vignette: 0, noise: 0, flicker: 0 })).toBe('')
  })

  it('vhs 的效果整体重于 subtle（噪点与模糊参数更大）', () => {
    const noiseOf = (chain: string): number => Number(/noise=alls=(\d+)/u.exec(chain)?.[1] ?? 0)
    expect(noiseOf(crtFilter(CRT_PRESETS.vhs))).toBeGreaterThan(noiseOf(crtFilter(CRT_PRESETS.subtle)))
  })
})

describe('开机动画', () => {
  it('按时长的 10% 计算并夹在 0.1-1 秒', () => {
    expect(powerOnFade(10)).toBe(1)
    expect(powerOnFade(3)).toBeCloseTo(0.3, 5)
    expect(powerOnFade(0)).toBe(0.1)
    expect(powerOnFade(100)).toBe(1)
  })
})
