/**
 * 应用安装的接收端校验与落盘计划（设计文档 §17.3/§17.4、§14.3）。
 *
 * 安装包与索引都是不可信输入：先按条目声明校验 sha256、体积与下载域名，
 * 再对解压清单做路径穿越、条目数、总大小与压缩比限制，最后才生成落盘计划。
 *
 * 解压本身依赖一个 ZIP 实现。本包**不新增 npm 依赖**，也没有声明 yauzl/fflate，
 * 因此解压通过调用方注入的 {@link ArchiveExtractor} 完成；未注入时
 * {@link extractPackage} 抛 `unzip-unavailable` 的明确错误，而不是静默降级。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/appcenter/install
 */
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { AppCenterError, DEFAULT_MAX_PACKAGE_BYTES, isAllowedDownloadUrl, normalizeSha256, type AppCenterEntry, type AppIssue } from './manifest.ts'

/** 解压条目数上限。 */
export const DEFAULT_MAX_ENTRIES = 5000
/** 解压后总字节上限（未声明包 size 时的兜底）。 */
export const DEFAULT_MAX_UNPACKED_BYTES = 512 * 1024 * 1024
/** 单个条目解压后字节上限。 */
export const DEFAULT_MAX_ENTRY_BYTES = 128 * 1024 * 1024
/** 压缩比上限：解压后 / 压缩后超过该倍数视为炸弹。 */
export const DEFAULT_MAX_COMPRESSION_RATIO = 200

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
const DRIVE_PREFIX = /^[A-Za-z]:/

/**
 * 归一化并校验一个包内相对路径，不安全返回 null。
 *
 * 拒绝：空串、绝对路径、盘符、UNC、NUL 字节、`..` 段、超过 1024 字符的路径、
 * 超过 255 字符的段，以及 Windows 设备名（`CON`/`NUL`/`COM1`…）。
 * 反斜杠按 `/` 处理（ZIP 规范要求 `/`，但恶意包常混用）。
 */
export function safeRelativePath(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const raw = input.replace(/\\/g, '/')
  if (raw.length === 0 || raw.length > 1024) return null
  if (raw.includes('\0')) return null
  if (raw.startsWith('/')) return null
  if (DRIVE_PREFIX.test(raw)) return null
  const segments: string[] = []
  for (const segment of raw.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') return null
    if (segment.length > 255) return null
    if (WINDOWS_RESERVED.test(segment)) return null
    segments.push(segment)
  }
  if (segments.length === 0) return null
  return segments.join('/')
}

/** 安装包内容来源：内存字节或本地文件，二者取其一。 */
export type PackageInput = { bytes: Uint8Array } | { file: string }

/** 条目声明的预期值：sha256 必填，size 与体积上限可选。 */
export interface PackageExpectation {
  /** 期望的 sha256，允许 `sha256:` 前缀或大写。 */
  sha256: string
  /** 期望的字节数；给出时必须完全一致。 */
  size?: number
  /** 允许的最大字节数；默认 {@link DEFAULT_MAX_PACKAGE_BYTES}。 */
  maxBytes?: number
}

/** 包校验结果：`ok` 为 false 时 `errors` 说明原因，不抛异常。 */
export interface PackageVerification {
  ok: boolean
  sha256: string
  size: number
  errors: AppIssue[]
}

function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * 校验一个安装包：体积上限、声明体积、sha256 一致性。
 * 文件输入先 `stat` 再读，超限的包不会被整个读进内存。
 */
export async function verifyPackage(input: PackageInput, expectation: PackageExpectation): Promise<PackageVerification> {
  const errors: AppIssue[] = []
  const maxBytes = expectation.maxBytes ?? DEFAULT_MAX_PACKAGE_BYTES
  const expected = normalizeSha256(expectation.sha256)
  if (!expected) errors.push({ path: 'sha256', code: 'sha256.invalid', message: '清单里的 sha256 不是 64 位十六进制' })

  let bytes: Uint8Array
  if ('file' in input) {
    const info = await stat(input.file)
    if (!info.isFile()) {
      return { ok: false, sha256: '', size: 0, errors: [{ path: 'file', code: 'package.not-file', message: '安装包不是普通文件' }] }
    }
    if (info.size > maxBytes) {
      return { ok: false, sha256: '', size: info.size, errors: [{ path: 'size', code: 'package.too-large', message: `安装包 ${info.size} 字节超过上限 ${maxBytes}` }] }
    }
    bytes = new Uint8Array(await readFile(input.file))
  } else {
    bytes = input.bytes
    if (bytes.byteLength > maxBytes) {
      return { ok: false, sha256: '', size: bytes.byteLength, errors: [{ path: 'size', code: 'package.too-large', message: `安装包 ${bytes.byteLength} 字节超过上限 ${maxBytes}` }] }
    }
  }

  if (expectation.size !== undefined && bytes.byteLength !== expectation.size) {
    errors.push({ path: 'size', code: 'package.size-mismatch', message: `安装包 ${bytes.byteLength} 字节与清单声明 ${expectation.size} 字节不一致` })
  }
  const digest = sha256Of(bytes)
  if (expected && digest !== expected) {
    errors.push({ path: 'sha256', code: 'package.sha256-mismatch', message: '安装包 sha256 与清单不一致，已拒绝安装' })
  }
  return { ok: errors.length === 0, sha256: digest, size: bytes.byteLength, errors }
}

/** 解压器给出的单条目元数据；只承认文件和目录，符号链接一律视为非法。 */
export interface ZipEntryInfo {
  path: string
  uncompressedBytes: number
  compressedBytes?: number
  directory?: boolean
  /** 显式标记的符号链接条目：直接拒绝（§14.3）。 */
  symlink?: boolean
}

/** 一条落盘计划：包内相对路径 → 目标目录下的相对路径，大小用于事后核对。 */
export interface InstallPlanEntry {
  path: string
  bytes: number
  directory: boolean
}

export interface InstallPlan {
  appId: string
  version: string
  runtime: AppCenterEntry['runtime']
  sha256: string
  /** 应用沙箱根目录（由调用方注入，计划只给出其下的相对路径）。 */
  rootDir: string
  /** 应用入口在包内的相对路径，必定出现在 `entries` 中。 */
  entry: string
  entries: InstallPlanEntry[]
  files: number
  directories: number
  totalBytes: number
}

export interface InstallPlanOptions {
  /** 应用沙箱根目录，必须是绝对路径；计划里只出现其下的相对路径。 */
  rootDir: string
  maxEntries?: number
  maxTotalBytes?: number
  maxEntryBytes?: number
  maxCompressionRatio?: number
}

export interface InstallPlanResult {
  plan: InstallPlan | null
  errors: AppIssue[]
}

/**
 * 由解压清单生成落盘计划。所有路径经 {@link safeRelativePath} 归一化，
 * 条目数、单条目体积、总解压体积与压缩比超限一律拒绝。
 */
export function buildInstallPlan(app: AppCenterEntry, entries: readonly ZipEntryInfo[], options: InstallPlanOptions): InstallPlanResult {
  const errors: AppIssue[] = []
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
  const maxRatio = options.maxCompressionRatio ?? DEFAULT_MAX_COMPRESSION_RATIO
  // 解压总量按「清单体积 × 压缩比上限」收紧，避免声明小包却解出 GB 级内容
  const maxTotalBytes = options.maxTotalBytes ?? Math.min(app.size * maxRatio, DEFAULT_MAX_UNPACKED_BYTES)
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES

  if (!options.rootDir.trim()) errors.push({ path: 'rootDir', code: 'plan.root-missing', message: '未注入应用沙箱目录' })
  if (!isAllowedDownloadUrl(app.download)) {
    errors.push({ path: 'download', code: 'download.invalid', message: 'download 不在白名单域名内，拒绝生成落盘计划' })
  }
  if (entries.length > maxEntries) {
    errors.push({ path: 'entries', code: 'archive.too-many-entries', message: `解压条目 ${entries.length} 个超过上限 ${maxEntries}` })
  }

  const planned: InstallPlanEntry[] = []
  const seen = new Map<string, string>()
  let totalBytes = 0
  let files = 0
  let directories = 0

  for (const entry of entries) {
    const path = safeRelativePath(entry.path)
    if (!path) {
      errors.push({ path: `entries.${entry.path}`, code: 'archive.unsafe-path', message: `包含不安全的条目路径：${entry.path}` })
      continue
    }
    if (entry.symlink) {
      errors.push({ path, code: 'archive.symlink', message: `拒绝符号链接条目：${path}` })
      continue
    }
    const size = entry.directory ? 0 : entry.uncompressedBytes
    if (!Number.isInteger(size) || size < 0) {
      errors.push({ path, code: 'archive.size-invalid', message: `条目大小非法：${path}` })
      continue
    }
    if (size > maxEntryBytes) {
      errors.push({ path, code: 'archive.entry-too-large', message: `条目 ${path} 解压后 ${size} 字节超过上限 ${maxEntryBytes}` })
      continue
    }
    const compressed = entry.compressedBytes
    if (!entry.directory && typeof compressed === 'number' && compressed > 0 && size / compressed > maxRatio) {
      errors.push({ path, code: 'archive.compression-ratio', message: `条目 ${path} 压缩比 ${Math.round(size / compressed)} 超过上限 ${maxRatio}` })
      continue
    }
    // ZIP 解压在大小写不敏感的文件系统上会互相覆盖，按小写做冲突检测
    const lower = path.toLowerCase()
    const previous = seen.get(lower)
    if (previous !== undefined) {
      errors.push({ path, code: 'archive.path-collision', message: previous === path ? `重复条目：${path}` : `大小写冲突的条目：${previous} 与 ${path}` })
      continue
    }
    seen.set(lower, path)
    totalBytes += size
    if (entry.directory) directories += 1
    else files += 1
    planned.push({ path, bytes: size, directory: entry.directory === true })
  }

  if (totalBytes > maxTotalBytes) {
    errors.push({ path: 'entries', code: 'archive.too-large', message: `解压后总量 ${totalBytes} 字节超过上限 ${maxTotalBytes}` })
  }
  const entryPath = safeRelativePath(app.entry)
  if (!entryPath || !seen.has(entryPath.toLowerCase())) {
    errors.push({ path: 'entry', code: 'entry.not-found', message: `安装包内找不到入口文件 ${app.entry}` })
  }
  if (errors.length > 0) return { plan: null, errors }

  return {
    plan: {
      appId: app.appId,
      version: app.version,
      runtime: app.runtime,
      sha256: app.sha256,
      rootDir: options.rootDir,
      entry: entryPath as string,
      entries: planned,
      files,
      directories,
      totalBytes,
    },
    errors,
  }
}

/** 调用方注入的解压实现（yauzl / fflate 等）；本包不绑定任何 ZIP 依赖。 */
export interface ArchiveExtractor {
  /** 只读取中心目录，返回条目元数据；不得解压到磁盘。 */
  list(bytes: Uint8Array): Promise<ZipEntryInfo[]>
  /** 按计划把条目写到 `destination`（已由调用方创建、权限 0700）。 */
  extract(bytes: Uint8Array, plan: InstallPlan, destination: string): Promise<void>
}

/**
 * 按计划解压。未注入解压器时抛出 `unzip-unavailable`：
 * 本包未声明 ZIP 依赖，安装能力由调用方（应用运行域宿主）提供。
 */
export async function extractPackage(
  archive: Uint8Array,
  plan: InstallPlan,
  extractor: ArchiveExtractor | null,
  destination: string,
): Promise<void> {
  if (!extractor) {
    throw new AppCenterError(
      'unzip-unavailable',
      '解压不可用：本插件未声明 yauzl/fflate 依赖（不新增 npm 依赖），安装需要宿主注入 ArchiveExtractor 后再解压。',
    )
  }
  const listed = await extractor.list(archive)
  const allowed = new Set(plan.entries.map(entry => entry.path))
  for (const entry of listed) {
    const path = safeRelativePath(entry.path)
    if (!path || !allowed.has(path)) {
      throw new AppCenterError('archive.plan-mismatch', `解压清单与落盘计划不一致：${entry.path}`)
    }
  }
  await extractor.extract(archive, plan, destination)
}
