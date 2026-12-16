/**
 * 随包证据签名 sidecar 的定位与清单校验。
 *
 * 插件分发包在包根目录携带 `sidecar/manifest.json` 与清单指向的脚本产物；
 * 解析时从当前模块位置逐级向上查找清单，兼容开发态 `src/sidecar/` 与
 * 打包后 `lib/index.js` 两种布局。显式配置（sidecarExecutable / sidecarSha256）
 * 不经过这里，由服务层优先使用。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** sidecar 清单相对插件包根目录的路径。 */
export const SIDECAR_MANIFEST_RELATIVE = join('sidecar', 'manifest.json')

/** 随包 sidecar 清单。 */
export interface SidecarManifest {
  /** sidecar 产物文件名（位于 sidecar/ 目录内，不含路径分隔符）。 */
  readonly artifact: string
  /** 产物期望的 SHA-256（64 位十六进制，大小写不敏感）。 */
  readonly sha256: string
}

/** 随包 sidecar 的解析结果。 */
export type BundledSidecarResolution =
  | { readonly ok: true; readonly executable: string; readonly sha256: string }
  | { readonly ok: false; readonly reason: string }

/** 清单解析结果。 */
type ManifestParseResult =
  | { readonly ok: true; readonly manifest: SidecarManifest }
  | { readonly ok: false; readonly reason: string }

/** 向上查找清单的层数：`src/sidecar` 与 `lib` 各自在数层内到达包根。 */
const MAX_PARENT_DEPTH = 3

/** 产物文件名只允许简单文件名，禁止路径分隔符与 `.` / `..`。 */
const ARTIFACT_NAME = /^[A-Za-z0-9._-]+$/

/** 校验清单 JSON；格式不对时返回可读原因。 */
function parseManifest(raw: string): ManifestParseResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // 清单不是合法 JSON：返回原因交给调用方展示。
    return { ok: false, reason: '随包 sidecar 清单不是合法 JSON' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: '随包 sidecar 清单格式无效' }
  }
  const row = parsed as Record<string, unknown>
  const artifact = typeof row.artifact === 'string' ? row.artifact.trim() : ''
  const sha256 = typeof row.sha256 === 'string' ? row.sha256.trim().toLowerCase() : ''
  if (!artifact || artifact === '.' || artifact === '..' || !ARTIFACT_NAME.test(artifact)) {
    return { ok: false, reason: '随包 sidecar 清单的 artifact 无效' }
  }
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    return { ok: false, reason: '随包 sidecar 清单的 sha256 无效（需要 64 位十六进制）' }
  }
  return { ok: true, manifest: { artifact, sha256 } }
}

/**
 * 把 asar 内的目录映射到 asar.unpacked 的对应目录；不在 asar 内或解包目录不存在时返回 null。
 * 打包客户端里 sidecar 目录会被 asarUnpack 出来，子进程必须指向真实磁盘路径。
 * @param dir - 当前查找目录。
 * @returns 解包后的目录；不可用时为 null。
 */
function asarUnpackedDir(dir: string): string | null {
  const parts = resolve(dir).split(sep)
  const index = parts.lastIndexOf('app.asar')
  if (index < 0) return null
  const next = [...parts]
  next[index] = 'app.asar.unpacked'
  const candidate = next.join(sep)
  return existsSync(candidate) ? candidate : null
}

/**
 * 解析随包 sidecar 的路径与期望 SHA-256。
 * @param startDir - 查找起点，默认当前模块所在目录；测试可显式传入临时目录。
 * @returns 找到产物时给出可执行文件与摘要，否则给出缺失原因。
 */
export function resolveBundledSidecar(startDir: string = dirname(fileURLToPath(import.meta.url))): BundledSidecarResolution {
  let current = resolve(startDir)
  for (let depth = 0; depth <= MAX_PARENT_DEPTH; depth += 1) {
    // Electron 打包后模块在 app.asar 内；优先指向 asar.unpacked 的真实路径。
    const unpacked = asarUnpackedDir(current)
    const root = unpacked !== null && existsSync(join(unpacked, SIDECAR_MANIFEST_RELATIVE)) ? unpacked : current
    const manifestPath = join(root, SIDECAR_MANIFEST_RELATIVE)
    if (existsSync(manifestPath)) {
      let raw: string
      try {
        raw = readFileSync(manifestPath, 'utf8')
      } catch (error) {
        return { ok: false, reason: `读取随包 sidecar 清单失败：${error instanceof Error ? error.message : String(error)}` }
      }
      const parsed = parseManifest(raw)
      if (!parsed.ok) return parsed
      const sidecarDir = resolve(root, 'sidecar')
      const executable = resolve(sidecarDir, parsed.manifest.artifact)
      const inside = relative(sidecarDir, executable)
      // 防路径穿越：解析后的产物必须仍在 sidecar 目录内。
      if (!inside || inside.startsWith('..') || isAbsolute(inside)) {
        return { ok: false, reason: '随包 sidecar 产物路径越界' }
      }
      if (!existsSync(executable)) {
        return { ok: false, reason: `随包 sidecar 产物缺失（sidecar/${parsed.manifest.artifact}）` }
      }
      return { ok: true, executable, sha256: parsed.manifest.sha256 }
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return { ok: false, reason: '未找到随包 sidecar 清单（sidecar/manifest.json）' }
}
