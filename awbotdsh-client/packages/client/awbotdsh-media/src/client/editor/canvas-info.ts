/**
 * Pure formatting and zoom math for the editor's status bar and zoom controls.
 *
 * The editor already clamps zoom to 2%–3200% when it pans and scales the stage;
 * these helpers only name that range, format it for display and let the status
 * bar accept a typed percentage without duplicating the clamp.
 */

/** Zoom levels offered as one-click presets in the status bar. */
export interface ZoomPreset {
  readonly id: string
  readonly percent: number
}

/** Smallest and largest zoom factor the stage accepts. */
export const ZOOM_MIN = 0.02
/** Largest zoom factor the stage accepts. */
export const ZOOM_MAX = 32

export const ZOOM_PRESETS: readonly ZoomPreset[] = [
  { id: '25', percent: 25 },
  { id: '50', percent: 50 },
  { id: '100', percent: 100 },
  { id: '200', percent: 200 },
]

/** Padding the "fit on screen" zoom keeps free around the document. */
export const FIT_PADDING = 96

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function trimFraction(value: string): string {
  return value.replace(/\.0$/, '')
}

/**
 * Format a zoom factor as the percentage the status bar shows.
 * Below 10% one decimal is kept (6.3%), matching how editors report fit zoom.
 * @param zoom - zoom factor where 1 renders at 100%.
 * @returns the display string, never empty.
 */
export function formatZoom(zoom: number): string {
  const percent = zoom * 100
  if (!Number.isFinite(percent) || percent <= 0) return '0%'
  if (percent < 10) return `${trimFraction(percent.toFixed(1))}%`
  return `${Math.round(percent)}%`
}

/**
 * Read a typed zoom percentage.
 * @param raw - user text such as `150`, `150%` or ` 66.7 % `.
 * @returns the zoom factor clamped to the stage range, or null when the text is not a positive number.
 */
export function parseZoomInput(raw: string): number | null {
  const cleaned = raw.trim().replace(/%$/, '').replace(/\s+/g, '')
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null
  const percent = Number(cleaned)
  if (!Number.isFinite(percent) || percent <= 0) return null
  return clamp(percent / 100, ZOOM_MIN, ZOOM_MAX)
}

/**
 * Zoom factor that fits a document inside the stage, never upscaling past 100%.
 * @param docWidth - document width in pixels.
 * @param docHeight - document height in pixels.
 * @param stageWidth - stage width in CSS pixels.
 * @param stageHeight - stage height in CSS pixels.
 * @param padding - free space kept around the document.
 * @param max - largest zoom "fit" may use.
 */
export function fitZoom(
  docWidth: number,
  docHeight: number,
  stageWidth: number,
  stageHeight: number,
  padding = FIT_PADDING,
  max = 1,
): number {
  if (docWidth <= 0 || docHeight <= 0) return 1
  const zoom = Math.min(
    (Math.max(1, stageWidth) - padding) / docWidth,
    (Math.max(1, stageHeight) - padding) / docHeight,
    max,
  )
  return clamp(Number.isFinite(zoom) ? zoom : 1, ZOOM_MIN, ZOOM_MAX)
}

/** Preset whose percentage equals the current zoom, or null when none matches. */
export function zoomPresetFor(zoom: number): string | null {
  const percent = zoom * 100
  const preset = ZOOM_PRESETS.find(item => Math.abs(item.percent - percent) < 0.5)
  return preset?.id ?? null
}

/** Format a pixel size the way the status bar and tool hints show it. */
export function formatPixels(width: number, height: number): string {
  return `${Math.round(width)} × ${Math.round(height)} px`
}

/**
 * Describe the active selection in the status bar.
 * @param size - selection bounds, or null when nothing is selected.
 * @returns the pixel size, or null for an empty selection.
 */
export function selectionSummary(size: { width: number; height: number } | null): string | null {
  if (!size || size.width <= 0.5 || size.height <= 0.5) return null
  return formatPixels(size.width, size.height)
}
