import { describe, expect, it } from 'vitest'
import { RealmService, type ServiceContext } from '../src/service.ts'

const context: ServiceContext = {
  get: () => undefined,
  logger: { info: () => undefined, warn: () => undefined },
}

describe('依赖阻塞态', () => {
  it('生态缺失时 status 返回阻塞，不初始化存档', async () => {
    const service = new RealmService(context)
    const status = await service.status()
    expect(status.ok).toBe(false)
    if (!status.ok && status.dependency.state === 'blocked') {
      expect(status.dependency.problem.code).toBe('ECOSYSTEM_REQUIRED')
      expect(status.dependency.problem.missing).toContain('awbotdshP2P')
    }
    await expect(service.startExpedition()).rejects.toMatchObject({ code: 'ECOSYSTEM_REQUIRED' })
    service.dispose()
  })
})
