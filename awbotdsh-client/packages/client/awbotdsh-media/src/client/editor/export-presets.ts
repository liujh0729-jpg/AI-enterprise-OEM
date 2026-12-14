/**
 * Delivery-size presets for the editor's export section.
 *
 * A preset only chooses the pixel box a raster export is drawn into; the
 * encoders themselves stay untouched, and TIFF/PDF/PSD keep the document size
 * because their structure is tied to the canvas they were built from.
 */

/** Formats whose export can be drawn into a preset box. */
const RASTER_FORMATS = new Set(['png', 'jpeg', 'webp', 'avif'])

export type ExportPresetId = 'story' | 'landscape' | 'square' | 'uhd'

/** One named delivery size. */
export interface ExportPreset {
  readonly id: ExportPresetId
  readonly zh: string
  readonly en: string
  readonly width: number
  readonly height: number
}

export const EXPORT_PRESETS: readonly ExportPreset[] = [
  { id: 'story', zh: '竖屏 1080×1920', en: 'Story 1080×1920', width: 1080, height: 1920 },
  { id: 'landscape', zh: '横屏 1920×1080', en: 'Landscape 1920×1080', width: 1920, height: 1080 },
  { id: 'square', zh: '方图 1080×1080', en: 'Square 1080×1080', width: 1080, height: 1080 },
  { id: 'uhd', zh: '4K 3840×2160', en: '4K 3840×2160', width: 3840, height: 2160 },
]

/** "Original size" or one of {@link EXPORT_PRESETS}. */
export type ExportSizeChoice = ExportPresetId | 'original'

/** A document as far as export sizing cares. */
export interface SizedDocument {
  readonly width: number
  readonly height: number
}

/** Final pixels one export will produce. */
export interface ExportTarget {
  readonly width: number
  readonly height: number
  readonly format: string
  /** True when the document was resized into the preset box. */
  readonly scaled: boolean
}

export function presetById(id: string): ExportPreset | null {
  return EXPORT_PRESETS.find(preset => preset.id === id) ?? null
}

/**
 * Fit a document's aspect ratio inside a preset box.
 * The shorter side decides the scale, so the result keeps the source aspect
 * ratio and never exceeds the preset box on either axis.
 */
export function fitPresetSize(docWidth: number, docHeight: number, preset: ExportPreset): { width: number; height: number } {
  if (docWidth <= 0 || docHeight <= 0) return { width: preset.width, height: preset.height }
  const scale = Math.min(preset.width / docWidth, preset.height / docHeight)
  return {
    width: Math.max(1, Math.round(docWidth * scale)),
    height: Math.max(1, Math.round(docHeight * scale)),
  }
}

/**
 * Resolve the pixel size and format an export will produce.
 * @param choice - "original" or a preset id.
 * @param doc - the open document, or null before one is opened.
 * @param format - raster or structured export format.
 * @returns the target, or null when there is nothing to export.
 */
export function resolveExportTarget(
  choice: ExportSizeChoice,
  doc: SizedDocument | null,
  format: string,
): ExportTarget | null {
  if (!doc) return null
  const normalized = format.trim().toLowerCase()
  const preset = choice === 'original' ? null : presetById(choice)
  const usable = preset !== null && RASTER_FORMATS.has(normalized)
  if (!usable) {
    return { width: Math.round(doc.width), height: Math.round(doc.height), format: normalized, scaled: false }
  }
  const size = fitPresetSize(doc.width, doc.height, preset)
  return {
    width: size.width,
    height: size.height,
    format: normalized,
    scaled: size.width !== Math.round(doc.width) || size.height !== Math.round(doc.height),
  }
}

/**
 * The line shown above the export buttons: final pixels plus the encoded format.
 * @param target - resolved export target.
 * @param picked - translated prefix such as 最终 / Target.
 * @param original - translated prefix such as 原始 / Original.
 */
export function formatExportTarget(target: ExportTarget, picked: string, original: string): string {
  const prefix = target.scaled ? picked : original
  return `${prefix} ${target.width} × ${target.height} px · ${target.format.toUpperCase()}`
}

/** True when the chosen preset is ignored because the format keeps document pixels. */
export function presetIgnoredFor(choice: ExportSizeChoice, format: string): boolean {
  return choice !== 'original' && !RASTER_FORMATS.has(format.trim().toLowerCase())
}
