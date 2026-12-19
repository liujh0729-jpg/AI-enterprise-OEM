import { describe, expect, it } from 'vitest'
import {
  dedupeRows,
  filterTable,
  formatTable,
  parseTable,
  tableStats,
  transposeTable,
} from '../../src/daily/office/table-tools.ts'

describe('parseTable', () => {
  it('parses CSV with quoted cells and "" escapes', () => {
    const table = parseTable('name,note\n"a,b","say ""hi"""\n')
    expect(table.columns).toBe(2)
    expect(table.rows).toEqual([['name', 'note'], ['a,b', 'say "hi"']])
  })

  it('keeps empty cells and pads rows to the widest one', () => {
    const table = parseTable('a,,c\n1\n,2,')
    expect(table.columns).toBe(3)
    expect(table.rows).toEqual([['a', '', 'c'], ['1', '', ''], ['', '2', '']])
  })

  it('parses TSV when the text contains tabs', () => {
    const table = parseTable('a\tb\n1\t2')
    expect(table.rows).toEqual([['a', 'b'], ['1', '2']])
  })

  it('parses a Markdown table and drops the separator row', () => {
    const table = parseTable('| a | b |\n| --- | :---: |\n| 1 | 2 |\n|---|---|\n')
    expect(table.rows).toEqual([['a', 'b'], ['1', '2']])
  })

  it('unescapes Markdown pipes', () => {
    const table = parseTable('| k |\n| --- |\n| a \\| b |', 'markdown')
    expect(table.rows).toEqual([['k'], ['a | b']])
  })

  it('detects Markdown, TSV and CSV automatically', () => {
    expect(parseTable('| x |\n| --- |\n| 1 |').rows).toEqual([['x'], ['1']])
    expect(parseTable('x\ty').rows).toEqual([['x', 'y']])
    expect(parseTable('x,y').rows).toEqual([['x', 'y']])
  })

  it('returns an empty table for empty input', () => {
    expect(parseTable('')).toEqual({ rows: [], columns: 0 })
    expect(parseTable('  \n\t\n')).toEqual({ rows: [], columns: 0 })
  })

  it('drops trailing all-empty rows but keeps interior ones', () => {
    expect(parseTable('a,b\n1,2\n,\n,\n').rows).toEqual([['a', 'b'], ['1', '2']])
    expect(parseTable('a,b\n1,2\n,\n3,4\n').rows).toEqual([['a', 'b'], ['1', '2'], ['', ''], ['3', '4']])
  })

  it('truncates oversized input instead of throwing', () => {
    const longCell = 'x'.repeat(12000)
    const manyColumns = Array.from({ length: 250 }, (_, i) => `c${i}`).join(',')
    const manyRows = Array.from({ length: 2500 }, () => 'r').join('\n')

    const wide = parseTable(manyColumns)
    expect(wide.columns).toBe(200)
    expect(wide.rows[0]).toHaveLength(200)

    const tall = parseTable(manyRows)
    expect(tall.rows).toHaveLength(2000)

    const cell = parseTable(longCell)
    expect(cell.rows[0]?.[0]).toHaveLength(10000)
  })
})

describe('formatTable', () => {
  it('formats Markdown with a header and separator row', () => {
    const text = formatTable({ rows: [['a', 'b'], ['1', '2']], columns: 2 }, 'markdown')
    expect(text).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |')
  })

  it('escapes Markdown pipes and newlines', () => {
    const text = formatTable({ rows: [['a|b', 'x\ny']], columns: 2 }, 'markdown')
    expect(text).toBe('| a\\|b | x<br>y |\n| --- | --- |')
  })

  it('quotes CSV cells containing delimiters, quotes or newlines', () => {
    const text = formatTable({ rows: [['a,b', 'say "hi"', 'x\ny', 'plain']], columns: 4 }, 'csv')
    expect(text).toBe('"a,b","say ""hi""","x\ny",plain')
  })

  it('pads irregular rows before formatting', () => {
    expect(formatTable({ rows: [['a', 'b'], ['1']], columns: 1 }, 'tsv')).toBe('a\tb\n1\t')
  })

  it('round-trips through parseTable', () => {
    const source = { rows: [['h1', 'h2'], ['a,b', 'c"d'], ['', 'e\nf']], columns: 2 }
    for (const format of ['csv', 'tsv'] as const) {
      expect(parseTable(formatTable(source, format), format).rows).toEqual(source.rows)
    }
    const markdown = parseTable(formatTable(source, 'markdown'), 'markdown')
    // Markdown 单元格内的换行按规范写成 <br>，解析回来保留的是该转义形式。
    expect(markdown.rows).toEqual([['h1', 'h2'], ['a,b', 'c"d'], ['', 'e<br>f']])
  })
})

describe('tableStats', () => {
  it('stats numeric and text columns over data rows only', () => {
    const table = parseTable('name,score\na,10\nb,20\na,')
    const [name, score] = tableStats(table)
    expect(name).toMatchObject({ index: 0, header: 'name', filled: 3, unique: 2, numeric: 0 })
    expect(name?.min).toBeUndefined()
    expect(score).toMatchObject({ index: 1, header: 'score', filled: 2, unique: 2, numeric: 2, min: 10, max: 20, sum: 30, average: 15 })
  })

  it('treats a column with non-numeric cells as text', () => {
    const [stats] = tableStats(parseTable('v\n1\nn/a'))
    expect(stats).toMatchObject({ filled: 2, numeric: 1 })
    expect(stats?.sum).toBeUndefined()
  })

  it('returns no stats for an empty table', () => {
    expect(tableStats({ rows: [], columns: 0 })).toEqual([])
  })
})

describe('dedupeRows', () => {
  it('keeps the header and first occurrences', () => {
    const result = dedupeRows(parseTable('h\n1\n2\n1\n2\n3'))
    expect(result.table.rows).toEqual([['h'], ['1'], ['2'], ['3']])
    expect(result.removed).toBe(2)
  })

  it('compares whole rows, not single cells', () => {
    const result = dedupeRows(parseTable('a,b\n1,2\n1,3\n1,2'))
    expect(result.table.rows).toEqual([['a', 'b'], ['1', '2'], ['1', '3']])
    expect(result.removed).toBe(1)
  })
})

describe('transposeTable', () => {
  it('swaps rows and columns', () => {
    const result = transposeTable(parseTable('a,b,c\n1,2,3'))
    expect(result.rows).toEqual([['a', '1'], ['b', '2'], ['c', '3']])
    expect(result.columns).toBe(2)
  })

  it('fills missing cells with empty strings', () => {
    const result = transposeTable({ rows: [['a', 'b'], ['1']], columns: 2 })
    expect(result.rows).toEqual([['a', '1'], ['b', '']])
  })

  it('returns an empty table for empty input', () => {
    expect(transposeTable({ rows: [], columns: 0 })).toEqual({ rows: [], columns: 0 })
  })
})

describe('filterTable', () => {
  const table = parseTable('name,city\nalice,Paris\nBob,paris\ncarol,Rome')

  it('matches case-insensitively across all columns and keeps the header', () => {
    const result = filterTable(table, 'PARIS')
    expect(result.rows).toEqual([['name', 'city'], ['alice', 'Paris'], ['Bob', 'paris']])
    expect(result.columns).toBe(2)
  })

  it('restricts matching to a 1-based column', () => {
    expect(filterTable(table, 'paris', 2).rows).toHaveLength(3)
    expect(filterTable(table, 'paris', 1).rows).toEqual([['name', 'city']])
  })

  it('returns only the header when nothing matches', () => {
    expect(filterTable(table, 'zzz').rows).toEqual([['name', 'city']])
  })
})
