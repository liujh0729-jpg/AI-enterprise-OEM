import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppCenterError, type AppCenterEntry } from '../../src/appcenter/manifest.ts'
import {
  DEFAULT_MAX_COMPRESSION_RATIO,
  buildInstallPlan,
  extractPackage,
  safeRelativePath,
  verifyPackage,
  type ArchiveExtractor,
  type InstallPlan,
  type ZipEntryInfo,
} from '../../src/appcenter/install.ts'

let root = ''

const ZIP_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4])
const ZIP_SHA = createHash('sha256').update(ZIP_BYTES).digest('hex')

function entry(overrides: Partial<AppCenterEntry> = {}): AppCenterEntry {
  return {
    appId: 'app_demo',
    name: '演示小游戏',
    version: '1.0.0',
    runtime: 'G1',
    entry: 'index.html',
    size: ZIP_BYTES.byteLength,
    sha256: ZIP_SHA,
    download: 'https://github.com/owner/repo/releases/download/v1.0.0/demo.zip',
    permissions: {},
    p2pContribution: 'required',
    ...overrides,
  }
}

function files(...paths: string[]): ZipEntryInfo[] {
  return paths.map(path => ({ path, uncompressedBytes: 100, compressedBytes: 50 }))
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'awbotdsh-appcenter-install-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('safeRelativePath', () => {
  it('normalizes ordinary package paths', () => {
    expect(safeRelativePath('index.html')).toBe('index.html')
    expect(safeRelativePath('js/game.min.js')).toBe('js/game.min.js')
    expect(safeRelativePath('./assets/./tile.png')).toBe('assets/tile.png')
    expect(safeRelativePath('assets//tile.png')).toBe('assets/tile.png')
    expect(safeRelativePath('assets\\tile.png')).toBe('assets/tile.png')
  })

  it('rejects absolute paths, drive letters, UNC and NUL', () => {
    expect(safeRelativePath('/etc/passwd')).toBeNull()
    expect(safeRelativePath('\\windows\\system32')).toBeNull()
    expect(safeRelativePath('C:/Windows/System32/drivers/x.sys')).toBeNull()
    expect(safeRelativePath('c:x.html')).toBeNull()
    expect(safeRelativePath('//server/share/x')).toBeNull()
    expect(safeRelativePath('a\0b')).toBeNull()
    expect(safeRelativePath('')).toBeNull()
    expect(safeRelativePath(undefined)).toBeNull()
    expect(safeRelativePath(42)).toBeNull()
  })

  it('rejects every traversal segment', () => {
    expect(safeRelativePath('..')).toBeNull()
    expect(safeRelativePath('../evil.html')).toBeNull()
    expect(safeRelativePath('a/../../evil.html')).toBeNull()
    expect(safeRelativePath('a/..')).toBeNull()
    expect(safeRelativePath('a\\..\\b')).toBeNull()
  })

  it('rejects Windows device names and over-long segments', () => {
    expect(safeRelativePath('CON')).toBeNull()
    expect(safeRelativePath('assets/NUL')).toBeNull()
    expect(safeRelativePath('com1.txt')).toBeNull()
    expect(safeRelativePath(`${'a'.repeat(256)}.js`)).toBeNull()
    expect(safeRelativePath(`deep/${'a'.repeat(1024)}.js`)).toBeNull()
  })
})

describe('verifyPackage', () => {
  it('accepts bytes whose sha256 and size match the manifest', async () => {
    const result = await verifyPackage({ bytes: ZIP_BYTES }, { sha256: `sha256:${ZIP_SHA.toUpperCase()}`, size: ZIP_BYTES.byteLength })
    expect(result).toMatchObject({ ok: true, sha256: ZIP_SHA, size: ZIP_BYTES.byteLength })
    expect(result.errors).toEqual([])
  })

  it('rejects a tampered package and reports the actual digest', async () => {
    const result = await verifyPackage({ bytes: ZIP_BYTES }, { sha256: 'b'.repeat(64), size: ZIP_BYTES.byteLength })
    expect(result.ok).toBe(false)
    expect(result.sha256).toBe(ZIP_SHA)
    expect(result.errors.map(error => error.code)).toEqual(['package.sha256-mismatch'])
  })

  it('rejects a size mismatch even when the digest matches', async () => {
    const result = await verifyPackage({ bytes: ZIP_BYTES }, { sha256: ZIP_SHA, size: ZIP_BYTES.byteLength + 1 })
    expect(result.errors.map(error => error.code)).toEqual(['package.size-mismatch'])
  })

  it('refuses a package above the byte ceiling', async () => {
    const result = await verifyPackage({ bytes: ZIP_BYTES }, { sha256: ZIP_SHA, maxBytes: 4 })
    expect(result.ok).toBe(false)
    expect(result.errors.map(error => error.code)).toEqual(['package.too-large'])
  })

  it('rejects a malformed manifest digest without hashing twice', async () => {
    const result = await verifyPackage({ bytes: ZIP_BYTES }, { sha256: 'not-a-digest' })
    expect(result.errors.map(error => error.code)).toEqual(['sha256.invalid'])
  })

  it('verifies a package on disk and skips oversized files before reading', async () => {
    const file = join(root, 'demo.zip')
    await writeFile(file, ZIP_BYTES)
    expect(await verifyPackage({ file }, { sha256: ZIP_SHA, size: ZIP_BYTES.byteLength })).toMatchObject({ ok: true, sha256: ZIP_SHA })
    const oversized = await verifyPackage({ file }, { sha256: ZIP_SHA, maxBytes: 2 })
    expect(oversized.errors.map(error => error.code)).toEqual(['package.too-large'])
    expect(oversized.size).toBe(ZIP_BYTES.byteLength)
  })
})

describe('buildInstallPlan', () => {
  const planOptions = () => ({ rootDir: join(root, 'apps', 'app_demo') })

  it('plans a safe archive and pins the declared entry', () => {
    const result = buildInstallPlan(entry(), files('index.html', 'js/game.js', 'assets/tile.png'), planOptions())
    expect(result.errors).toEqual([])
    expect(result.plan).toMatchObject({ appId: 'app_demo', version: '1.0.0', runtime: 'G1', entry: 'index.html', files: 3, directories: 0, totalBytes: 300 })
    expect(result.plan?.entries.map(item => item.path)).toEqual(['index.html', 'js/game.js', 'assets/tile.png'])
  })

  it('rejects traversal, absolute and device-name entries (Zip Slip)', () => {
    const result = buildInstallPlan(entry(), files('index.html', '../evil.html', '/etc/passwd', 'CON'), planOptions())
    expect(result.plan).toBeNull()
    const codes = result.errors.map(error => error.code)
    expect(codes.filter(code => code === 'archive.unsafe-path')).toHaveLength(3)
  })

  it('rejects symlink entries', () => {
    const result = buildInstallPlan(entry(), [...files('index.html'), { path: 'link', uncompressedBytes: 10, symlink: true }], planOptions())
    expect(result.plan).toBeNull()
    expect(result.errors.map(error => error.code)).toEqual(['archive.symlink'])
  })

  it('rejects an archive with too many entries', () => {
    const many = Array.from({ length: 6 }, (_unused, index) => ({ path: `f${index}.js`, uncompressedBytes: 1 }))
    const result = buildInstallPlan(entry(), [...many, { path: 'index.html', uncompressedBytes: 1 }], { ...planOptions(), maxEntries: 3 })
    expect(result.errors.map(error => error.code)).toContain('archive.too-many-entries')
  })

  it('rejects a decompression bomb by total size, entry size and ratio', () => {
    const tooLarge = buildInstallPlan(entry(), [{ path: 'index.html', uncompressedBytes: 10_000_000, compressedBytes: 1_000_000 }], { ...planOptions(), maxTotalBytes: 1000 })
    expect(tooLarge.errors.map(error => error.code)).toContain('archive.too-large')

    const entryTooLarge = buildInstallPlan(entry(), files('index.html'), { ...planOptions(), maxEntryBytes: 10 })
    expect(entryTooLarge.errors.map(error => error.code)).toContain('archive.entry-too-large')

    const ratio = buildInstallPlan(entry(), [...files('index.html'), { path: 'payload.bin', uncompressedBytes: 100_000, compressedBytes: 1 }], { ...planOptions(), maxTotalBytes: 1_000_000 })
    expect(ratio.errors.map(error => error.code)).toEqual(['archive.compression-ratio'])
    expect(DEFAULT_MAX_COMPRESSION_RATIO).toBeGreaterThan(100)
  })

  it('rejects case-insensitive collisions that would overwrite each other on Windows', () => {
    const result = buildInstallPlan(entry(), files('index.html', 'JS/game.js', 'js/game.js'), planOptions())
    expect(result.errors.map(error => error.code)).toEqual(['archive.path-collision'])
    const duplicate = buildInstallPlan(entry(), files('index.html', 'index.html'), planOptions())
    expect(duplicate.errors.map(error => error.code)).toEqual(['archive.path-collision'])
  })

  it('rejects an archive without the declared entry', () => {
    const result = buildInstallPlan(entry(), files('main.html'), planOptions())
    expect(result.errors.map(error => error.code)).toEqual(['entry.not-found'])
  })

  it('rejects a plan when the download host is not allowlisted', () => {
    const result = buildInstallPlan(entry({ download: 'https://evil.example.com/demo.zip' }), files('index.html'), planOptions())
    expect(result.errors.map(error => error.code)).toContain('download.invalid')
  })

  it('rejects a plan without an injected sandbox root', () => {
    const result = buildInstallPlan(entry(), files('index.html'), { rootDir: ' ' })
    expect(result.errors.map(error => error.code)).toEqual(['plan.root-missing'])
  })
})

describe('extractPackage', () => {
  function requirePlan(): InstallPlan {
    const result = buildInstallPlan(entry(), files('index.html'), { rootDir: join(root, 'app') })
    if (!result.plan) throw new Error(`plan rejected: ${JSON.stringify(result.errors)}`)
    return result.plan
  }

  it('fails with an explicit unzip-unavailable error when no extractor is injected', async () => {
    const plan = requirePlan()
    await expect(extractPackage(ZIP_BYTES, plan, null, join(root, 'app'))).rejects.toMatchObject({
      code: 'unzip-unavailable',
    })
    await expect(extractPackage(ZIP_BYTES, plan, null, join(root, 'app'))).rejects.toBeInstanceOf(AppCenterError)
  })

  it('delegates to an injected extractor and re-checks every entry against the plan', async () => {
    const plan = requirePlan()
    const extracted: string[] = []
    const extractor: ArchiveExtractor = {
      list: async () => files('index.html'),
      extract: async (_bytes, _plan, destination) => { extracted.push(destination) },
    }
    await extractPackage(ZIP_BYTES, plan, extractor, join(root, 'app'))
    expect(extracted).toEqual([join(root, 'app')])

    const hostile: ArchiveExtractor = {
      list: async () => files('index.html', 'extra.js'),
      extract: async () => undefined,
    }
    await expect(extractPackage(ZIP_BYTES, plan, hostile, join(root, 'app'))).rejects.toMatchObject({ code: 'archive.plan-mismatch' })
  })
})
