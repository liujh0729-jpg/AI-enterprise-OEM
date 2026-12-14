/**
 * 旧配置搬迁的解析与挂载取值回归。
 *
 * 这两处都是"看起来成功、实际没生效"的位置：解析漏了就读不到旧值，
 * 挂载顺序错了就会话仍按默认端点，用户外部 MCP 客户端连不上且没有报错。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { migrateLegacyConfig, readLegacyConfig } from '../src/core/config-migration.ts'
import { resolveMountConfig } from '../src/integrations/mcp.ts'

const DOCUMENT = `plugins:
  - id: awbotdsh-mcp
    name: '@aipdd/dsh-awbotdsh-mcp'
    config:
      path: /internal/mcp
      consent: auto
  - id: media-api
    name: '@aipdd/dsh-awbotdsh-media-api'
    config:
      billing: points
      showCost: false
`

describe('readLegacyConfig', () => {
  it('读出两个旧命名空间的配置值', () => {
    const { patch, found } = readLegacyConfig(DOCUMENT)
    expect(found.sort()).toEqual(['awbotdsh-mcp', 'media-api'])
    expect(patch).toMatchObject({ path: '/internal/mcp', consent: 'auto', billing: 'points', showCost: false })
  })

  it('档案里没有旧条目时返回空补丁', () => {
    expect(readLegacyConfig('plugins:\n  - id: other\n').patch).toEqual({})
    expect(readLegacyConfig('').patch).toEqual({})
  })

  it('同名字段以先出现的旧条目为准，不互相覆盖', () => {
    const { patch } = readLegacyConfig(`plugins:
  - id: awbotdsh-mcp
    config:
      path: /first
  - id: media-api
    config:
      path: /second
`)
    expect(patch.path).toBe('/first')
  })
})

describe('migrateLegacyConfig', () => {
  it('首次搬迁写入并落标记，二次运行不再覆盖用户新值', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'api-link-migrate-'))
    try {
      const marker = join(dir, 'config-migrated.json')
      const replaced: Array<Record<string, unknown>> = []
      const first = await migrateLegacyConfig({
        readDocument: async () => DOCUMENT,
        replace: async (patch) => { replaced.push(patch) },
        marker,
      })
      expect(first.skipped).toBe(false)
      expect(first.values).toMatchObject({ path: '/internal/mcp', billing: 'points' })
      expect(replaced.length).toBe(1)

      const second = await migrateLegacyConfig({
        readDocument: async () => DOCUMENT,
        replace: async (patch) => { replaced.push(patch) },
        marker,
      })
      expect(second.skipped).toBe(true)
      expect(replaced.length).toBe(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('标记文件记录来源与搬到的键，便于排障', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'api-link-marker-'))
    try {
      const marker = join(dir, 'config-migrated.json')
      await migrateLegacyConfig({
        readDocument: async () => DOCUMENT,
        replace: async () => undefined,
        marker,
      })
      const written = JSON.parse(await (await import('node:fs/promises')).readFile(marker, 'utf8')) as {
        found: string[]
        moved: string[]
      }
      expect(written.found).toEqual(expect.arrayContaining(['awbotdsh-mcp', 'media-api']))
      expect(written.moved).toEqual(expect.arrayContaining(['path', 'billing']))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('resolveMountConfig', () => {
  it('搬迁值优先：引用还没重载时不能退回默认端点', () => {
    expect(resolveMountConfig({ path: '/internal/mcp' }, { path: '/mcp', consent: 'elicit' }))
      .toEqual({ path: '/internal/mcp', consent: 'elicit' })
  })

  it('没有搬迁值时用当前引用，空字符串不算有效值', () => {
    expect(resolveMountConfig({}, { path: '/mcp', consent: 'auto' })).toEqual({ path: '/mcp', consent: 'auto' })
    expect(resolveMountConfig({ path: '' }, { path: '/mcp', consent: 'elicit' }).path).toBe('/mcp')
    expect(resolveMountConfig({ path: 42 }, { path: '/mcp', consent: 'elicit' }).path).toBe('/mcp')
  })
})
