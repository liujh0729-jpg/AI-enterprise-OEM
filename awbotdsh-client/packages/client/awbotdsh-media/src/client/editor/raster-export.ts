/**
 * Format-aware raster export for the image editor.
 *
 * The File menu exports a composited canvas through {@link encodeRaster}, which
 * negotiates the requested format with what the browser can actually encode.
 * AVIF support in particular varies by engine and build, so an unsupported
 * format degrades through WebP to PNG instead of failing the export.
 */

/** Formats the image editor can export a raster image as. */
export type RasterFormat = 'png' | 'jpeg' | 'webp' | 'avif'

const RASTER_MIMES: Readonly<Record<RasterFormat, string>> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  avif: 'image/avif',
}

const RASTER_EXTENSIONS: Readonly<Record<RasterFormat, string>> = {
  png: 'png',
  jpeg: 'jpg',
  webp: 'webp',
  avif: 'avif',
}

/**
 * MIME type a browser canvas accepts for the format.
 *
 * @param format - Export format.
 * @returns The `image/*` MIME type passed to `toBlob`.
 */
export function rasterMime(format: RasterFormat): string {
  return RASTER_MIMES[format]
}

/**
 * File extension (without the dot) used when naming an exported file.
 *
 * @param format - Export format.
 * @returns The extension; JPEG exports use `jpg`.
 */
export function rasterExtension(format: RasterFormat): string {
  return RASTER_EXTENSIONS[format]
}

/** Lossy quality used when the caller does not choose one. */
const DEFAULT_QUALITY = 0.92

function clampQuality(quality: number): number {
  return Math.min(1, Math.max(0, quality))
}

/** Capability probe for one format, injectable so tests avoid a DOM. */
export type RasterProbe = (format: RasterFormat) => boolean

/**
 * Builds a probe that encodes a 1x1 canvas and checks the returned data URL
 * prefix. Browsers silently encode an unsupported type as PNG, so the prefix
 * is the only reliable answer.
 */
function dataUrlProbe(owner: Document | undefined): RasterProbe {
  return (format) => {
    if (!owner) return false
    const mime = rasterMime(format)
    try {
      const scratch = owner.createElement('canvas')
      scratch.width = 1
      scratch.height = 1
      return scratch.toDataURL(mime).startsWith(`data:${mime}`)
    } catch {
      return false
    }
  }
}

/**
 * Reports whether this browser can encode the format.
 *
 * The check runs on a scratch 1×1 canvas so the result does not depend on the
 * document being exported. Environments without a DOM (and the test doubles
 * behind `probe`) decide the answer without touching a canvas.
 *
 * @param canvas - Document canvas, used only to locate its document.
 * @param format - Format to test.
 * @param probe - Capability probe; defaults to the data URL prefix check.
 * @returns `true` when the browser encodes that MIME type.
 */
export function supportsRasterFormat(
  canvas: HTMLCanvasElement | null | undefined,
  format: RasterFormat,
  probe?: RasterProbe,
): boolean {
  if (probe) return probe(format)
  const owner = canvas?.ownerDocument ?? (typeof document === 'undefined' ? undefined : document)
  return dataUrlProbe(owner)(format)
}

/**
 * Resolves the quality argument for a format.
 *
 * PNG is lossless and receives no quality. JPEG and WebP clamp to `0..1` and
 * default to {@link DEFAULT_QUALITY}. AVIF passes the caller's quality only
 * when the platform claims AVIF encoding; unset, non-finite, or unsupported
 * values become `undefined` so the encoder applies its own default. That keeps
 * a platform that ignores AVIF quality from being handed a parameter it may
 * reject.
 *
 * @param format - Export format.
 * @param quality - Requested quality, typically `0..1`.
 * @param probe - AVIF capability probe; defaults to the data URL prefix check.
 * @returns The quality to pass to the encoder, or `undefined` for no quality.
 */
export function normalizeQuality(
  format: RasterFormat,
  quality?: number,
  probe?: RasterProbe,
): number | undefined {
  if (format === 'png') return undefined
  if (format === 'avif') {
    const supported = probe ? probe('avif') : supportsRasterFormat(undefined, 'avif')
    if (!supported || quality === undefined || !Number.isFinite(quality)) return undefined
    return clampQuality(quality)
  }
  if (quality === undefined || !Number.isFinite(quality)) return DEFAULT_QUALITY
  return clampQuality(quality)
}

/** Encodes a canvas into one MIME type; `null` means the browser refused it. */
export interface RasterEncoder {
  encode(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob | null>
}

/**
 * Default encoder backed by `HTMLCanvasElement.toBlob`.
 *
 * A canvas without `toBlob`, a throwing `toBlob`, and a callback that yields
 * `null` all report an unsupported encode rather than throwing.
 */
export const browserRasterEncoder: RasterEncoder = {
  encode(canvas, mime, quality) {
    return new Promise<Blob | null>((resolve) => {
      if (typeof canvas.toBlob !== 'function') {
        resolve(null)
        return
      }
      try {
        canvas.toBlob((blob) =>{  resolve(blob) }, mime, quality)
      } catch {
        resolve(null)
      }
    })
  },
}

/** Formats tried, in order, after the requested one fails. */
const RASTER_FALLBACKS: Readonly<Record<RasterFormat, readonly RasterFormat[]>> = {
  png: [],
  jpeg: ['png'],
  webp: ['png'],
  avif: ['webp', 'png'],
}

/** Outcome of {@link encodeRaster}. */
export interface RasterEncodeResult {
  /** Encoded image bytes. */
  blob: Blob
  /** Format actually encoded; differs from the request when `fallback` is set. */
  format: RasterFormat
  /** Whether a fallback format replaced the requested one. */
  fallback: boolean
}

/**
 * Encodes the canvas as the requested format, falling back when the browser
 * cannot produce it.
 *
 * The chain is AVIF to WebP to PNG, WebP to PNG, and JPEG to PNG; PNG is the
 * last resort because every canvas can encode it. Each format is attempted at
 * most once, so an encoder that always returns `null` ends after the chain.
 * Encoder failures are treated as unsupported and never rejected to the
 * caller; the canvas is only read, never modified.
 *
 * @param canvas - Source canvas, usually the composited document.
 * @param format - Requested export format.
 * @param quality - Requested quality before {@link normalizeQuality}.
 * @param encoder - Encoder to use; defaults to {@link browserRasterEncoder}.
 * @returns The encoded blob and the format used, or `null` when every attempt
 *   failed.
 */
export async function encodeRaster(
  canvas: HTMLCanvasElement,
  format: RasterFormat,
  quality?: number,
  encoder: RasterEncoder = browserRasterEncoder,
): Promise<RasterEncodeResult | null> {
  for (const candidate of [format, ...RASTER_FALLBACKS[format]]) {
    const mime = rasterMime(candidate)
    let blob: Blob | null
    try {
      blob = await encoder.encode(canvas, mime, normalizeQuality(candidate, quality))
    } catch {
      blob = null
    }
    if (blob) return { blob, format: candidate, fallback: candidate !== format }
  }
  return null
}
