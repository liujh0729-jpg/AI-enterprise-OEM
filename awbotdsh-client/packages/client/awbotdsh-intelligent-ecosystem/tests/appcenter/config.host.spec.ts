import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadSources, saveSources, sourceOfInput } from '../../src/appcenter/config.ts'

let root = ''
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ec-appcenter-config-'))
  process.env.DSH_HOME = root
})
afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(root, { recursive: true, force: true })
})

describe('应用中心来源配置', () => {
  it('保存后按顺序读回，保留官方标记与公钥', async () => {
    await saveSources([
      { owner: 'owner', repo: 'repo', ref: 'v1', refKind: 'tag', pubKey: 'PEM', official: true },
      { owner: 'other', repo: 'apps' },
    ])
    expect(await loadSources()).toEqual([
      { owner: 'owner', repo: 'repo', ref: 'v1', refKind: 'tag', pubKey: 'PEM', official: true },
      { owner: 'other', repo: 'apps' },
    ])
  })

  it('拒绝非法仓库地址，接受 owner/repo 与完整 URL', () => {
    expect(sourceOfInput({ repo: 'not a repo' })).toBeNull()
    expect(sourceOfInput({ repo: 'owner/repo', official: true })).toMatchObject({ owner: 'owner', repo: 'repo', official: true })
    expect(sourceOfInput({ repo: 'https://github.com/owner/repo' })).toMatchObject({ owner: 'owner', repo: 'repo' })
  })
})
