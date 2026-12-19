/**
 * Adaptive element relocation for the managed browser.
 *
 * When a page re-renders, ids, classes and DOM depth often change while the
 * element keeps its role, label and nearby text. The page reports a bounded
 * fingerprint of each element it matched; this module scores fresh candidates
 * against that fingerprint so a repeated action can find the element again
 * instead of failing on one stale selector.
 *
 * The scoring follows the idea used by Scrapling's adaptive selector: compare
 * tag, text, attributes, structural path and parent, then average the ratios
 * into a percentage. Extraction runs in the page; the decision runs here, in
 * typed TypeScript.
 */

/** Maximum characters kept from one attribute value. */
export const MAX_ATTRIBUTE_CHARS = 200
/** Maximum characters kept from element text. */
export const MAX_TEXT_CHARS = 200
/** Maximum structural path segments kept. */
export const MAX_PATH_SEGMENTS = 6
/** Minimum score accepted as the relocated element. */
export const RELOCATION_THRESHOLD = 40

/** Bounded properties that identify one element across page re-renders. */
export interface ElementFingerprint {
  readonly tag: string
  readonly attributes: Readonly<Record<string, string>>
  readonly text: string
  readonly path: readonly string[]
  readonly parentTag: string
}

/** One candidate returned from the page together with a selector that resolves it. */
export interface RelocationCandidate {
  readonly selector: string
  readonly fingerprint: ElementFingerprint
}

/** Ranked relocation result: the candidate selector and its similarity percentage. */
export interface RankedRelocation {
  readonly selector: string
  readonly score: number
}

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value
}

function textField(value: unknown): string {
  return typeof value === 'string' ? clip(value.replace(/\s+/g, ' ').trim(), MAX_TEXT_CHARS) : ''
}

/**
 * Validate and bound one fingerprint received from the page.
 * @param value - Untrusted CDP JSON value.
 * @returns The fingerprint, or undefined when the payload is malformed.
 */
export function parseFingerprint(value: unknown): ElementFingerprint | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const source = value as Record<string, unknown>
  const tag = typeof source.tag === 'string' ? source.tag.toLowerCase().slice(0, 50) : ''
  if (!tag) return undefined
  const attributes: Record<string, string> = {}
  const rawAttributes = source.attributes
  if (typeof rawAttributes === 'object' && rawAttributes !== null && !Array.isArray(rawAttributes)) {
    for (const [key, raw] of Object.entries(rawAttributes as Record<string, unknown>)) {
      if (Object.keys(attributes).length >= 12) break
      if (typeof raw !== 'string' || !raw.trim()) continue
      attributes[clip(key, 50)] = clip(raw.trim(), MAX_ATTRIBUTE_CHARS)
    }
  }
  const path = Array.isArray(source.path)
    ? source.path.filter((part): part is string => typeof part === 'string' && part !== '')
      .slice(-MAX_PATH_SEGMENTS)
      .map(part => clip(part, 120))
    : []
  return {
    tag,
    attributes,
    text: textField(source.text),
    path,
    parentTag: typeof source.parentTag === 'string' ? source.parentTag.toLowerCase().slice(0, 50) : '',
  }
}

/**
 * Validate one candidate list received from the page.
 * @param value - Untrusted CDP JSON value.
 * @returns Well-formed candidates with a non-empty selector.
 */
export function parseCandidates(value: unknown): RelocationCandidate[] {
  if (!Array.isArray(value)) return []
  const candidates: RelocationCandidate[] = []
  for (const item of value.slice(0, 500)) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const source = item as Record<string, unknown>
    const selector = typeof source.selector === 'string' ? source.selector.slice(0, 2000) : ''
    const fingerprint = parseFingerprint(source.fingerprint)
    if (!selector || fingerprint === undefined) continue
    candidates.push({ selector, fingerprint })
  }
  return candidates
}

function ratio(left: string, right: string): number {
  const a = left.slice(0, 400)
  const b = right.slice(0, 400)
  if (a === b) return 1
  if (a === '' || b === '') return 0
  let previous = new Array<number>(b.length + 1).fill(0)
  for (let i = 1; i <= a.length; i += 1) {
    const current = new Array<number>(b.length + 1).fill(0)
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = a[i - 1] === b[j - 1]
        ? (previous[j - 1] ?? 0) + 1
        : Math.max(previous[j] ?? 0, current[j - 1] ?? 0)
    }
    previous = current
  }
  return (2 * (previous[b.length] ?? 0)) / (a.length + b.length)
}

function attributeSimilarity(original: Readonly<Record<string, string>>, candidate: Readonly<Record<string, string>>): number {
  const originalKeys = Object.keys(original)
  const candidateKeys = Object.keys(candidate)
  if (originalKeys.length === 0) return candidateKeys.length === 0 ? 1 : 0
  let score = 0
  for (const key of originalKeys) score += ratio(original[key] ?? '', candidate[key] ?? '')
  // Extra candidate attributes lower the score instead of inflating a short denominator.
  return score / Math.max(originalKeys.length, candidateKeys.length)
}

/**
 * Score how closely a candidate matches a stored fingerprint.
 * @param original - Stored fingerprint.
 * @param candidate - Fresh element fingerprint.
 * @returns Percentage 0-100, rounded to two decimals.
 */
export function similarity(original: ElementFingerprint, candidate: ElementFingerprint): number {
  let score = 0
  let checks = 0
  score += original.tag === candidate.tag ? 1 : 0
  checks += 1
  if (original.text) {
    score += ratio(original.text, candidate.text)
    checks += 1
  }
  score += attributeSimilarity(original.attributes, candidate.attributes)
  checks += 1
  score += ratio(original.path.join('/'), candidate.path.join('/'))
  checks += 1
  if (original.parentTag) {
    score += ratio(original.parentTag, candidate.parentTag)
    checks += 1
  }
  return Math.round((score / checks) * 10_000) / 100
}

/**
 * Rank relocation candidates against a stored fingerprint.
 * @param original - Stored fingerprint.
 * @param candidates - Candidates extracted from the current page.
 * @param threshold - Minimum accepted percentage.
 * @returns Descending results at or above the threshold, one per selector.
 */
export function rankRelocation(
  original: ElementFingerprint,
  candidates: readonly RelocationCandidate[],
  threshold: number = RELOCATION_THRESHOLD,
): RankedRelocation[] {
  const seen = new Set<string>()
  const ranked: RankedRelocation[] = []
  for (const candidate of candidates) {
    if (seen.has(candidate.selector)) continue
    const score = similarity(original, candidate.fingerprint)
    if (score < threshold) continue
    seen.add(candidate.selector)
    ranked.push({ selector: candidate.selector, score })
  }
  return ranked.sort((left, right) => right.score - left.score)
}
