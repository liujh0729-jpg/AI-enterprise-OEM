import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

it('mounts the insight plugin through the shipped headless Loader with the loopback web server', async () => {
  let report: { tools: string[]; skills: string[]; services: Record<string, boolean> } | undefined
  const driver = resolve(import.meta.dirname, 'fixtures/insight-boot.driver.host.ts')
  await runLoaderSmoke({
    label: 'insight REAL composition',
    tempDirPrefix: 'insight-boot-',
    binScript: driver,
    libBinScript: driver,
    configPath: resolve(import.meta.dirname, 'fixtures/insight-boot.patch.yml'),
    tsconfigPath: resolve(import.meta.dirname, '../../../../tsconfig.json'),
    inspect: async (cwd) => {
      report = JSON.parse(await readFile(resolve(cwd, 'insight-boot.json'), 'utf8')) as typeof report
    },
  })
  if (!report) throw new Error('boot report missing')
  expect(report.services).toMatchObject({
    webServer: true,
    credentials: true,
    llm: true,
    web: true,
    agentDefaultModel: true,
    tools: true,
    skills: true,
  })
  expect(report.tools).toEqual(expect.arrayContaining([
    'intelligent_work_overview',
    'intelligent_work_collect',
    'bigdata_datasets',
    'bigdata_query',
    'intelligent_work_bi_ask',
  ]))
  expect(report.skills).toContain('awbotdsh-intelligent-work')
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
