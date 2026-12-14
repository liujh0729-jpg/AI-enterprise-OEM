/**
 * Dependency-free typography math for the rasterized text tool: line advance,
 * letter tracking, paragraph splitting, paragraph block height, and fitting a
 * font size into a box. Callers inject measurement (normally
 * `ctx.measureText`), so none of this touches a canvas or the DOM and every
 * rule is testable with a fake measurer.
 */

/**
 * Advance of one line, in pixels: the font size plus `leading` of extra
 * space. A non-positive or non-finite total has no advance, so the result is
 * clamped to 0 rather than going negative or NaN and poisoning a layout sum.
 *
 * @param fontSize - font size in pixels.
 * @param leading - extra space added to the font size, in pixels.
 * @returns the line advance, never negative.
 */
export function lineHeightFor(fontSize: number, leading: number): number {
  const total = fontSize + leading
  return Number.isFinite(total) && total > 0 ? total : 0
}

/**
 * Advance width of a run after letter tracking.
 *
 * `tracking` is the per-character adjustment in pixels and applies once per
 * character, matching CSS `letter-spacing`, which also adds space after the
 * last glyph. A non-positive `characterCount` contributes no tracking, and the
 * result is never negative (tight tracking on a short run clamps at 0).
 *
 * @param baseWidth - advance width without tracking, in pixels.
 * @param characterCount - characters in the run.
 * @param tracking - per-character adjustment in pixels; negative tightens.
 * @returns the tracked advance width, never negative.
 */
export function trackingWidth(baseWidth: number, characterCount: number, tracking: number): number {
  const count = characterCount > 0 ? characterCount : 0
  const total = baseWidth + tracking * count
  return Number.isFinite(total) ? Math.max(0, total) : 0
}

/**
 * Split `text` into paragraphs. CRLF and lone CR are normalized to LF, so
 * every line ending produces the same paragraphs. Empty paragraphs are kept:
 * `'a\n\nb'` yields `['a', '', 'b']`, and `''` yields one empty paragraph, so
 * a caller's paragraph count always matches the number of line breaks plus
 * one.
 *
 * @param text - raw text with any line-ending convention.
 * @returns one entry per paragraph, blank paragraphs included.
 */
export function splitParagraphs(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split('\n')
}

/**
 * Total layout height of a paragraph block of `lineCount` lines: every line
 * advances by `lineHeightFor(fontSize, leading)`, and the block adds
 * `spaceAfter` once below itself.
 *
 * A block with no lines occupies no space, so `lineCount` at or below 0 returns
 * 0 and never reports the trailing `spaceAfter`. A negative `spaceAfter` is
 * clamped to 0. The trailing space belongs to the block, so callers that stack
 * paragraphs trim or skip it for the last one.
 *
 * @param lineCount - lines in the paragraph.
 * @param fontSize - font size in pixels.
 * @param leading - extra space per line, in pixels.
 * @param spaceAfter - space below the paragraph, in pixels.
 * @returns the block height, never negative.
 */
export function paragraphLineHeight(
  lineCount: number,
  fontSize: number,
  leading: number,
  spaceAfter: number,
): number {
  if (!(lineCount > 0)) return 0
  return lineCount * lineHeightFor(fontSize, leading) + (spaceAfter > 0 ? spaceAfter : 0)
}

/**
 * Largest whole-pixel font size in `[min, max]` at which `text` fits inside
 * `maxWidth` x `maxHeight`, found by binary search over the injected
 * `measure`.
 *
 * `measure` reports the drawn extent of the whole text block at a size,
 * including its own wrapping and line spacing. A size fits when both extents
 * are within the box, edges inclusive. `min` is rounded up and `max` down to
 * whole pixels; when the range is empty, or even `min` overflows, the clamped
 * `min` is returned so the caller can decide to shrink further or clip. A
 * non-positive or non-finite box admits no size and also returns that minimum.
 *
 * @param text - text to fit.
 * @param maxWidth - box width in pixels.
 * @param maxHeight - box height in pixels.
 * @param fontFamily - family whose metrics the caller's `measure` reports; the
 *   search itself is metric-agnostic, so it never reads the family.
 * @param measure - extent of `text` drawn at a given font size.
 * @param min - smallest font size considered, in pixels.
 * @param max - largest font size considered, in pixels.
 * @returns the fitting font size, or the clamped `min` when nothing fits.
 */
export function fitFontSize(
  text: string,
  maxWidth: number,
  maxHeight: number,
  fontFamily: string,
  measure: (text: string, size: number) => { width: number; height: number },
  min = 6,
  max = 200,
): number {
  // The family names the metrics behind `measure`; a real caller builds that
  // measurer per family, so the search has nothing to add.
  void fontFamily
  const lowest = Math.max(0, Math.ceil(min))
  const highest = Math.floor(max)
  if (!(highest >= lowest)) return lowest
  if (!(maxWidth > 0) || !(maxHeight > 0)) return lowest
  const fits = (size: number): boolean => {
    const extent = measure(text, size)
    return extent.width <= maxWidth && extent.height <= maxHeight
  }
  let low = lowest
  let high = highest
  let best = lowest
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    if (fits(middle)) {
      best = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return best
}
