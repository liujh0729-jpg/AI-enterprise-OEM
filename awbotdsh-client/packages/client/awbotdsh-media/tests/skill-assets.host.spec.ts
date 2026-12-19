/**
 * 随包技能资料完整性：注册进 skills 的两个入口页（video-code-studio、reav）
 * 都保留 SKILL.md 与许可证，且入口页里以相对路径引用的手册和脚本真实存在。
 * 只读文件，不加载插件。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const assets = fileURLToPath(new URL('../skill-assets/', import.meta.url))

/**
 * 入口页里 Markdown 链接引用的相对文件路径。
 * 正文里的 `$S/x.py` 等上游参考脚本不随包分发（能力由 TS 工具实现），不算引用。
 */
function referencedPaths(entry: string, text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(/\]\((\.\/[^)#\s]+)\)/g)) found.add(match[1] as string)
  return [...found].map(path => resolve(entry, path))
}

describe('bundled video skill assets', () => {
  it.each(['video-code-studio', 'reav'])('%s keeps its entry and referenced resources', (folder) => {
    const entry = join(assets, folder)
    const skillFile = join(entry, 'SKILL.md')
    expect(existsSync(skillFile)).toBe(true)
    const missing = referencedPaths(entry, readFileSync(skillFile, 'utf8')).filter(path => !existsSync(path))
    expect(missing, `missing resources referenced by ${folder}/SKILL.md`).toEqual([])
  })

  it('keeps the upstream attribution notices', () => {
    expect(readFileSync(join(assets, 'video-code-studio', 'NOTICE'), 'utf8')).toMatch(/rea-video/)
    expect(readFileSync(join(assets, 'reav', 'LICENSE'), 'utf8')).toMatch(/MIT License/)
  })
})
