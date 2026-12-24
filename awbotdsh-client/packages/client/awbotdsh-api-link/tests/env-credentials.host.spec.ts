/**
 * 环境监测的凭据分组：AIPDD 媒体 Key（必需），以及 MediaKit 超清与 TOS 公网参考媒体的凭据存在性。
 * 只检查是否配置，不读取值；MediaKit 优先专用 Key，缺失时才回退通用 VOLCENGINE_API_KEY。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { scanEnvironment } from '../src/environment/scanner.ts'

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'env-credentials-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('环境监测凭据分组', () => {
  it('检查 AIPDD、MediaKit（优先专用 Key）与 TOS 凭据是否存在', async () => {
    const hasCredential = vi.fn(async (ref: string) => ref !== 'VOLC_TOS_ACCESS_KEY_ID')
    const report = await scanEnvironment({
      dshHome: root,
      home: root,
      platform: 'win32',
      env: {},
      run: async () => ({ ok: false, code: 1, stdout: '', stderr: '', error: 'missing' }),
      probe: async () => false,
      hasCredential,
      release: async () => null,
      ipv6: (async () => null) as never,
    })
    expect(report.items.filter(item => item.group === 'credentials').map(item => item.id)).toEqual(['key-aipdd', 'key-mediakit', 'key-tos', 'media-api'])
    expect(hasCredential.mock.calls.map(call => call[0]).sort()).toEqual(['AIPDD_API_KEY', 'VOLCENGINE_MEDIAKIT_API_KEY', 'VOLC_TOS_ACCESS_KEY_ID'])
    const byId = new Map(report.items.map(item => [item.id, item]))
    expect(byId.get('key-mediakit')).toMatchObject({ status: 'ok', required: false })
    expect(byId.get('key-tos')).toMatchObject({ status: 'warn', required: false })
    expect(report.items.some(item => item.id === 'key-volc' || item.id === 'key-drama')).toBe(false)
  })

  it('模型页添加的 MediaKit 提供商声明了引用时优先检查它，缺失提示指向模型页', async () => {
    const hasCredential = vi.fn(async (ref: string) => ref === 'TEAM_MEDIA_KEY')
    const report = await scanEnvironment({
      dshHome: root,
      home: root,
      platform: 'win32',
      env: {},
      run: async () => ({ ok: false, code: 1, stdout: '', stderr: '', error: 'missing' }),
      probe: async () => false,
      hasCredential,
      mediakitRef: async () => 'TEAM_MEDIA_KEY',
      release: async () => null,
      ipv6: (async () => null) as never,
    })
    const mediakit = report.items.find(item => item.id === 'key-mediakit')
    expect(mediakit).toMatchObject({ status: 'ok' })
    expect(hasCredential.mock.calls.map(call => call[0])).toContain('TEAM_MEDIA_KEY')

    hasCredential.mockImplementation(async () => false)
    const missing = await scanEnvironment({
      dshHome: root,
      home: root,
      platform: 'win32',
      env: {},
      run: async () => ({ ok: false, code: 1, stdout: '', stderr: '', error: 'missing' }),
      probe: async () => false,
      hasCredential,
      mediakitRef: async () => 'TEAM_MEDIA_KEY',
      release: async () => null,
      ipv6: (async () => null) as never,
    })
    const hint = missing.items.find(item => item.id === 'key-mediakit')?.hint?.zh ?? ''
    expect(hint).toContain('设置 → 模型 → 第三方模型提供商')
    expect(hint).toContain('火山引擎 AI MediaKit')
  })
})
