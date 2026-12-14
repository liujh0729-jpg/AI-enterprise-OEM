/**
 * 域隔离静态检查：知识库是独立 tsconfig 子工程（rootDir 限定在 `src/knowledge`），
 * 不能反向 import `src/shared`；因此同源实现的复制放在 `src/shared`，
 * 非知识域一律从 shared 取用，知识域继续用自己的副本。
 *
 * 这里守住前一半：知识域以外的源码不得再 import `knowledge/narrow`
 * 或 `knowledge/device-binding`。后一半（知识域不得 import shared）由
 * `src/knowledge/tsconfig.json` 的 rootDir 在编译期保证。
 */
import { readdir, readFile } from 'node:fs/promises'
import { join, posix, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const pluginRoot = fileURLToPath(new URL('../..', import.meta.url))
const srcRoot = join(pluginRoot, 'src')

/** 知识域目录：只有它自己可以 import 这两个模块。 */
const KNOWLEDGE_DIR = 'src/knowledge/'

/** 被复制到 shared 的知识域模块（`src/shared` 下同名文件是公共副本）。 */
const DUPLICATED = [
  { name: 'narrow', shared: 'src/shared/narrow.ts', knowledge: 'src/knowledge/narrow.ts' },
  { name: 'device-binding', shared: 'src/shared/device-binding.ts', knowledge: 'src/knowledge/device-binding.ts' },
]

/**
 * 插件入口是唯一的装配例外：它把宿主作用域登记给知识侧的 device-binding 副本，
 * 这一行随知识中心装配一起演进，不在本次域隔离范围内。除它以外，非知识域
 * 源码不得再出现这两个模块的 import。
 */
const ASSEMBLY_ENTRY = 'src/index.ts'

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

function exportedNames (source: string): string[] {
  const pattern = /export\s+(?:declare\s+)?(?:async\s+)?(?:function|const|let|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g
  return [...source.matchAll(pattern)].map(match => match[1]!).sort()
}

describe('knowledge domain isolation', () => {
  it('keeps knowledge/narrow and knowledge/device-binding out of non-knowledge sources', async () => {
    const offenders: string[] = []
    for (const file of await sourceFiles(srcRoot)) {
      const path = repoPath(file)
      if (path.startsWith(KNOWLEDGE_DIR) || path === ASSEMBLY_ENTRY) continue
      const source = await readFile(file, 'utf8')
      for (const specifier of importSpecifiers(source)) {
        const resolved = resolveSpecifier(file, specifier)
        for (const module of DUPLICATED) {
          const target = `${KNOWLEDGE_DIR}${module.name}`
          if (resolved === target || resolved.startsWith(`${target}.`)) {
            offenders.push(`${path} -> ${specifier}`)
          }
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('keeps the shared copies API-compatible with their knowledge originals', async () => {
    for (const module of DUPLICATED) {
      const shared = exportedNames(await readFile(join(pluginRoot, module.shared), 'utf8'))
      const knowledge = exportedNames(await readFile(join(pluginRoot, module.knowledge), 'utf8'))
      expect(shared, `${module.shared} 与 ${module.knowledge} 的导出面已分叉`).toEqual(knowledge)
    }
  })
})
