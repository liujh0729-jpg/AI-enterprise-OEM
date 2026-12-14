import { describe, expect, it } from 'vitest'
import {
  EXPORT_PRESETS,
  formatExportTarget,
  fitPresetSize,
  presetById,
  presetIgnoredFor,
  resolveExportTarget,
} from '../src/client/editor/export-presets.ts'

describe('editor export presets', () => {
  it('offers the common delivery sizes', () => {
    expect(EXPORT_PRESETS.map(preset => `${preset.width}x${preset.height}`))
      .toEqual(['1080x1920', '1920x1080', '1080x1080', '3840x2160'])
    expect(presetById('uhd')?.height).toBe(2160)
    expect(presetById('nope')).toBeNull()
  })

  it('fits the document aspect ratio inside the preset box', () => {
    const story = presetById('story')
    expect(story).not.toBeNull()
    // 4:3 landscape inside 9:16 keeps the wide side and letterboxes vertically.
    expect(fitPresetSize(4000, 3000, story!)).toEqual({ width: 1080, height: 810 })
    // 1:1 inside 16:9 becomes 1080 tall.
    expect(fitPresetSize(800, 800, presetById('landscape')!)).toEqual({ width: 1080, height: 1080 })
    // Exact match is not resized.
    expect(fitPresetSize(1080, 1920, story!)).toEqual({ width: 1080, height: 1920 })
    expect(fitPresetSize(0, 0, story!)).toEqual({ width: 1080, height: 1920 })
  })

  it('resolves the final pixels and format before exporting', () => {
    const doc = { width: 2000, height: 2000 }
    expect(resolveExportTarget('square', doc, 'png')).toEqual({
      width: 1080, height: 1080, format: 'png', scaled: true,
    })
    expect(resolveExportTarget('original', doc, 'JPEG')).toEqual({
      width: 2000, height: 2000, format: 'jpeg', scaled: false,
    })
    expect(resolveExportTarget('original', null, 'png')).toBeNull()
  })

  it('keeps document pixels for structured formats', () => {
    const doc = { width: 800, height: 600 }
    const target = resolveExportTarget('story', doc, 'psd')
    expect(target).toEqual({ width: 800, height: 600, format: 'psd', scaled: false })
    expect(presetIgnoredFor('story', 'psd')).toBe(true)
    expect(presetIgnoredFor('story', 'pdf')).toBe(true)
    expect(presetIgnoredFor('story', 'webp')).toBe(false)
    expect(presetIgnoredFor('original', 'psd')).toBe(false)
  })

  it('labels the target line with the final pixels and format', () => {
    const target = resolveExportTarget('uhd', { width: 1920, height: 1080 }, 'jpeg')
    expect(target).not.toBeNull()
    expect(formatExportTarget(target!, '最终', '原始')).toBe('最终 3840 × 2160 px · JPEG')
    const original = resolveExportTarget('original', { width: 1920, height: 1080 }, 'png')
    expect(formatExportTarget(original!, '最终', '原始')).toBe('原始 1920 × 1080 px · PNG')
  })
})
