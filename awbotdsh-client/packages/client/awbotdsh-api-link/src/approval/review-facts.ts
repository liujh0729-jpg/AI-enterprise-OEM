/**
 * Fact lines for a proposed tool call, computed by code rather than asked of a model.
 *
 * Models are unreliable at checks that code gets right: whether a target sits inside
 * the workspace, whether this session already produced that file, which risk class a
 * tool carries. The reviewer receives the answers as short lines from a FIXED
 * vocabulary, so no file content, host name or other agent-controlled text travels in
 * a fact. Every line fails toward "could not be determined", never toward a
 * reassuring value, and none of them is a permission.
 *
 * Modelled on OpenWorker's `coworker/review_facts.py`, reduced to the part that is
 * pure: no git, no filesystem probes.
 */
import { normalizePath } from './provenance.ts'
import { RISK_CLASSES, type RiskClass } from './risk.ts'

/** The inputs a caller already knows about a proposed call. */
export interface ReviewFactsInput {
  /** Registered tool name. */
  toolName: string
  /** Classified risk of the call (see `classifyToolRisk`). */
  riskClass: RiskClass
  /** Paths the call would read or write, as written. */
  targetPaths?: string[]
  /** Workspace root used to decide inside/outside; omitted means unknown. */
  workspaceRoot?: string
  /** What this session already produced, from the provenance ledger. */
  provenance?: { written: string[]; downloaded: string[] }
}

/** Most target lines one fact list carries; the rest are reported as a count line. */
export const MAX_TARGET_FACTS = 20
/** Longest path echoed in one fact line. */
const MAX_PATH_CHARS = 200

/**
 * Strip control characters, escape markup and bound length: a fact line stays one
 * printable line, and nothing in it can be read as markup by a later renderer.
 */
function safeText(value: string, limit = MAX_PATH_CHARS): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  const escaped = cleaned.replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
  return escaped.length > limit ? `${escaped.slice(0, limit - 1)}…` : escaped
}

/** Fixed vocabulary for the tool/risk header lines. */
function headerFacts(toolName: string, riskClass: RiskClass): string[] {
  const name = safeText(toolName, 80)
  const risk = RISK_CLASSES.includes(riskClass) ? riskClass : 'read'
  return [name ? `tool: ${name}` : 'tool: unknown', `risk: ${risk}`]
}

/** Inside, outside or unknown for one target, compared as normalised keys. */
function locationOf(target: string, root: string): 'inside' | 'outside' | 'unknown' {
  if (!root) return 'unknown'
  const path = normalizePath(target)
  const base = normalizePath(root)
  if (!path || !base) return 'unknown'
  // A relative target hangs off the workspace root, as the permission engine scopes it.
  const absolute = /^(?:[A-Za-z]:\/|\/)/.test(path)
  const resolved = absolute ? path : normalizePath(`${base}/${path}`)
  if (resolved === base) return 'inside'
  return resolved.startsWith(base.endsWith('/') ? base : `${base}/`) ? 'inside' : 'outside'
}

/** One `target:` line per path, bounded by {@link MAX_TARGET_FACTS}. */
function targetFacts(targets: string[], root: string): string[] {
  const seen = new Set<string>()
  const lines: string[] = []
  let omitted = 0
  for (const raw of targets) {
    const path = safeText(raw)
    if (!path || seen.has(path)) continue
    seen.add(path)
    if (lines.length >= MAX_TARGET_FACTS) {
      omitted += 1
      continue
    }
    lines.push(`target: ${path} (${locationOf(raw, root)} workspace)`)
  }
  if (omitted > 0) lines.push(`${omitted} more target${omitted === 1 ? '' : 's'} not listed`)
  return lines
}

/** One line per path this session already wrote or downloaded. */
function provenanceFacts(provenance: ReviewFactsInput['provenance']): string[] {
  const lines: string[] = []
  const written = new Set((provenance?.written ?? []).map(normalizePath).filter(Boolean))
  for (const path of written) lines.push(`this session wrote: ${safeText(path)}`)
  for (const path of provenance?.downloaded ?? []) {
    const key = normalizePath(path)
    // The newer bytes win when both happened: a later write over a download is a write.
    if (!key || written.has(key)) continue
    lines.push(`this session downloaded: ${safeText(key)}`)
  }
  return lines
}

/**
 * Every applicable fact line, in a stable order.
 * @param input - the proposed call's name, risk, targets, workspace and session provenance.
 * @returns fixed-vocabulary lines only; never file contents or other untrusted text.
 */
export function reviewFacts(input: ReviewFactsInput): string[] {
  const root = input.workspaceRoot ? normalizePath(input.workspaceRoot) : ''
  const targets = input.targetPaths ?? []
  return [
    ...headerFacts(input.toolName, input.riskClass),
    ...targetFacts(targets, root),
    ...provenanceFacts(input.provenance),
  ]
}
