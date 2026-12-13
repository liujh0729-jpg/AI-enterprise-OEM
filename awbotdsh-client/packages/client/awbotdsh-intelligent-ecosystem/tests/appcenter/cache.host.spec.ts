import { mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearPackageCache, packageCacheStats, prunePackageCache } from '../../src/appcenter/cache.ts'

let root = ''
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'ec-package-cache-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function file(name: string, size: number, mtime: number) {
  const path = join(root, name)
  await writeFile(path, Buffer.alloc(size, 1))
  await utimes(path, mtime, mtime)
}

describe('安装包缓存', () => {
  it('统计文件数与字节数', async () => {
    await file('a.zip', 10, 1)
    await file('b.zip', 20, 2)
    expect(await packageCacheStats(root)).toEqual({ files: 2, bytes: 30 })
    expect(await packageCacheStats(join(root, 'missing'))).toEqual({ files: 0, bytes: 0 })
  })

  it('按最旧优先裁剪到上限内', async () => {
    await file('old.zip', 10, 1)
    await file('new.zip', 10, 2)
    const removed = await prunePackageCache(root, 15, 20)
    expect(removed).toBe(2)
    expect(await packageCacheStats(root)).toEqual({ files: 0, bytes: 0 })
    await expect(stat(join(root, 'old.zip'))).rejects.toBeTruthy()
  })

  it('未超限时不删除', async () => {
    await file('a.zip', 5, 1)
    expect(await prunePackageCache(root, 5, 20)).toBe(0)
    expect(await packageCacheStats(root)).toEqual({ files: 1, bytes: 5 })
  })

  it('清空缓存目录', async () => {
    await file('a.zip', 5, 1)
    await clearPackageCache(root)
    expect(await packageCacheStats(root)).toEqual({ files: 0, bytes: 0 })
  })
})
