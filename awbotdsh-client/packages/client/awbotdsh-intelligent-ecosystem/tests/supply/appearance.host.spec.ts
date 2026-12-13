import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SupplyService } from '../../src/supply/service.ts'

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'awbotdsh-supply-appearance-'))
  process.env.DSH_HOME = root
})

afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(root, { recursive: true, force: true })
})

function makeCtx (): Context {
  const ctx = new Context()
  ctx.provide('credentials', {
    resolve: async () => undefined,
    describe: async () => ({ configured: false, source: '', writable: true, masked: '' }),
  } as never)
  return ctx
}

describe('供需插件外观偏好', () => {
  it('默认跟随客户端，写入后跨实例保留，非法值回到跟随', async () => {
    const first = await SupplyService.create(makeCtx())
    expect(await first.appearance()).toBe('follow')
    await first.setAppearance('light')
    expect(await first.appearance()).toBe('light')
    first.dispose()

    const second = await SupplyService.create(makeCtx())
    expect((await second.status()).appearance).toBe('light')
    await second.setAppearance('purple')
    expect((await second.status()).appearance).toBe('follow')
    second.dispose()
  })
})
