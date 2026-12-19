/**
 * Character budgets and chunking for page content handed to a model.
 *
 * Adapted from Firecrawl's input shaping: a token budget is applied as a
 * character bound, text is cut at a natural boundary instead of mid-token,
 * and long documents are split into overlapping chunks. No tokenizer is
 * bundled, so a budget is characters and the estimate stays conservative.
 */

/** Rough characters per token used to turn a token budget into characters. */
export const CHARS_PER_TOKEN = 3
/** Default overlap between consecutive chunks, in characters. */
export const DEFAULT_OVERLAP = 200

/** One chunk of a longer document. */
export interface TextChunk {
  readonly index: number
  readonly text: string
  readonly start: number
  readonly end: number
}

/**
 * The last position in `text` up to `limit` that does not split a word,
 * sentence, or surrogate pair.
 * @param text - Source text.
 * @param limit - Maximum end offset.
 * @returns End offset, never inside a surrogate pair.
 */
export function boundaryAt(text: string, limit: number): number {
  if (limit >= text.length) return text.length
  const window = text.slice(0, limit)
  const newline = window.lastIndexOf('\n')
  if (newline > limit * 0.5) return newline + 1
  const sentence = Math.max(window.lastIndexOf('。'), window.lastIndexOf('. '), window.lastIndexOf('！'), window.lastIndexOf('!'), window.lastIndexOf('？'), window.lastIndexOf('?'))
  if (sentence > limit * 0.5) return sentence + 1
  const space = Math.max(window.lastIndexOf(' '), window.lastIndexOf('\t'))
  if (space > limit * 0.5) return space + 1
  const code = text.charCodeAt(limit - 1)
  return code >= 0xd8_00 && code <= 0xdb_ff ? limit - 1 : limit
}

/**
 * Bound text to a character budget at a natural boundary.
 * @param text - Source text.
 * @param maxChars - Character budget.
 * @returns The kept prefix and whether anything was dropped.
 */
export function fitText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (maxChars < 0) return { text: '', truncated: text.length > 0 }
  if (text.length <= maxChars) return { text, truncated: false }
  const end = Math.max(0, boundaryAt(text, maxChars))
  return { text: text.slice(0, end).trimEnd(), truncated: true }
}

/**
 * Split text into chunks of at most `maxChars` characters that overlap by
 * `overlap` characters, cutting at boundaries. A chunk shorter than the
 * overlap still advances, so the loop always terminates.
 * @param text - Source text.
 * @param maxChars - Maximum characters per chunk.
 * @param overlap - Characters repeated at the start of the next chunk.
 * @returns Chunks in source order; empty for empty text.
 */
export function chunkText(text: string, maxChars: number, overlap: number = DEFAULT_OVERLAP): TextChunk[] {
  const size = Math.max(1, Math.floor(maxChars))
  const repeated = Math.max(0, Math.min(Math.floor(overlap), size - 1))
  const chunks: TextChunk[] = []
  let start = 0
  while (start < text.length) {
    const limit = Math.min(text.length, start + size)
    const end = limit >= text.length ? text.length : Math.max(start + 1, boundaryAt(text, limit))
    chunks.push({ index: chunks.length, text: text.slice(start, end), start, end })
    if (end >= text.length) break
    // The next chunk repeats the tail of this one, but always advances.
    start = Math.max(start + 1, end - repeated)
  }
  return chunks
}
