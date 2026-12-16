/**
 * 平台「模型设置」同步的 REAL-composition 回归。
 *
 * 线上症状 1：营销工具设置页一直显示「平台模型同步失败：本地模型配置服务未就绪」，
 * 即使平台侧已经配置好模型渠道。原因是冷启动的自动同步早于 settings/credentials
 * 注入回调，把一次时序问题缓存成了持久错误。这里真实装载插件后同步两次，
 * 断言拿到平台渠道且没有错误。
 *
 * 线上症状 2：平台下发的 AIPDD 渠道与工作台授权各占一条供应商记录。
 * 现在工作台授权就是 AIPDD：授权只把 Key 与模型并进唯一的 `aipdd` 行，
 * 不再保留单独的 `awbotdsh-platform` 行；Key 与 API 聚合设置共用
 * `AIPDD_API_KEY`，按先来先填，已有 Key 绝不被平台值覆盖。
 */
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

interface Report {
  initialError: string
  firstProviderKeys: string[]
  firstError: string
  secondProviderKeys: string[]
  secondError: string
  statusError: string
  aipddKeyOnFirstSync?: string
  aipddKeyFromGrant?: string
  aipddKeyAfterUserEdit?: string
  thirdProviderKeys?: string[]
  aipddDisplayName?: string
  aipddApiKeyEnv?: string
  aipddModels?: string[]
  hasWorkbenchRow?: boolean
  hasPlatformAipddRow?: boolean
  platformComputeOnly?: boolean
  modelDefaultText?: { provider: string; model: string } | null
  modelDefaultUnknown?: { provider: string; model: string } | null
  modelDefaultSnapshot?: Record<string, unknown>
}

async function syncReport(options: { env?: NodeJS.ProcessEnv }): Promise<Report> {
  let report: Report | undefined
  await runLoaderSmoke({
    label: 'api-link platform model sync',
    tempDirPrefix: 'link-model-sync-',
    binScript: resolve(import.meta.dirname, 'fixtures/link-boot.driver.host.ts'),
    libBinScript: resolve(import.meta.dirname, 'fixtures/link-boot.driver.host.ts'),
    configPath: resolve(import.meta.dirname, 'fixtures/link-boot.patch.yml'),
    tsconfigPath: resolve(import.meta.dirname, '../../../../tsconfig.json'),
    ...options.env === undefined ? {} : { env: options.env },
    inspect: async (cwd) => {
      report = JSON.parse(await readFile(resolve(cwd, 'link-boot.json'), 'utf8')) as Report
    },
  })
  if (!report) throw new Error('link boot report missing')
  return report
}

it('syncs platform model channels without caching a not-ready error', async () => {
  const report = await syncReport({})
  expect(report.initialError).not.toContain('未就绪')
  expect(report.firstProviderKeys).toEqual(['doubao'])
  expect(report.firstError).toBe('')
  expect(report.secondProviderKeys).toEqual(['doubao'])
  expect(report.secondError).toBe('')
  expect(report.statusError).toBe('')
}, LOADER_SMOKE_TEST_TIMEOUT_MS)

it('merges the workbench grant into the single AIPDD record and keeps the first key', async () => {
  const report = await syncReport({ env: { LINK_BOOT_AIPDD: '1' } })
  expect(report.firstProviderKeys).toEqual(['aipdd', 'doubao'])
  expect(report.firstError).toBe('')
  expect(report.aipddKeyOnFirstSync).toBe('sk-channel-aipdd')
  expect(report.aipddKeyAfterUserEdit).toBe('sk-user-kept')
  expect(report.thirdProviderKeys).toEqual(['aipdd', 'doubao'])
  expect(report.aipddDisplayName).toBe('AIPDD（AIworkin）')
  expect(report.aipddApiKeyEnv).toBe('AIPDD_API_KEY')
  expect(report.aipddModels).toContain('aipdd-chat')
  expect(report.hasWorkbenchRow).toBe(false)
  expect(report.hasPlatformAipddRow).toBe(false)
}, LOADER_SMOKE_TEST_TIMEOUT_MS)

it('fills the built-in AIPDD key from the workbench grant when no AIPDD channel is sent', async () => {
  const report = await syncReport({ env: { LINK_BOOT_AIPDD: 'grant' } })
  expect(report.firstProviderKeys).toEqual(['doubao'])
  expect(report.aipddKeyFromGrant).toBe('sk-channel-aipdd')
}, LOADER_SMOKE_TEST_TIMEOUT_MS)

it('publishes the configured category defaults and ignores unknown kinds', async () => {
  const report = await syncReport({})
  expect(report.platformComputeOnly).toBe(false)
  expect(report.modelDefaultText).toEqual({ provider: 'doubao', model: 'doubao-pro' })
  expect(report.modelDefaultUnknown).toBeNull()
  expect(report.modelDefaultSnapshot).toEqual({ text: { provider: 'doubao', model: 'doubao-pro' } })
}, LOADER_SMOKE_TEST_TIMEOUT_MS)

it('keeps no AIPDD row under platform-only compute while the saved AIPDD key survives', async () => {
  const report = await syncReport({ env: { LINK_BOOT_AIPDD: '1', LINK_BOOT_COMPUTE_ONLY: '1' } })
  expect(report.platformComputeOnly).toBe(true)
  expect(report.firstProviderKeys).toEqual(['doubao'])
  // 用户已存的 AIPDD 凭据不会被算力限制删除。
  expect(report.aipddKeyAfterUserEdit).toBe('sk-user-kept')
  expect(report.hasWorkbenchRow).toBe(false)
  expect(report.hasPlatformAipddRow).toBe(false)
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
