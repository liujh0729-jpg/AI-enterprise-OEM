/**
 * 安装包缓存治理：统计占用、写入前按最旧优先裁剪、一键清空。
 * 缓存只是下载加速层，删除不会影响已安装应用。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/appcenter/cache
 */
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** 缓存总容量上限：默认 1GB。 */
export const PACKAGE_CACHE_LIMIT = 1024 * 1024 * 1024

export interface CacheStats {
  files: number
  bytes: number
}

export async function packageCacheStats(dir: string): Promise<CacheStats> {
  try {
    const names = await readdir(dir)
    let bytes = 0
    let files = 0
    for (const name of names) {
      try {
        const info = await stat(join(dir, name))
        if (!info.isFile()) continue
        bytes += info.size
        files += 1
      } catch {
        // 并发删除时忽略单个文件。
      }
    }
    return { files, bytes }
  } catch {
    return { files: 0, bytes: 0 }
  }
}

/** 写入 `incomingBytes` 前按 mtime 最旧优先删除，保证总量不超过上限；返回删除数。 */
export async function prunePackageCache(dir: string, incomingBytes: number, limit = PACKAGE_CACHE_LIMIT): Promise<number> {
  const stats = await packageCacheStats(dir)
  if (stats.bytes + incomingBytes <= limit) return 0
  let removed = 0
  try {
    const names = await readdir(dir)
    const files: { path: string; size: number; mtime: number }[] = []
    for (const name of names) {
      try {
        const info = await stat(join(dir, name))
        if (info.isFile()) files.push({ path: join(dir, name), size: info.size, mtime: info.mtimeMs })
      } catch {
        // 忽略竞态删除。
      }
    }
    files.sort((left, right) => left.mtime - right.mtime)
    let total = stats.bytes
    for (const file of files) {
      if (total + incomingBytes <= limit) break
      await rm(file.path, { force: true })
      total -= file.size
      removed += 1
    }
  } catch {
    // 裁剪失败不阻断安装，仅在磁盘紧张时由用户手动清理。
  }
  return removed
}

/** 清空缓存目录。 */
export async function clearPackageCache(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true })
}
