/**
 * 原包字节级补丁：只替换需要改写的 OOXML 部件，其余部件按原始压缩数据原样搬运，
 * 以保留用户包里的图表、批注、SmartArt、VBA 以外的未知扩展等未编辑内容。
 */
import { deflateRawSync, inflateRawSync } from 'node:zlib'

interface RawEntry {
  name: string
  method: number
  crc: number
  compressed: Uint8Array
  uncompressed: Uint8Array
}

const decoder = new TextDecoder('utf-8', { fatal: false })
const encoder = new TextEncoder()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return (crc ^ 0xffffffff) >>> 0
}

function readEntries(bytes: Uint8Array): RawEntry[] {
  if (bytes.length < 22) throw new Error('不是有效的 Office 包：文件太小')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let eocd = -1
  const lowest = Math.max(0, bytes.length - 22 - 65557)
  for (let cursor = bytes.length - 22; cursor >= lowest; cursor -= 1) {
    if (view.getUint32(cursor, true) === 0x06054b50) {
      eocd = cursor
      break
    }
  }
  if (eocd < 0) throw new Error('不是有效的 Office 包：找不到 ZIP 目录')
  const count = view.getUint16(eocd + 10, true)
  const directoryOffset = view.getUint32(eocd + 16, true)
  if (directoryOffset === 0xffffffff || count === 0xffff) throw new Error('不支持 ZIP64 包')
  const entries: RawEntry[] = []
  let cursor = directoryOffset
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('Office 包 ZIP 目录损坏')
    }
    const method = view.getUint16(cursor + 10, true)
    const crc = view.getUint32(cursor + 16, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const uncompressedSize = view.getUint32(cursor + 24, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    const localOffset = view.getUint32(cursor + 42, true)
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength))
    cursor += 46 + nameLength + extraLength + commentLength
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`Office 包部件「${name}」的本地头损坏`)
    }
    const localNameLength = view.getUint16(localOffset + 26, true)
    const localExtraLength = view.getUint16(localOffset + 28, true)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    const compressed = bytes.slice(dataStart, dataStart + compressedSize)
    let uncompressed: Uint8Array
    if (method === 0) uncompressed = compressed.slice()
    else if (method === 8) uncompressed = new Uint8Array(inflateRawSync(compressed))
    else throw new Error(`Office 包部件「${name}」使用了不支持的压缩方式 ${method}`)
    if (uncompressed.length !== uncompressedSize || crc32(uncompressed) !== crc) {
      throw new Error(`Office 包部件「${name}」校验失败`)
    }
    entries.push({ name, method, crc, compressed, uncompressed })
  }
  return entries
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function writeZip(entries: RawEntry[]): Uint8Array {
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0
  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name)
    const local = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, 0x0800, true)
    lv.setUint16(8, entry.method, true)
    lv.setUint32(14, entry.crc, true)
    lv.setUint32(18, entry.compressed.length, true)
    lv.setUint32(22, entry.uncompressed.length, true)
    lv.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    localParts.push(local, entry.compressed)

    const central = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, entry.method, true)
    cv.setUint32(16, entry.crc, true)
    cv.setUint32(20, entry.compressed.length, true)
    cv.setUint32(24, entry.uncompressed.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    central.set(nameBytes, 46)
    centralParts.push(central)
    offset += local.length + entry.compressed.length
  }
  const directory = concat(centralParts)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, directory.length, true)
  ev.setUint32(16, offset, true)
  return concat([...localParts, directory, eocd])
}

export interface ZipPatchOptions {
  /** 替换或新增的部件：名称 → 新内容。 */
  updates?: Record<string, Uint8Array>
  /** 需要从包中移除的部件名称。 */
  removals?: string[]
}

/**
 * 在原始 Office 包上做字节级补丁。
 * 未修改部件保留原始压缩字节与校验值；修改部件以 deflate 重新写入。
 */
export function patchZip(original: Uint8Array, options: ZipPatchOptions): Uint8Array {
  const updates = new Map(Object.entries(options.updates ?? {}))
  const removals = new Set(options.removals ?? [])
  const existing = readEntries(original)
  const seen = new Set<string>()
  const next: RawEntry[] = []
  for (const entry of existing) {
    if (removals.has(entry.name)) continue
    seen.add(entry.name)
    const replacement = updates.get(entry.name)
    if (!replacement) {
      next.push(entry)
      continue
    }
    const compressed = new Uint8Array(deflateRawSync(replacement))
    next.push({ name: entry.name, method: 8, crc: crc32(replacement), compressed, uncompressed: replacement })
  }
  for (const [name, data] of updates) {
    if (seen.has(name) || removals.has(name)) continue
    const compressed = new Uint8Array(deflateRawSync(data))
    next.push({ name, method: 8, crc: crc32(data), compressed, uncompressed: data })
  }
  return writeZip(next)
}
