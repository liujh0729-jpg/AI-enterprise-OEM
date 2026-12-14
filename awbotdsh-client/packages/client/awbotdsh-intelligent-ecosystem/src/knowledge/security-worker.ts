/**
 * 本机静态分析（TS 实现，替代原 Python 工作进程）：
 * 文件头解析（PE / ELF）、字符串提取、哈希与熵。不执行样本，不写样本内容到工具库之外。
 */
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'

export interface BinarySection {
  name: string
  rva: number
  offset: number
  size: number
  entropy: number
  flags: string
}

export interface BinaryFacts {
  file: string
  bytes: number
  sha256: string
  format: 'PE' | 'ELF' | 'unknown'
  machine?: string
  imageBase?: number
  entryRva?: number
  bits?: number
  littleEndian?: boolean
  header?: Record<string, number | string>
  sections?: BinarySection[]
  imports?: Array<{ dll: string; symbols: string[] }>
  exports?: string[]
  magic?: string
}

/** 香农熵（按字节分布），用于判断区段是否加壳或压缩。 */
export function entropyOf(data: Uint8Array): number {
  if (!data.length) return 0
  const counts = new Array<number>(256).fill(0)
  for (const byte of data) counts[byte] = (counts[byte] ?? 0) + 1
  let entropy = 0
  for (const count of counts) {
    if (!count) continue
    const p = count / data.length
    entropy -= p * Math.log2(p)
  }
  return Math.round(entropy * 1000) / 1000
}

function sha256Of(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function asciiZ(view: DataView, offset: number, max = 256): string {
  let text = ''
  for (let index = 0; index < max && offset + index < view.byteLength; index += 1) {
    const code = view.getUint8(offset + index)
    if (!code) break
    text += code >= 0x20 && code < 0x7F ? String.fromCharCode(code) : '?'
  }
  return text
}

/** 解析 PE：DOS 头 → PE 签名 → COFF / 可选头 → 区段表 → 导入 / 导出表。 */
export function parsePe(data: Uint8Array): BinaryFacts {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const facts: BinaryFacts = { file: '', bytes: data.length, sha256: sha256Of(data), format: 'PE' }
  const peOffset = view.getUint32(0x3C, true)
  if (peOffset + 24 > data.length || view.getUint32(peOffset, true) !== 0x00004550) throw new Error('PE 头不完整')
  const machine = view.getUint16(peOffset + 4, true)
  const sectionCount = view.getUint16(peOffset + 6, true)
  const optionalSize = view.getUint16(peOffset + 20, true)
  const optional = peOffset + 24
  const magic = view.getUint16(optional, true)
  const pe32Plus = magic === 0x20B
  facts.machine = '0x' + machine.toString(16)
  facts.imageBase = pe32Plus
    ? view.getUint32(optional + 24, true) + view.getUint32(optional + 28, true) * 0x100000000
    : view.getUint32(optional + 28, true)
  facts.entryRva = view.getUint32(optional + 16, true)
  const dataDir = optional + (pe32Plus ? 112 : 96)
  const importRva = view.getUint32(dataDir + 8, true)
  const importSize = view.getUint32(dataDir + 12, true)
  const exportRva = view.getUint32(dataDir, true)
  const exportSize = view.getUint32(dataDir + 4, true)
  const sections: Array<BinarySection & { rawSize: number }> = []
  const table = optional + optionalSize
  for (let index = 0; index < Math.min(96, sectionCount); index += 1) {
    const entry = table + index * 40
    if (entry + 40 > data.length) break
    const name = asciiZ(view, entry, 8)
    const rawSize = view.getUint32(entry + 16, true)
    const rva = view.getUint32(entry + 12, true)
    const offset = view.getUint32(entry + 20, true)
    const flags = view.getUint32(entry + 36, true)
    const slice = data.subarray(offset, Math.min(data.length, offset + rawSize))
    sections.push({ name, rva, offset, size: rawSize, entropy: entropyOf(slice), flags: '0x' + flags.toString(16), rawSize })
  }
  facts.sections = sections.map(({ rawSize: _raw, ...rest }) => rest)
  const rvaToOffset = (rva: number): number => {
    for (const section of sections) {
      if (rva >= section.rva && rva < section.rva + Math.max(section.rawSize, section.size)) {
        return section.offset + (rva - section.rva)
      }
    }
    return -1
  }
  if (importRva && importSize) {
    const imports: Array<{ dll: string; symbols: string[] }> = []
    for (
      let descriptor = rvaToOffset(importRva);
      descriptor > 0 && descriptor + 20 <= data.length && imports.length < 64;
      descriptor += 20
    ) {
      const nameRva = view.getUint32(descriptor + 12, true)
      if (!nameRva) break
      const thunkRva = view.getUint32(descriptor, true)
      const dll = asciiZ(view, rvaToOffset(nameRva))
      const symbols: string[] = []
      for (let thunk = rvaToOffset(thunkRva); thunk > 0 && thunk + 4 <= data.length && symbols.length < 128; thunk += pe32Plus ? 8 : 4) {
        const value = pe32Plus ? Number(view.getBigUint64(thunk, true)) : view.getUint32(thunk, true)
        if (!value) break
        if (value & (pe32Plus ? 0x8000000000000000 : 0x80000000)) symbols.push(`ordinal:${value & 0xffff}`)
        else { const nameOffset = rvaToOffset(value) + 2; if (nameOffset > 1) symbols.push(asciiZ(view, nameOffset)) }
      }
      imports.push({ dll, symbols })
    }
    facts.imports = imports
  }
  if (exportRva && exportSize) {
    const directory = rvaToOffset(exportRva)
    if (directory > 0) {
      const count = view.getUint32(directory + 24, true)
      const namesRva = view.getUint32(directory + 32, true)
      const exports: string[] = []
      for (let index = 0; index < Math.min(256, count); index += 1) {
        const nameRva = view.getUint32(rvaToOffset(namesRva) + index * 4, true)
        exports.push(asciiZ(view, rvaToOffset(nameRva)))
      }
      facts.exports = exports
    }
  }
  return facts
}

/** 解析 ELF：类别 / 字节序 / 机器类型 / 入口，以及节头表。 */
export function parseElf(data: Uint8Array): BinaryFacts {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const is64 = view.getUint8(4) === 2
  const le = view.getUint8(5) === 1
  const facts: BinaryFacts = { file: '', bytes: data.length, sha256: sha256Of(data), format: 'ELF', bits: is64 ? 64 : 32, littleEndian: le }
  const read16 = (offset: number): number => le ? view.getUint16(offset, true) : view.getUint16(offset, false)
  const read32 = (offset: number): number => le ? view.getUint32(offset, true) : view.getUint32(offset, false)
  const readWord = (offset: number): number => is64
    ? Number(le ? view.getBigUint64(offset, true) : view.getBigUint64(offset, false))
    : read32(offset)
  facts.header = {
    e_type: read16(16),
    e_machine: read16(18),
    e_entry: readWord(24),
    e_phoff: readWord(is64 ? 32 : 28),
    e_shoff: readWord(is64 ? 40 : 32),
  }
  const shoff = Number(facts.header.e_shoff)
  const shentsize = read16(is64 ? 58 : 46)
  const shnum = read16(is64 ? 60 : 48)
  const sections: BinarySection[] = []
  for (let index = 0; index < Math.min(128, shnum) && shoff + index * shentsize + shentsize <= data.length; index += 1) {
    const base = shoff + index * shentsize
    const nameOffset = read32(base)
    const type = read32(base + 4)
    const address = readWord(base + (is64 ? 16 : 12))
    const offset = readWord(base + (is64 ? 24 : 16))
    const size = readWord(base + (is64 ? 32 : 20))
    const slice = data.subarray(offset, Math.min(data.length, offset + size))
    sections.push({ name: String(nameOffset) || `sh${index}`, rva: address, offset, size, entropy: entropyOf(slice), flags: String(type) })
  }
  facts.sections = sections
  return facts
}

/** 提取 ASCII 与 UTF-16LE 可打印字符串，带字节偏移。 */
export function extractStrings(data: Uint8Array, limit = 100): Array<{ offset: number; encoding: string; text: string }> {
  const rows: Array<{ offset: number; encoding: string; text: string }> = []
  const patterns: Array<[string, RegExp]> = [
    ['ascii', /[\x20-\x7e]{4,}/g],
    ['utf16le', /(?:[\x20-\x7e]\x00){4,}/g],
  ]
  for (const [encoding, pattern] of patterns) {
    // latin1 是逐字节映射，正则位置即字节偏移。
    const text = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('latin1')
    for (const match of text.matchAll(pattern)) {
      const raw = match[0]
      rows.push({
        offset: match.index,
        encoding,
        text: (encoding === 'utf16le' ? Buffer.from(raw, 'latin1').toString('utf16le') : raw).slice(0, 500),
      })
      if (rows.length >= limit) return rows
    }
  }
  return rows
}

/**
 * 执行一条分析请求（JSON 协议与旧工作进程一致：{ action, file, limit }）。
 * 只做静态读取；未知动作或缺少依赖时抛出可行动的错误。
 */
export async function runWorker(request: Record<string, unknown>): Promise<Record<string, unknown>> {
  const action = typeof request.action === 'string' ? request.action : ''
  if (action === 'versions') {
    return { node: process.version, builtin: 'TS 内建解析（PE/ELF/字符串）', disassembler: '需外部反汇编器（runtime.json 的 objdump）' }
  }
  const file = typeof request.file === 'string' ? request.file : ''
  if (!file) throw new Error('需要本机文件路径')
  const data = await fs.readFile(file)
  const facts = data.length >= 2 && data[0] === 0x4D && data[1] === 0x5A
    ? parsePe(data)
    : data.length >= 4 && data[0] === 0x7F && data[1] === 0x45 && data[2] === 0x4C && data[3] === 0x46
      ? parseElf(data)
      : { file: '', bytes: data.length, sha256: sha256Of(data), format: 'unknown' as const, magic: Buffer.from(data.subarray(0, 32)).toString('hex') }
  facts.file = file
  if (action === 'binary') return { ...facts }
  if (action === 'strings') {
    const limit = Math.min(200, Math.max(1, Math.floor(Number(request.limit) || 100)))
    return { ...facts, strings: extractStrings(data, limit), limit }
  }
  throw new Error(`未知分析动作：${action}`)
}
