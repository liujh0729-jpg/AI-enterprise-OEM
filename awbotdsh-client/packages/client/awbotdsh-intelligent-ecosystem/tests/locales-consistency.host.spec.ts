import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/** 解析 'key': value 形式的字典条目，按 zh/en 对象分段统计，同时暴露重复键。 */
function parseDictionaries (source: string): Record<string, { keys: string[]; duplicates: string[] }> {
  const lines = source.split('\n')
  const starts: Array<{ lang: string; index: number }> = []
  lines.forEach((line, index) => {
    const match = /^\s*(?:export const |var )(zh|en)\b/.exec(line)
    if (match?.[1]) starts.push({ lang: match[1], index })
  })
  const result: Record<string, { keys: string[]; duplicates: string[] }> = {}
  starts.forEach((start, position) => {
    const nextStart = starts[position + 1]?.index ?? lines.length
    // 字典在 satisfies 行结束；之后的 declare module 块不是字典内容。
    const satisfiesAt = lines.findIndex((line, index) => index > start.index && index < nextStart && /satisfies\b/.test(line))
    const end = satisfiesAt >= 0 ? satisfiesAt : nextStart
    const seen = new Set<string>()
    const duplicates: string[] = []
    for (let index = start.index + 1; index < end; index += 1) {
      const match = /^\s*'([^']+)':/.exec(lines[index] ?? '')
      if (!match?.[1]) continue
      if (seen.has(match[1])) duplicates.push(match[1])
      seen.add(match[1])
    }
    result[start.lang] = { keys: [...seen], duplicates }
  })
  return result
}

function packageRoot (): string {
  const candidate = [resolve(process.cwd()), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem')]
    .find((item) => existsSync(join(item, 'panel/locales.ts')))
  if (!candidate) throw new Error('package root not found')
  return candidate
}

describe('locale dictionaries', () => {
  for (const file of ['panel/locales.ts', 'src/client/locales.ts']) {
    it(`${file}: zh and en define the same keys without duplicates`, async () => {
      const dictionaries = parseDictionaries(await readFile(join(packageRoot(), file), 'utf8'))
      expect(dictionaries.zh, 'zh dictionary').toBeDefined()
      expect(dictionaries.en, 'en dictionary').toBeDefined()
      expect(dictionaries.zh?.duplicates).toEqual([])
      expect(dictionaries.en?.duplicates).toEqual([])
      const zh = new Set(dictionaries.zh?.keys ?? [])
      const en = new Set(dictionaries.en?.keys ?? [])
      expect([...zh].filter((key) => !en.has(key))).toEqual([])
      expect([...en].filter((key) => !zh.has(key))).toEqual([])
    })
  }

  // 营销面板的字典是浏览器脚本（marketing-locales.js），同样要求 zh/en 键集合一致且无重复。
  it('panel/marketing-locales.js: zh and en define the same keys without duplicates', async () => {
    const dictionaries = parseDictionaries(await readFile(join(packageRoot(), 'panel/marketing-locales.js'), 'utf8'))
    expect(dictionaries.zh, 'zh dictionary').toBeDefined()
    expect(dictionaries.en, 'en dictionary').toBeDefined()
    expect(dictionaries.zh?.duplicates).toEqual([])
    expect(dictionaries.en?.duplicates).toEqual([])
    const zh = new Set(dictionaries.zh?.keys ?? [])
    const en = new Set(dictionaries.en?.keys ?? [])
    expect([...zh].filter((key) => !en.has(key))).toEqual([])
    expect([...en].filter((key) => !zh.has(key))).toEqual([])
  })
})
