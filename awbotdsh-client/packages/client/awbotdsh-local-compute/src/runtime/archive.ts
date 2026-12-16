/**
 * 运行时压缩包处理：移植自 AIPDD `aipdd-runtime/src/runtime_manager.rs`。
 *
 * - 防 zip-slip：拒绝绝对路径与 `..` 分量。
 * - 统一顶层目录（如 `node-v22-win-x64/`）自动剥离。
 * - 支持 .zip（stored / deflate）与 .tar.gz；不支持 .tar.xz。
 * - 下载后按声明的大小与 SHA-256 校验。
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, normalize, sep } from 'node:path'
import { gunzipSync, inflateRawSync } from 'node:zlib'

/** 把包内相对路径安全地拼到目标目录：拒绝绝对路径与逃逸。 */
export function safeJoin(dest: string, relative: string): string {
  const unified = relative.replace(/\\/g, '/')
  if (isAbsolute(relative) || /^[A-Za-z]:/.test(relative) || unified.startsWith('/')) {
    throw new Error(`压缩包包含非法路径：${relative}`)
  }
  const target = normalize(join(dest, unified))
  const root = normalize(dest + sep)
  if (target !== normalize(dest) && !target.startsWith(root)) {
    throw new Error(`压缩包包含非法路径：${relative}`)
  }
  return target
}

/** 统一的顶层目录：所有条目都在同一个非空的目录下时返回它，否则 undefined。 */
export function commonTopDir(entries: ReadonlyArray<{ name: string; isDir: boolean }>): string | undefined {
  let common: string | undefined
  let hasNestedEntry = false
  for (const entry of entries) {
    const name = entry.name.replace(/^[/\\]+/, '').replace(/[/\\]+$/, '')
    if (!name) continue
    const slash = name.search(/[/\\]/)
    if (slash >= 0) {
      const top = name.slice(0, slash)
      if (!top) return undefined
      if (common === undefined) common = top
      else if (common !== top) return undefined
      hasNestedEntry = true
    } else if (entry.isDir) {
      if (common === undefined) common = name
      else if (common !== name) return undefined
    } else {
      return undefined
    }
  }
  return hasNestedEntry && common ? common : undefined
}

/** 去掉已确认统一的顶层目录。 */
export function stripTopDir(name: string, topDir: string): string {
  const clean = name.replace(/^[/\\]+/, '')
  if (clean === topDir) return ''
  if (clean.startsWith(topDir)) {
    const rest = clean.slice(topDir.length)
    if (rest.startsWith('/') || rest.startsWith('\\')) return rest.slice(1)
  }
  return clean
}

/** 一个压缩包条目。 */
interface ArchiveEntry {
  readonly name: string
  readonly isDir: boolean
  readonly data: Buffer
  readonly mode?: number
}

/**
 * 解析 zip（中央目录）。
 * @param buffer - 完整 zip 内容。
 * @returns 条目列表。
 */
export function readZipEntries(buffer: Buffer): ArchiveEntry[] {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (eocd < 0 || eocd + 22 > buffer.length) throw new Error('不是有效的 zip：缺少中央目录')
  const count = buffer.readUInt16LE(eocd + 10)
  let offset = buffer.readUInt32LE(eocd + 16)
  const entries: ArchiveEntry[] = []
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('zip 中央目录损坏')
    const flags = buffer.readUInt16LE(offset + 8)
    const method = buffer.readUInt16LE(offset + 10)
    const compressed = buffer.readUInt32LE(offset + 20)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString(flags & 0x800 ? 'utf8' : 'latin1')
    // 本地头：名称与扩展字段长度可能与中央目录不同，必须以本地头为准定位数据。
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`zip 条目损坏：${name}`)
    const localName = buffer.readUInt16LE(localOffset + 26)
    const localExtra = buffer.readUInt16LE(localOffset + 28)
    const start = localOffset + 30 + localName + localExtra
    const raw = buffer.subarray(start, start + compressed)
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? inflateRawSync(raw) : (() => { throw new Error(`不支持的 zip 压缩方法：${method}`) })()
    entries.push({ name, isDir: name.endsWith('/') || name.endsWith('\\'), data })
    offset += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

/**
 * 解析 tar.gz。
 * @param buffer - 完整 tar.gz 内容。
 * @returns 条目列表。
 */
export function readTarGzEntries(buffer: Buffer): ArchiveEntry[] {
  const tar = gunzipSync(buffer)
  const entries: ArchiveEntry[] = []
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')
    const name = prefix ? `${prefix}/${rawName}` : rawName
    const size = Number.parseInt(header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim() || '0', 8)
    const type = String.fromCharCode(header[156] ?? 0)
    const mode = Number.parseInt(header.subarray(100, 108).toString('ascii').replace(/\0.*$/, '').trim() || '644', 8)
    const dataStart = offset + 512
    if (type === '0' || type === '7' || type === '\0') {
      entries.push({ name, isDir: false, data: Buffer.from(tar.subarray(dataStart, dataStart + size)), mode })
    } else if (type === '5') {
      entries.push({ name, isDir: true, data: Buffer.alloc(0), mode })
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  return entries
}

/**
 * 把压缩包内容解到目标目录（先剥统一顶层目录）。
 * @param archive - 压缩包路径或内容。
 * @param dest - 目标目录。
 * @returns 写入的文件相对路径列表。
 */
export async function extractArchive(archive: { path: string }, dest: string): Promise<string[]> {
  const lower = archive.path.toLowerCase()
  if (lower.endsWith('.tar.xz') || lower.endsWith('.txz')) throw new Error('tar.xz 格式暂不支持，请提供 .zip 或 .tar.gz')
  const buffer = await readFile(archive.path)
  const entries = lower.endsWith('.tar.gz') || lower.endsWith('.tgz') ? readTarGzEntries(buffer) : readZipEntries(buffer)
  const top = commonTopDir(entries)
  const { mkdir, writeFile } = await import('node:fs/promises')
  const written: string[] = []
  for (const entry of entries) {
    const relative = top ? stripTopDir(entry.name, top) : entry.name
    if (!relative) continue
    const target = safeJoin(dest, relative)
    if (entry.isDir) {
      await mkdir(target, { recursive: true })
      continue
    }
    await mkdir(join(target, '..'), { recursive: true })
    await writeFile(target, entry.data)
    written.push(relative)
  }
  return written
}

/** 发布包声明：大小与摘要来自平台，属于外部数据。 */
export interface ReleaseDigest {
  readonly fileSize: number
  readonly sha256: string
}

/**
 * 校验下载文件的大小与 SHA-256。
 * @param path - 下载文件路径。
 * @param release - 平台声明的信息；大小为 0 或摘要为空时跳过对应校验。
 */
export async function verifyArchive(path: string, release: ReleaseDigest): Promise<void> {
  const bytes = await readFile(path)
  if (release.fileSize > 0 && bytes.length !== release.fileSize) {
    throw new Error(`文件大小校验失败：期望 ${release.fileSize} 字节，实际 ${bytes.length} 字节`)
  }
  const expected = release.sha256.trim()
  if (expected) {
    const actual = createHash('sha256').update(bytes).digest('hex')
    if (actual.toLowerCase() !== expected.toLowerCase()) throw new Error(`SHA256 校验失败：期望 ${expected}，实际 ${actual}`)
  }
}
