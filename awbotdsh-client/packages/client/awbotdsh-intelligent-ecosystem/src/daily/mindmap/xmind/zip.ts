/**
 * 最小 ZIP 读写：读支持 store/deflate，写复用日常工作已有的 zipStore。
 * .xmind 只需要普通 ZIP 能力，不引入额外依赖。
 */
import { inflateRawSync } from 'node:zlib'
import { MindMapError } from '../types.ts'
import { zipStore } from '../../docx.ts'

const EOCD = 0x06054b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50
const MAX_ENTRIES = 5000
const MAX_TOTAL = 200 * 1024 * 1024
const MAX_FILE = 50 * 1024 * 1024

function u16(view: DataView, offset: number): number {
  return view.getUint16(offset, true)
}

function u32(view: DataView, offset: number): number {
  return view.getUint32(offset, true)
}

function safeName(name: string): string {
  const normalized = name.replace(/\\/g, '/')
  if (!normalized || normalized.startsWith('/') || normalized.includes('\0')) {
    throw new MindMapError('invalid_zip', `ZIP 条目名非法：${name}`, 'zip')
  }
  const parts = normalized.split('/')
  if (parts.some(part => part === '..')) throw new MindMapError('invalid_zip', `ZIP 条目越界：${name}`, 'zip')
  return normalized
}

export interface ZipReadResult {
  files: Map<string, Uint8Array>
  names: string[]
}

/** 读取 ZIP；加密、ZIP64、超限都直接拒绝。 */
export function readZip(bytes: Uint8Array): ZipReadResult {
  const buffer = Buffer.from(bytes)
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  let eocd = -1
  for (let index = buffer.length - 22; index >= Math.max(0, buffer.length - 65557); index -= 1) {
    if (u32(view, index) === EOCD) {
      eocd = index
      break
    }
  }
  if (eocd < 0) throw new MindMapError('invalid_zip', '不是有效的 ZIP 文件', 'zip')
  const count = u16(view, eocd + 10)
  const centralOffset = u32(view, eocd + 16)
  if (count > MAX_ENTRIES) throw new MindMapError('zip_too_many_entries', `ZIP 条目超过 ${MAX_ENTRIES}`, 'zip')
  if (centralOffset >= buffer.length) throw new MindMapError('invalid_zip', 'ZIP 中央目录越界', 'zip')
  const files = new Map<string, Uint8Array>()
  const names: string[] = []
  let cursor = centralOffset
  let total = 0
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > buffer.length || u32(view, cursor) !== CENTRAL) {
      throw new MindMapError('invalid_zip', 'ZIP 中央目录损坏', 'zip')
    }
    const flags = u16(view, cursor + 8)
    const method = u16(view, cursor + 10)
    const compressed = u32(view, cursor + 20)
    const uncompressed = u32(view, cursor + 24)
    const nameLength = u16(view, cursor + 28)
    const extraLength = u16(view, cursor + 30)
    const commentLength = u16(view, cursor + 32)
    const localOffset = u32(view, cursor + 42)
    if (flags & 0x1) throw new MindMapError('encrypted_xmind', '不支持加密的 .xmind 文件', 'zip')
    if (compressed === 0xffffffff || uncompressed === 0xffffffff || localOffset === 0xffffffff) {
      throw new MindMapError('zip64_unsupported', '不支持 ZIP64 格式', 'zip')
    }
    if (uncompressed > MAX_FILE) throw new MindMapError('zip_entry_too_large', 'ZIP 单文件超过 50MB', 'zip')
    total += uncompressed
    if (total > MAX_TOTAL) throw new MindMapError('zip_too_large', 'ZIP 解压后超过 200MB', 'zip')
    const nameStart = cursor + 46
    const name = safeName(buffer.subarray(nameStart, nameStart + nameLength).toString('utf8'))
    if (localOffset + 30 > buffer.length || u32(view, localOffset) !== LOCAL) {
      throw new MindMapError('invalid_zip', `ZIP 本地头损坏：${name}`, 'zip')
    }
    const localName = u16(view, localOffset + 26)
    const localExtra = u16(view, localOffset + 28)
    const dataStart = localOffset + 30 + localName + localExtra
    if (dataStart + compressed > buffer.length) throw new MindMapError('invalid_zip', `ZIP 数据越界：${name}`, 'zip')
    const raw = buffer.subarray(dataStart, dataStart + compressed)
    let data: Uint8Array
    if (method === 0) data = new Uint8Array(raw)
    else if (method === 8) data = new Uint8Array(inflateRawSync(raw))
    else throw new MindMapError('zip_method_unsupported', `ZIP 压缩方法不支持：${method}`, 'zip')
    if (data.byteLength !== uncompressed) {
      throw new MindMapError('invalid_zip', `ZIP 条目大小不一致：${name}`, 'zip')
    }
    files.set(name, data)
    names.push(name)
    cursor = nameStart + nameLength + extraLength + commentLength
  }
  return { files, names }
}

export interface ZipWriteEntry {
  name: string
  data: Uint8Array
}

/** 写出普通 ZIP；store 方式足够 .xmind 使用。 */
export function writeZip(entries: ZipWriteEntry[]): Uint8Array {
  return zipStore(entries.map(entry => ({ name: safeName(entry.name), data: entry.data })))
}
