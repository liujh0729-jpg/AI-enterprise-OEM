import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { scanZip } from '../../src/appcenter/extract.ts'
import { installFromBytes, uninstallApp, MAX_INSTALLED_BYTES } from '../../src/appcenter/apply.ts'
import { AppCenterStore } from '../../src/appcenter/store.ts'
import type { AppCenterEntry } from '../../src/appcenter/manifest.ts'

let root = ''
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'ec-appcenter-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

function entryOf(bytes: Uint8Array): AppCenterEntry {
  return {
    appId: 'app_demo',
    name: 'Demo',
    version: '1.0.0',
    runtime: 'G1',
    entry: 'index.html',
    size: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    download: 'https://github.com/owner/repo/releases/download/v1.0.0/demo.zip',
    permissions: {},
    p2pContribution: 'required',
  }
}

describe('应用包解压与安装', () => {
  it('扫描正常包并还原文件', () => {
    const bytes = zipSync({ 'index.html': strToU8('<h1>hi</h1>'), 'assets/a.txt': strToU8('a') })
    const scan = scanZip(bytes)
    expect(scan.entries.map(item => item.path).sort()).toEqual(['assets/a.txt', 'index.html'])
    expect(new TextDecoder().decode(scan.files.get('index.html'))).toBe('<h1>hi</h1>')
  })

  it('拒绝路径穿越', () => {
    const bytes = zipSync({ '../evil.txt': strToU8('x') })
    expect(() => scanZip(bytes)).toThrow(/不安全的条目路径/)
  })

  it('安装落盘并写入台账', async () => {
    const bytes = zipSync({ 'index.html': strToU8('<h1>hi</h1>') })
    const entry = entryOf(bytes)
    const store = new AppCenterStore(join(root, 'market'))
    const result = await installFromBytes({ entry, bytes, appsDir: join(root, 'apps'), sourceRepo: 'owner/repo', store })
    expect(result.installed.appId).toBe('app_demo')
    expect(await readFile(join(root, 'apps', 'app_demo', '1.0.0', 'index.html'), 'utf8')).toBe('<h1>hi</h1>')
    expect((await stat(join(root, 'market', 'installed.json'))).size).toBeGreaterThan(0)
  })

  it('卸载删除目录与台账记录', async () => {
    const bytes = zipSync({ 'index.html': strToU8('x') })
    const entry = entryOf(bytes)
    const store = new AppCenterStore(join(root, 'market'))
    await installFromBytes({ entry, bytes, appsDir: join(root, 'apps'), sourceRepo: 'owner/repo', store })
    const result = await uninstallApp({ appId: 'app_demo', appsDir: join(root, 'apps'), store })
    expect(result.removed).toBe(true)
    await expect(stat(join(root, 'apps', 'app_demo'))).rejects.toBeTruthy()
    await store.init()
    expect(store.list()).toHaveLength(0)
  })

  it('安装与卸载写入审计日志', async () => {
    const bytes = zipSync({ 'index.html': strToU8('x') })
    const entry = entryOf(bytes)
    const store = new AppCenterStore(join(root, 'market'))
    const auditFile = join(root, 'market', 'audit.jsonl')
    await installFromBytes({ entry, bytes, appsDir: join(root, 'apps'), sourceRepo: 'owner/repo', store, auditFile })
    await uninstallApp({ appId: 'app_demo', appsDir: join(root, 'apps'), store, auditFile })
    const lines = (await readFile(auditFile, 'utf8')).trim().split(String.fromCharCode(10)).map(line => JSON.parse(line) as { action: string; appId: string })
    expect(lines.map(line => line.action)).toEqual(['install', 'uninstall'])
    expect(lines.every(line => line.appId === 'app_demo')).toBe(true)
  })

  it('超过总容量上限时拒绝安装', async () => {
    const store = new AppCenterStore(join(root, 'market'))
    await store.init()
    await store.upsert({
      appId: 'app_big',
      version: '1.0.0',
      sha256: 'b'.repeat(64),
      runtime: 'G1',
      installedAt: new Date().toISOString(),
      sourceRepo: 'owner/repo',
      size: MAX_INSTALLED_BYTES,
    })
    const bytes = zipSync({ 'index.html': strToU8('x') })
    const entry = entryOf(bytes)
    await expect(installFromBytes({ entry, bytes, appsDir: join(root, 'apps'), sourceRepo: 'owner/repo', store }))
      .rejects.toThrow(/容量超过上限/)
    await expect(stat(join(root, 'apps', 'app_demo'))).rejects.toBeTruthy()
  })

  it('哈希不匹配时拒绝安装且不落盘', async () => {
    const bytes = zipSync({ 'index.html': strToU8('x') })
    const entry = { ...entryOf(bytes), sha256: 'a'.repeat(64) }
    const store = new AppCenterStore(join(root, 'market'))
    await expect(installFromBytes({ entry, bytes, appsDir: join(root, 'apps'), sourceRepo: 'owner/repo', store }))
      .rejects.toThrow(/校验失败|文件大小|sha256/i)
    await expect(stat(join(root, 'apps', 'app_demo'))).rejects.toBeTruthy()
  })
})
