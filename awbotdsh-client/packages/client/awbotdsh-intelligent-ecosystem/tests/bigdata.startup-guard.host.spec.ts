import { describe, expect, it } from 'vitest'
import { BigDataService } from '../src/bigdata/service.ts'

/**
 * 后台/启动期路径没有调用方接住拒绝：这些用例把依赖换成一失败就抛错的桩，
 * 断言大数据服务只记录告警、不产生未处理拒绝（桌面宿主会因此直接退出）。
 */

interface GuardShape {
  refreshIpv6Gate: () => Promise<null>
  applyNetworkState: () => Promise<void>
  enforceDiskQuota: () => void
}

interface Harness {
  service: BigDataService
  warnings: string[]
}

function build (): Harness {
  const warnings: string[] = []
  const ctx = {
    get: () => undefined,
    logger: { warn: (message: string) => { warnings.push(message) }, info: () => {} },
  }
  const settings = { enabled: true, diskBytes: 1 }
  const store = {
    usedBytes: () => 10,
    pickEvictions: () => ({ candidates: [{ shard_id: 'demo/city/aaaa/r1' }], available: 0, declared: [] }),
    drop: async () => { throw new Error('EBUSY: resource busy or locked') },
    setDeclared: () => {},
    setStatus: () => {},
    close: () => {},
  }
  const server = {
    listening: false,
    stop: async () => { throw new Error('close failed') },
  }
  const watermark = { close: () => {} }
  const state = { close: () => {} }
  // 构造函数是私有的：测试只填被这些后台路径读到的依赖，其余按未注入处理。
  const Ctor = BigDataService as unknown as new (...args: unknown[]) => BigDataService
  const service = new Ctor(
    ctx, settings, state, store,
    undefined, undefined, undefined, undefined, undefined, undefined,
    watermark, server, undefined, undefined,
  )
  return { service, warnings }
}

/** 抓取真正的未处理拒绝：Node 在微任务清空后的下一轮才派发该事件。 */
function trackUnhandled (): { reasons: unknown[]; stop: () => void } {
  const reasons: unknown[] = []
  const listener = (reason: unknown): void => { reasons.push(reason) }
  process.on('unhandledRejection', listener)
  return { reasons, stop: () => { process.off('unhandledRejection', listener) } }
}

function settle (): Promise<void> {
  return new Promise<void>((resolve) => { setTimeout(resolve, 10) })
}

describe('大数据后台路径的拒绝兜底', () => {
  it('启动期 IPv6 检测与网络状态切换失败只记录告警', async () => {
    const { service, warnings } = build()
    const guard = service as unknown as GuardShape
    guard.refreshIpv6Gate = async () => { throw new Error('ipv6 probe failed') }
    guard.applyNetworkState = async () => { throw new Error('lan bind failed') }
    const unhandled = trackUnhandled()
    try {
      service.start()
      await settle()
      expect(unhandled.reasons).toHaveLength(0)
      expect(warnings.join('\n')).toContain('大数据 IPv6 检测失败')
      expect(warnings.join('\n')).toContain('大数据网络状态切换失败')
    } finally {
      unhandled.stop()
      service.dispose()
    }
  })

  it('磁盘配额淘汰分片失败只记录告警', async () => {
    const { service, warnings } = build()
    const guard = service as unknown as GuardShape
    const unhandled = trackUnhandled()
    try {
      guard.enforceDiskQuota()
      await settle()
      expect(unhandled.reasons).toHaveLength(0)
      expect(warnings.join('\n')).toContain('大数据淘汰分片 demo/city/aaaa/r1 失败')
      expect(warnings.join('\n')).toContain('EBUSY')
    } finally {
      unhandled.stop()
      service.dispose()
    }
  })

  it('拆除期做种端口关闭失败只记录告警', async () => {
    const { service, warnings } = build()
    const unhandled = trackUnhandled()
    try {
      service.dispose()
      await settle()
      expect(unhandled.reasons).toHaveLength(0)
      expect(warnings.join('\n')).toContain('大数据做种端口关闭失败')
    } finally {
      unhandled.stop()
    }
  })
})
