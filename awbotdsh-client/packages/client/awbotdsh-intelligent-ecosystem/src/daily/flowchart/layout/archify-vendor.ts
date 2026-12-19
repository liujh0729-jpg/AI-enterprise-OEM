/**
 * Archify vendor 源码的运行时部署与加载。
 *
 * 打包后的插件只发布 lib/index.js，src/ 下的 .mjs 不在包内，而且 .mjs 被内联进
 * bundle 后 `import.meta.url` 指向 bundle 文件，i18n 的相对 `locales/` 路径会失效。
 * 因此首次使用时把 vendor 目录原样复制到数据目录，再从真实文件路径动态导入。
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dshHome } from '../../../settings.ts'

// 安装包只解包 runtime/（lib/ 留在 asar 内，纯 Node 的 Host 读不到），
// 因此 vendor 源码随 runtime 分发：从包根 runtime/ 读取。
// 源码运行（src/...）与打包运行（lib/index.js）到包根的深度不同，逐级向上找包根。
function packageRoot (): string {
  let dir = fileURLToPath(new URL('.', import.meta.url))
  for (let depth = 0; depth < 6; depth += 1) {
    if (existsSync(join(dir, 'package.json')) && existsSync(join(dir, 'runtime'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return fileURLToPath(new URL('../../../../', import.meta.url))
}

const VENDOR_SOURCE = join(packageRoot(), 'runtime', 'flowchart', 'archify')

/** 部署目录：`$DSH_HOME/awbotdsh-ecosystem/flowchart/archify-vendor/<内容摘要>`。 */
function vendorDir (): string {
  const digest = createHash('sha256')
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(join(dir, entry.name), rel)
      else digest.update(rel).update(readFileSync(join(dir, entry.name)))
    }
  }
  walk(VENDOR_SOURCE, '')
  const root = join(dshHome(), 'awbotdsh-ecosystem', 'flowchart', 'archify-vendor', digest.digest('hex').slice(0, 16))
  if (!existsSync(root)) {
    mkdirSync(dirname(root), { recursive: true })
    cpSync(VENDOR_SOURCE, root, { recursive: true })
    // 复制完成标记放在最后写，半途中断的副本下次会整目录重来。
    writeFileSync(join(root, '.complete'), '')
  }
  return root
}

let deployed: string | undefined

/** vendor 根目录（部署后），供资源文件路径使用。 */
export function archifyVendorRoot (): string {
  deployed ??= vendorDir()
  return deployed
}

/**
 * 从部署后的 vendor 目录加载一个 .mjs 模块。
 * @param relative - 相对 vendor 根的模块路径。
 */
export async function loadArchifyModule<T> (relative: string): Promise<T> {
  return await import(pathToFileURL(join(archifyVendorRoot(), relative)).href) as T
}
