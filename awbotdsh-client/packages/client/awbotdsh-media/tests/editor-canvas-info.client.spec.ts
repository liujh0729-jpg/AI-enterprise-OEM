import { describe, expect, it } from 'vitest'
import {
  FIT_PADDING,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_PRESETS,
  fitZoom,
  formatPixels,
  formatZoom,
  parseZoomInput,
  selectionSummary,
  zoomPresetFor,
} from '../src/client/editor/canvas-info.ts'

describe('editor canvas info', () => {
  it('formats zoom the way the status bar shows it', () => {
    expect(formatZoom(1)).toBe('100%')
    expect(formatZoom(0.25)).toBe('25%')
    expect(formatZoom(2)).toBe('200%')
    expect(formatZoom(1.237)).toBe('124%')
    expect(formatZoom(0.063)).toBe('6.3%')
    expect(formatZoom(0)).toBe('0%')
  })

  it('parses a typed percentage and clamps it to the stage range', () => {
    expect(parseZoomInput('150')).toBe(1.5)
    expect(parseZoomInput(' 150% ')).toBe(1.5)
    expect(parseZoomInput('66.7%')).toBeCloseTo(0.667, 5)
    expect(parseZoomInput('1')).toBe(ZOOM_MIN)
    expect(parseZoomInput('99999')).toBe(ZOOM_MAX)
    expect(parseZoomInput('')).toBeNull()
    expect(parseZoomInput('abc')).toBeNull()
    expect(parseZoomInput('0')).toBeNull()
    expect(parseZoomInput('-50')).toBeNull()
  })

  it('fits a document inside the stage without upscaling past 100%', () => {
    expect(fitZoom(1920, 1080, 1200, 800)).toBeCloseTo((1200 - FIT_PADDING) / 1920, 6)
    expect(fitZoom(100, 100, 2000, 2000)).toBe(1)
    expect(fitZoom(0, 1080, 1200, 800)).toBe(1)
    const tiny = fitZoom(10000, 10000, 1200, 800)
    expect(tiny).toBeGreaterThanOrEqual(ZOOM_MIN)
    expect(tiny).toBeLessThanOrEqual(ZOOM_MAX)
  })

  it('reports which preset a zoom matches', () => {
    expect(zoomPresetFor(0.25)).toBe('25')
    expect(zoomPresetFor(1)).toBe('100')
    expect(zoomPresetFor(2.001)).toBe('200')
    expect(zoomPresetFor(1.5)).toBeNull()
    expect(ZOOM_PRESETS.map(preset => preset.percent)).toEqual([25, 50, 100, 200])
  })

  it('formats document and selection sizes', () => {
    expect(formatPixels(1080, 1920)).toBe('1080 × 1920 px')
    expect(formatPixels(1079.6, 1919.5)).toBe('1080 × 1920 px')
    expect(selectionSummary({ width: 120.4, height: 80.6 })).toBe('120 × 81 px')
    expect(selectionSummary({ width: 0, height: 40 })).toBeNull()
    expect(selectionSummary(null)).toBeNull()
  })
})
