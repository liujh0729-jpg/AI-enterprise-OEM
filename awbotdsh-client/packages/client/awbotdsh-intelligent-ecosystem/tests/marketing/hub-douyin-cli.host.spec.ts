import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compareVersions, detectCommands, extractExecutable, findDouyinCli, findInJson, stripInternalUrls } from '../../src/awb-marketing/hub/hub-douyin-cli.ts'
import { gzipSync } from 'node:zlib'

describe('douyin cli adapter', () => {
  it('compares semantic versions', () => {
    expect(compareVersions('1.0.12', '1.0.6')).toBeGreaterThan(0)
    expect(compareVersions('v1.0.6', '1.0.6')).toBe(0)
    expect(compareVersions('1.0.2', '1.0.10')).toBeLessThan(0)
    expect(compareVersions('', '1.0.0')).toBeLessThan(0)
  })

  it('detects available top-level commands from help text, with a safe fallback', () => {
    expect(detectCommands('Usage: douyin-open-cli <command>\n  auth   login/logout\n  video  list/text')).toEqual(['auth', 'video'])
    expect(detectCommands('auth login --begin\nsearch works')).toEqual(['auth', 'search'])
    expect(detectCommands('')).toEqual(['auth', 'video'])
  })

  it('finds fields in nested CLI payloads even when wrapped', () => {
    const payload = { code: 0, data: { result: { VideoList: [{ AwemeId: '123', Desc: '标题' }] } } }
    expect(findInJson(payload, ['VideoList'])).toEqual([{ AwemeId: '123', Desc: '标题' }])
    expect(findInJson(payload, ['Desc'])).toBe('标题')
    expect(findInJson(payload, ['missing'])).toBeUndefined()
  })

  it('strips internal byted URLs from official text', () => {
    expect(stripInternalUrls('开场白 http://image-dy-1.byted.org/frame.jpg 正文')).toBe('开场白 正文')
  })

  it('extracts a stored zip entry and gunzipped tar entry', () => {
    // 最小 stored zip：一个本地文件头 + 中央目录 + EOCD，内容为 "hello"。
    const name = Buffer.from('douyin-open-cli.exe')
    const content = Buffer.from('hello')
    const local = Buffer.alloc(30 + name.length + content.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(0, 8) // stored
    local.writeUInt32LE(content.length, 18)
    local.writeUInt32LE(content.length, 22)
    local.writeUInt16LE(name.length, 26)
    name.copy(local, 30)
    content.copy(local, 30 + name.length)
    const central = Buffer.alloc(46 + name.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(0, 10)
    central.writeUInt32LE(content.length, 20)
    central.writeUInt16LE(name.length, 28)
    name.copy(central, 46)
    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50, 0)
    eocd.writeUInt32LE(local.length, 16)
    const zip = new Uint8Array(Buffer.concat([local, central, eocd]))
    expect(Buffer.from(extractExecutable(zip, 'zip', 'douyin-open-cli.exe')).toString()).toBe('hello')
    // tar.gz：512 字节头 + 数据块 + 结束块，gzip 压缩。
    const tar = Buffer.alloc(1024)
    Buffer.from('douyin-open-cli').copy(tar, 0)
    Buffer.from('0000005\0').copy(tar, 124) // size 八进制 5
    Buffer.from('hello').copy(tar, 512)
    expect(Buffer.from(extractExecutable(new Uint8Array(gzipSync(tar)), 'tar.gz', 'douyin-open-cli')).toString()).toBe('hello')
  })

  it('prefers an explicit binary path, then the bundled CLI, and ignores missing candidates', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dy-cli-'))
    try {
      const explicit = join(dir, 'explicit.exe')
      const bundled = join(dir, 'bundled')
      mkdirSync(bundled)
      writeFileSync(explicit, 'x')
      writeFileSync(join(bundled, 'douyin-open-cli.exe'), 'x')
      const env = { LOCALAPPDATA: join(dir, 'nope'), PATH: '' } as NodeJS.ProcessEnv
      // 内置优先于本机默认安装位置。
      expect(findDouyinCli('', env, 'win32', bundled)).toBe(join(bundled, 'douyin-open-cli.exe'))
      // 显式路径优先于内置。
      expect(findDouyinCli(explicit, env, 'win32', bundled)).toBe(explicit)
      // 两者都没有时返回空串。
      expect(findDouyinCli(join(dir, 'missing.exe'), env, 'win32', join(dir, 'none'))).toBe('')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
