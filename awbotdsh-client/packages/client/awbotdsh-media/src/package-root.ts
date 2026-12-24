/**
 * 插件包内随包资源（assets/、skill-assets/ 等）的包根解析。
 *
 * 源码运行（tsx / vitest）时模块位于 `<pkg>/src/...`，构建产物位于 `<pkg>/lib/index.js`
 * （tsdown 内联，入口是 `lib/index.js`），相对层数不同：从 `import.meta.url` 所在目录
 * 逐级向上探测真实的资源路径，而不是写死相对层数。打包进 asar 后路径仍是
 * `<pkg>/...`，同一套查找照样适用。
 */
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 向上查找的最大层数：src/ 下最深的模块（如 src/tools/aipddcut/）到包根 4 级。 */
const MAX_ASCENT = 6

/** 默认起点：调用方模块所在目录。 */
function defaultStart(): string {
  return dirname(fileURLToPath(import.meta.url))
}

/** 依次给出起点目录及其各级父目录（去重）。 */
function ancestors(start: string): string[] {
  const list: string[] = []
  let dir = resolve(start)
  for (let level = 0; level < MAX_ASCENT; level += 1) {
    if (!list.includes(dir)) list.push(dir)
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return list
}

/**
 * 从起始目录逐级向上查找包含全部标记（均为相对路径）的目录。
 * @param markers - 标记路径片段列表，每个标记都要存在，例如 `[['assets'], ['skill-assets']]`。
 * @param start - 起始目录，默认本模块所在目录；测试可注入临时目录。
 * @returns 命中的目录绝对路径；找不到返回 undefined。
 */
export function findPackageRoot(
  markers: readonly (readonly string[])[],
  start: string = defaultStart(),
): string | undefined {
  return ancestors(start).find(dir => markers.every(segments => existsSync(join(dir, ...segments))))
}

/**
 * 解析插件包根目录：优先找同时含 `assets` 与 `skill-assets` 的目录，
 * 再分别按 `assets` / `skill-assets` 查找。
 * @param start - 起始目录，默认本模块所在目录。
 * @returns 包根目录绝对路径。
 * @throws 找不到任何候选时，错误信息包含尝试过的路径。
 */
export function packageRoot(start: string = defaultStart()): string {
  const markers = [['assets'], ['skill-assets']] as const
  const found = findPackageRoot(markers, start)
    ?? findPackageRoot([['assets']], start)
    ?? findPackageRoot([['skill-assets']], start)
  if (found !== undefined) return found
  throw new Error(`找不到插件包根目录，已尝试：${ancestors(start).join('；')}`)
}

/**
 * 逐级向上查找包内资源，返回真实存在的绝对路径。
 * @param relative - 相对包根的路径片段，例如 `['assets', 'templates', 'template_jianying_10_2']`。
 * @param start - 起始目录，默认本模块所在目录。
 * @returns 资源的绝对路径；找不到返回 undefined。
 */
export function findPackageResource(
  relative: readonly string[],
  start: string = defaultStart(),
): string | undefined {
  return ancestors(start).map(dir => join(dir, ...relative)).find(candidate => existsSync(candidate))
}

/**
 * 解析包内随包资源，要求它真实存在。
 * @param relative - 相对包根的路径片段，例如 `['assets', 'templates', 'template_jianying_10_2']`。
 * @param start - 起始目录，默认本模块所在目录。
 * @returns 资源的绝对路径。
 * @throws 当资源不存在时，错误信息包含全部尝试过的路径。
 */
export function packageResource(
  relative: readonly string[],
  start: string = defaultStart(),
): string {
  const tried = ancestors(start).map(dir => join(dir, ...relative))
  const found = tried.find(candidate => existsSync(candidate))
  if (found !== undefined) return found
  throw new Error(`找不到随包资源 ${relative.join('/')}，已尝试：${tried.join('；')}`)
}
