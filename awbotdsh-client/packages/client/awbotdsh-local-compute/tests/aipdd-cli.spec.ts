import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  aipddCapabilities,
  currentAipddCliPlatform,
  parseAipddCliJson,
  resolveAipddCli,
} from '../src/runtime/aipdd-cli.js'

/**
 * 随包 AIPDD CLI 的定位与 JSON 解析：
 * 只看清单和文件结构，不执行二进制。
 */
const tempDirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lc-aipdd-cli-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function writeCli(root: string, platform: string, artifact = 'aipdd.exe'): void {
  mkdirSync(join(root, 'cli', platform), { recursive: true })
  writeFileSync(join(root, 'cli', 'manifest.json'), JSON.stringify({ version: '0.1.2', artifact }))
  writeFileSync(join(root, 'cli', platform, artifact), 'fake binary')
}

describe('随包 AIPDD CLI', () => {
  it('按平台解析清单指向的二进制', () => {
    const root = tempDir()
    writeCli(root, 'win32-x64')
    const resolved = resolveAipddCli('win32-x64', join(root, 'lib'))
    expect(resolved.ok).toBe(true)
    if (resolved.ok) expect(resolved.executable).toBe(join(root, 'cli', 'win32-x64', 'aipdd.exe'))
  })

  it('清单缺失或产物缺失时给出原因', () => {
    const empty = tempDir()
    const missingManifest = resolveAipddCli('win32-x64', empty)
    expect(missingManifest.ok).toBe(false)
    if (!missingManifest.ok) expect(missingManifest.reason).toContain('未找到随包 AIPDD CLI 清单')
    const root = tempDir()
    mkdirSync(join(root, 'cli'), { recursive: true })
    writeFileSync(join(root, 'cli', 'manifest.json'), JSON.stringify({ version: '0.1.2', artifact: 'aipdd.exe' }))
    const missingArtifact = resolveAipddCli('win32-x64', root)
    expect(missingArtifact.ok).toBe(false)
    if (!missingArtifact.ok) expect(missingArtifact.reason).toContain('产物缺失')
  })

  it('不支持的平台返回原因', () => {
    const resolved = resolveAipddCli(null, tempDir())
    expect(resolved.ok).toBe(false)
    if (!resolved.ok) expect(resolved.reason).toContain('不支持')
    expect(currentAipddCliPlatform('linux', 'x64')).toBeNull()
    expect(currentAipddCliPlatform('win32', 'x64')).toBe('win32-x64')
  })

  it('解析 CLI 的 JSON 输出与能力目录，忽略前后非 JSON 行', () => {
    const json = parseAipddCliJson('downloading...\n{"ok":true,"logged_in":false,"catalog":{"capabilities":[{"capability":"funasr","task_type":"transcription","executor":"funasr","local":{"ready":false,"code":"DEPENDENCY_MISSING","message":"缺少依赖"},"trial_id":null}]}}\n')
    expect(json?.ok).toBe(true)
    const capabilities = aipddCapabilities(json)
    expect(capabilities).toEqual([{
      capability: 'funasr', taskType: 'transcription', executor: 'funasr',
      localReady: false, localCode: 'DEPENDENCY_MISSING', localMessage: '缺少依赖', trialId: null,
    }])
    expect(parseAipddCliJson('not json')).toBeNull()
  })
})
