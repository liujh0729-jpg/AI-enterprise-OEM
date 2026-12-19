/**
 * Operator registry and F3 search ranking.
 *
 * An operator is a named command with an optional category and a `run`
 * callback. The registry is a plain value (no module singleton): the caller
 * owns the list and passes it to the search panel.
 */

export interface OperatorDefinition {
  readonly id: string
  readonly label: string
  readonly category?: string
  readonly description?: string
  readonly run?: () => void
}

/** One scored search hit. */
export interface OperatorMatch {
  readonly operator: OperatorDefinition
  readonly score: number
  readonly positions: readonly number[]
}

/**
 * Subsequence match of `query` inside `text`, case-insensitive.
 * Returns matched character positions, or null when the query is not a subsequence.
 */
export function fuzzyPositions(query: string, text: string): number[] | null {
  if (!query) return []
  const haystack = text.toLowerCase()
  const needle = query.toLowerCase()
  const positions: number[] = []
  let cursor = 0
  for (const char of needle) {
    const found = haystack.indexOf(char, cursor)
    if (found < 0) return null
    positions.push(found)
    cursor = found + 1
  }
  return positions
}

/**
 * Score a match: an anchored prefix ranks highest, consecutive characters and
 * word starts add weight, and gaps between matched characters subtract it.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const positions = fuzzyPositions(query, text)
  if (!positions) return null
  if (positions.length === 0) return 1
  const lower = text.toLowerCase()
  let score = positions[0] === 0 ? 100 : 0
  let previous = -1
  positions.forEach((position) => {
    score += 10
    if (position === previous + 1) score += 15
    if (position === 0 || /[\s\-_.]/.test(lower[position - 1] ?? '')) score += 10
    if (previous >= 0 && position > previous + 1) score -= 2 * (position - previous - 1)
    previous = position
  })
  // Shorter labels are more specific for the same match.
  return score - text.length * 0.01
}

/** Rank operators for the F3 panel: label first, then category and description. */
export function searchOperators(
  operators: readonly OperatorDefinition[],
  query: string,
  limit = 12,
): OperatorMatch[] {
  const trimmed = query.trim()
  const matches: OperatorMatch[] = []
  for (const operator of operators) {
    const labelScore = fuzzyScore(trimmed, operator.label)
    const positions = labelScore === null ? null : fuzzyPositions(trimmed, operator.label)
    let score = labelScore
    if (score === null) {
      const categoryScore = operator.category ? fuzzyScore(trimmed, operator.category) : null
      const descriptionScore = operator.description ? fuzzyScore(trimmed, operator.description) : null
      const best = Math.max(categoryScore ?? -Infinity, descriptionScore ?? -Infinity)
      score = Number.isFinite(best) ? best - 20 : null
    }
    if (score === null) continue
    matches.push({ operator, score, positions: positions ?? [] })
  }
  matches.sort((a, b) => b.score - a.score || a.operator.label.localeCompare(b.operator.label))
  return matches.slice(0, limit)
}

/** Group ranked matches by category, preserving rank order inside each group. */
export function groupByCategory(matches: readonly OperatorMatch[]): { category: string; items: OperatorMatch[] }[] {
  const groups: { category: string; items: OperatorMatch[] }[] = []
  for (const match of matches) {
    const category = match.operator.category ?? ''
    const group = groups.find(item => item.category === category)
    if (group) group.items.push(match)
    else groups.push({ category, items: [match] })
  }
  return groups
}

/** An immutable registry: `add` returns a new list and replaces duplicate ids. */
export function registerOperator(
  operators: readonly OperatorDefinition[],
  operator: OperatorDefinition,
): OperatorDefinition[] {
  const index = operators.findIndex(item => item.id === operator.id)
  if (index < 0) return [...operators, operator]
  const next = operators.slice()
  next[index] = operator
  return next
}
