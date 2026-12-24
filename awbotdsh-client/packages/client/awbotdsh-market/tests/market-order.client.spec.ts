/**
 * 插件广场的排序、合并与退避：GitHub releases 排最前，同插件只保留一行，顺序稳定。
 */
import { describe, expect, it } from 'vitest'
import { marketKey, mergeMarketRows, nextRetryDelay, sortMarketRows, sourceRank } from '../src/client/market-order.ts'

const row = (name: string, source?: string, owner?: string) => ({
  name,
  ...(source === undefined ? {} : { source }),
  ...(owner ? { owner } : {}),
})

describe('market row ordering', () => {
  it('ranks github releases first, then catalog entries, then skillhub', () => {
    expect(sourceRank('github-releases')).toBeLessThan(sourceRank('bundled'))
    expect(sourceRank('bundled')).toBe(sourceRank('remote'))
    expect(sourceRank('skillhub')).toBeGreaterThan(sourceRank('remote'))
    expect(sourceRank(undefined)).toBe(sourceRank('bundled'))
  })

  it('keeps the incoming order inside one source rank', () => {
    const rows = [row('c', 'bundled'), row('a', 'github-releases'), row('b', 'bundled')]
    expect(sortMarketRows(rows).map(item => item.name)).toEqual(['a', 'c', 'b'])
  })

  it('lets github data replace the same plugin instead of duplicating it', () => {
    const bundled = [row('@acme/one', 'bundled'), row('@acme/two', 'bundled', 'acme')]
    const github = [row('@acme/one', 'github-releases'), row('@acme/three', 'github-releases')]
    const merged = mergeMarketRows(bundled, github)
    expect(merged.map(item => `${item.name}:${item.source}`)).toEqual([
      '@acme/one:github-releases',
      '@acme/three:github-releases',
      '@acme/two:bundled',
    ])
    expect(marketKey(row('@acme/two', undefined, 'acme'))).not.toBe(marketKey(row('@acme/two')))
  })

  it('never downgrades a row to a lower-priority source', () => {
    const merged = mergeMarketRows([row('@acme/one', 'github-releases')], [row('@acme/one', 'bundled')])
    expect(merged).toEqual([row('@acme/one', 'github-releases')])
  })

  it('backs off exponentially and caps at the configured minutes', () => {
    expect(nextRetryDelay(0, 5)).toBe(10_000)
    expect(nextRetryDelay(1, 5)).toBe(20_000)
    expect(nextRetryDelay(3, 5)).toBe(80_000)
    expect(nextRetryDelay(20, 5)).toBe(300_000)
    expect(nextRetryDelay(-1, 1)).toBe(10_000)
  })
})
