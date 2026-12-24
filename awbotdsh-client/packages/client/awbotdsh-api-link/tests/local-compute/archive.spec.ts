import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { deflateRawSync, gzipSync } from 'node:zlib'
import { commonTopDir, extractArchive, readTarGzEntries, readZipEntries, safeJoin, stripTopDir, verifyArchive } from '../../src/local-compute/runtime/archive.js'

/**
 * 用最小字节手工构造 zip / tar.gz，保证不依赖第三方打包工具，
 * 并覆盖 zip-slip、顶层目录剥离与摘要校验。
 */
function buildZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name)
    const compressed = deflateRawSync(entry.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const localFull = Buffer.concat([local, name, compressed])
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(Buffer.concat([central, name]))
    locals.push(localFull)
    offset += localFull.length
  }
  const centralDir = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralDir, eocd])
}

function buildTarGz(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const blocks: Buffer[] = []
  for (const entry of entries) {
    const header = Buffer.alloc(512)
    header.write(entry.name, 0, 'utf8')
    header.write('0000644\0', 100, 'ascii')
    header.write(entry.data.length.toString(8).padStart(11, '0') + '\0', 124, 'ascii')
    header.write('0', 156, 'ascii')
    header.write('ustar\0', 257, 'ascii')
    let sum = 0
    for (const byte of header) sum += byte
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii')
    blocks.push(header, entry.data, Buffer.alloc((512 - (entry.data.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

let dir = ''
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'lc-archive-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

describe('运行时压缩包处理（移植自参考实现）', () => {
  it('拒绝绝对路径与 .. 逃逸（zip-slip）', () => {
    expect(() => safeJoin(dir, '../../etc/passwd')).toThrow('非法路径')
    expect(() => safeJoin(dir, '/abs/path')).toThrow('非法路径')
    expect(() => safeJoin(dir, 'C:/windows/system32')).toThrow('非法路径')
    expect(safeJoin(dir, 'bin/tool.exe')).toContain('tool.exe')
  })

  it('统一顶层目录剥离：只有全部条目在同一目录下才剥离', () => {
    expect(commonTopDir([{ name: 'runtime-1.0/', isDir: true }, { name: 'runtime-1.0/bin/tool', isDir: false }])).toBe('runtime-1.0')
    expect(commonTopDir([{ name: 'ollama.exe', isDir: false }, { name: 'lib/ollama/server.exe', isDir: false }])).toBeUndefined()
    expect(stripTopDir('runtime-1.0/bin/tool', 'runtime-1.0')).toBe('bin/tool')
    expect(stripTopDir('runtime-1.0', 'runtime-1.0')).toBe('')
  })

  it('解压 zip 并剥离统一顶层目录', async () => {
    const archive = join(dir, 'runtime.zip')
    await writeFile(archive, buildZip([
      { name: 'runtime-1.0/', data: Buffer.alloc(0) },
      { name: 'runtime-1.0/bin/tool.exe', data: Buffer.from('tool') },
    ]))
    const dest = join(dir, 'dest')
    const written = await extractArchive({ path: archive }, dest)
    expect(written).toEqual(['bin/tool.exe'])
    expect((await readFile(join(dest, 'bin/tool.exe'))).toString()).toBe('tool')
  })

  it('解压 tar.gz 并剥离统一顶层目录', async () => {
    const archive = join(dir, 'runtime.tar.gz')
    await writeFile(archive, buildTarGz([{ name: 'runtime-1.0/bin/tool', data: Buffer.from('bin') }]))
    const dest = join(dir, 'dest')
    await extractArchive({ path: archive }, dest)
    expect((await readFile(join(dest, 'bin/tool'))).toString()).toBe('bin')
  })

  it('混合根布局不剥离顶层', () => {
    const entries = readZipEntries(buildZip([
      { name: 'ollama.exe', data: Buffer.from('exe') },
      { name: 'lib/ollama/server.exe', data: Buffer.from('server') },
    ]))
    expect(commonTopDir(entries)).toBeUndefined()
  })

  it('tar.gz 条目解析', () => {
    const entries = readTarGzEntries(buildTarGz([{ name: 'a/b.txt', data: Buffer.from('x') }]))
    expect(entries).toMatchObject([{ name: 'a/b.txt', isDir: false }])
  })

  it('大小与 SHA-256 校验', async () => {
    const file = join(dir, 'f.bin')
    await writeFile(file, 'abc')
    await expect(verifyArchive(file, { fileSize: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' })).resolves.toBeUndefined()
    await expect(verifyArchive(file, { fileSize: 4, sha256: '' })).rejects.toThrow('大小校验失败')
    await expect(verifyArchive(file, { fileSize: 0, sha256: 'deadbeef' })).rejects.toThrow('SHA256')
  })
})
