/**
 * ZIP 解压适配：用 fflate 在内存里展开，并在解压前用过滤器做限额。
 *
 * 不创建符号链接、不保留可执行位：所有条目都落成普通文件，路径交给
 * {@link buildInstallPlan} 再做一次白名单与冲突校验。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/appcenter/extract
 */
import { unzipSync } from 'fflate'
import { AppCenterError } from './manifest.ts'
import { safeRelativePath, type ZipEntryInfo } from './install.ts'

export interface ScanLimits {
  maxEntries?: number
  maxEntryBytes?: number
  maxTotalBytes?: number
}

export interface ScanResult {
  entries: ZipEntryInfo[]
  files: Map<string, Uint8Array>
}

const DEFAULTS: Required<ScanLimits> = {
  maxEntries: 5000,
  maxEntryBytes: 128 * 1024 * 1024,
  maxTotalBytes: 512 * 1024 * 1024,
}

/** 解压并校验条目：任何超限或不安全路径都直接抛出，不返回部分结果。 */
export function scanZip(bytes: Uint8Array, limits: ScanLimits = {}): ScanResult {
  const maxEntries = limits.maxEntries ?? DEFAULTS.maxEntries
  const maxEntryBytes = limits.maxEntryBytes ?? DEFAULTS.maxEntryBytes
  const maxTotalBytes = limits.maxTotalBytes ?? DEFAULTS.maxTotalBytes
  let count = 0
  let total = 0

  const unpacked = unzipSync(bytes, {
    filter: (file) => {
      count += 1
      if (count > maxEntries) throw new AppCenterError('archive.too-many-entries', `解压条目超过上限 ${maxEntries}`)
      const path = safeRelativePath(file.name)
      if (!path && !file.name.endsWith('/')) throw new AppCenterError('archive.unsafe-path', `不安全的条目路径：${file.name}`)
      if (!file.name.endsWith('/')) {
        if (file.originalSize > maxEntryBytes) throw new AppCenterError('archive.entry-too-large', `条目过大：${file.name}`)
        total += file.originalSize
        if (total > maxTotalBytes) throw new AppCenterError('archive.too-large', '解压总量超过上限')
      }
      return true
    },
  })

  const entries: ZipEntryInfo[] = []
  const files = new Map<string, Uint8Array>()
  for (const [name, data] of Object.entries(unpacked)) {
    const directory = name.endsWith('/')
    const path = directory ? name.slice(0, -1) : name
    const normalized = safeRelativePath(path)
    if (!normalized) throw new AppCenterError('archive.unsafe-path', `不安全的条目路径：${name}`)
    entries.push({ path: normalized, uncompressedBytes: data.byteLength, directory })
    if (!directory) files.set(normalized, data)
  }
  return { entries, files }
}
