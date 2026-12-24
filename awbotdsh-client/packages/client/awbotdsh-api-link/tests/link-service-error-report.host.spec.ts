/**
 * 设备绑定服务的错误上报与自动修复契约（awbotdshLink）：
 * - 来源只实现档案读写时，reportError / requestFix 抛出明确错误，setFixRequester 不抛错；
 * - 来源实现三者时，服务原样转发参数并返回结果。
 */
import { describe, expect, it, vi } from 'vitest'
import { createLinkService } from '../src/account/link-service.ts'

describe('createLinkService 的错误上报与自动修复', () => {
  it('来源未实现时 reportError / requestFix 报错，setFixRequester 静默忽略', async () => {
    const service = createLinkService({
      currentBinding: () => null,
      reload: async () => undefined,
      refreshProfile: async () => undefined,
    })
    await expect(service.reportError({ module: 'm', content: 'c' })).rejects.toThrow('错误上报服务不可用')
    await expect(service.requestFix({ module: 'm', content: 'c' })).rejects.toThrow('错误上报服务不可用')
    expect(() => { service.setFixRequester(undefined) }).not.toThrow()
    expect(() => { service.setFixRequester(async () => ({ ok: true, message: 'ok' })) }).not.toThrow()
  })

  it('来源实现时原样转发参数并返回结果', async () => {
    const reportResult = { delivered: true, queued: false, pending: 0 }
    const fixResult = { ok: true, message: '已修复' }
    const reportError = vi.fn(async () => reportResult)
    const requestFix = vi.fn(async () => fixResult)
    const setFixRequester = vi.fn()
    const service = createLinkService({
      currentBinding: () => null,
      reload: async () => undefined,
      refreshProfile: async () => undefined,
      reportError,
      requestFix,
      setFixRequester,
    })

    const reportInput = { module: '插件', content: '打开失败' }
    await expect(service.reportError(reportInput)).resolves.toEqual(reportResult)
    expect(reportError).toHaveBeenCalledWith(reportInput)

    const fixInput = { module: '插件', content: '打开失败', detail: '{"a":1}' }
    await expect(service.requestFix(fixInput)).resolves.toEqual(fixResult)
    expect(requestFix).toHaveBeenCalledWith(fixInput)

    const requester = async () => ({ ok: false, message: '未就绪' })
    service.setFixRequester(requester)
    expect(setFixRequester).toHaveBeenCalledWith(requester)
    service.setFixRequester(undefined)
    expect(setFixRequester).toHaveBeenLastCalledWith(undefined)
  })
})
