import { describe, expect, it } from 'vitest'
import { convertDevText, parseCsvText } from '../../src/daily/office/dev-text.ts'

describe('dev text tools', () => {
  it('formats and minifies JSON', () => {
    expect(convertDevText('{"a":1,"b":[2,3]}', 'json', 'json').text).toBe('{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}')
    expect(convertDevText('{"a":1}', 'json', 'json', { pretty: false }).text).toBe('{"a":1}')
  })

  it('converts JSON arrays to JSONL and back', () => {
    const jsonl = convertDevText('[{"a":1},{"a":2}]', 'json', 'jsonl')
    expect(jsonl.text).toBe('{"a":1}\n{"a":2}')
    expect(jsonl.items).toBe(2)
    expect(JSON.parse(convertDevText(jsonl.text, 'jsonl', 'json').text)).toEqual([{ a: 1 }, { a: 2 }])
  })

  it('converts JSON to CSV and Markdown tables', () => {
    const rows = '[{"name":"甲","score":10},{"name":"乙","score":20}]'
    expect(convertDevText(rows, 'json', 'csv').text).toBe('name,score\n甲,10\n乙,20')
    expect(convertDevText(rows, 'json', 'markdown').text).toBe('| name | score |\n| --- | --- |\n| 甲 | 10 |\n| 乙 | 20 |')
  })

  it('parses Markdown and CSV back to records', () => {
    const csv = 'name,note\n"a,b","say ""hi"""'
    expect(parseCsvText(csv)).toEqual([['name', 'note'], ['a,b', 'say "hi"']])
    const markdown = '| name | note |\n| --- | --- |\n| 甲 | x \\| y |'
    const json = JSON.parse(convertDevText(markdown, 'markdown', 'json').text) as Array<Record<string, string>>
    expect(json[0]).toEqual({ name: '甲', note: 'x | y' })
  })

  it('converts text lines to records and back', () => {
    const jsonl = convertDevText('第一行\n第二行\n', 'lines', 'jsonl')
    expect(jsonl.text).toBe('{"line":"第一行"}\n{"line":"第二行"}')
    expect(convertDevText(jsonl.text, 'jsonl', 'lines').text).toBe('第一行\n第二行')
  })

  it('reports parse errors and flags oversized input without losing data', () => {
    expect(() => convertDevText('not json', 'json', 'csv')).toThrow('JSON 解析失败')
    expect(() => convertDevText('{"a":1}\nbad', 'jsonl', 'json')).toThrow('第 2 行不是合法 JSON')
    expect(() => convertDevText('| a |\n| b |', 'markdown', 'json')).toThrow('分隔行')
    const huge = `{"a":"${'x'.repeat(1024 * 1024 + 10)}"}`
    const result = convertDevText(huge, 'json', 'json')
    expect(result.truncated).toBe(true)
    expect(JSON.parse(result.text)).toEqual(JSON.parse(huge))
  })
})
