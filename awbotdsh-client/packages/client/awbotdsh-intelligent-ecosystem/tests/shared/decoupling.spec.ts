/**
 * 域隔离静态检查：知识库是独立 tsconfig 子工程（`src/knowledge/tsconfig.json`），
 * 它的 rootDir 上提到 `src`，以便把 `src/shared` 的公共实现纳入同一编译。
 *
 * 这里守住两件事：知识域以外的源码不得 import `knowledge/narrow`，
 * 知识域的受限模块也不得在知识域之外出现；设备绑定已收敛到 shared 的唯一实现，
 * 不再有 `knowledge/device-binding` 副本。
 */
import { readdir, readFile } from 'node:fs/promises'
import { join, posix, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const pluginRoot = fileURLToPath(new URL('../..', import.meta.url))
const srcRoot = join(pluginRoot, 'src')

/** 知识域目录：只有它自己可以 import 这些内部模块。 */
const KNOWLEDGE_DIR = 'src/knowledge/'

/** 知识域内部模块（仓库内相对路径，不带扩展名）。 */
const KNOWLEDGE_INTERNALS = ['narrow']

/** 源码文件的仓库内相对路径（统一用 `/`，便于与 import 说明符拼接）。 */
function repoPath (file: string): string {
  return relative(pluginRoot, file).split(sep).join('/')
}

async function sourceFiles (dir: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      found.push(...await sourceFiles(full))
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      found.push(full)
    }
  }
  return found
}

/** 静态 import / re-export / 动态 import() 里的字面量说明符。 */
function importSpecifiers (source: string): string[] {
  const specifiers: string[] = []
  const pattern = /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)['"]([^'"]+)['"]/g
  for (const match of source.matchAll(pattern)) specifiers.push(match[1]!)
  return specifiers
}

/** 说明符解析后的仓库内路径（保留扩展名，不做文件系统探测）。 */
function resolveSpecifier (fromFile: string, specifier: string): string {
  return posix.normalize(posix.join(posix.dirname(repoPath(fromFile)), specifier))
}

describe('knowledge domain isolation', () => {
  it('keeps knowledge/narrow out of non-knowledge sources', async () => {
    const offenders: string[] = []
    for (const file of await sourceFiles(srcRoot)) {
      const path = repoPath(file)
      if (path.startsWith(KNOWLEDGE_DIR)) continue
      const source = await readFile(file, 'utf8')
      for (const specifier of importSpecifiers(source)) {
        const resolved = resolveSpecifier(file, specifier)
        for (const name of KNOWLEDGE_INTERNALS) {
          const target = `${KNOWLEDGE_DIR}${name}`
          if (resolved === target || resolved.startsWith(`${target}.`)) {
            offenders.push(`${path} -> ${specifier}`)
          }
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('has no knowledge device-binding copy: shared/device-binding.ts is the only implementation', async () => {
    const files = (await sourceFiles(srcRoot)).map(repoPath)
    expect(files).toContain('src/shared/device-binding.ts')
    expect(files).not.toContain('src/knowledge/device-binding.ts')
    const offenders: string[] = []
    for (const file of await sourceFiles(srcRoot)) {
      const source = await readFile(file, 'utf8')
      for (const specifier of importSpecifiers(source)) {
        if (resolveSpecifier(file, specifier).startsWith(`${KNOWLEDGE_DIR}device-binding`)) {
          offenders.push(`${repoPath(file)} -> ${specifier}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})
