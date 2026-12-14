/**
 * 出站传输：把一次 media 查询交给 awbotdsh-aipdd 的请求内核执行。
 *
 * 复用而非重写：`aipddMedia.compute.response` 内部走 `fetchWithSelfHeal`，
 * 它对 POST 只在 429 上退避重试、网络错误一律不重提（重试＝再扣一次费），
 * 并把重定向限制在同源 http(s) 内以防凭据外发。本层只做两件事：
 * 给出通道与超时、把响应缩成服务层需要的最小事实（状态、尝试次数、正文读取器）。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ChannelSource, MediaOperation, MediaTransport, MediaTransportResponse } from './types.ts'

/** 出站请求在内核里的显示名；只出现在错误文案里，不含凭据。 */
const TRANSPORT_LABEL = '新媒体接口'
/** POST 含首次请求在内最多两次：429 退避重提一次，其它状态一次都不重。 */
const MAX_POST_ATTEMPTS = 2
/** 按操作给的上游超时（毫秒），与平台 relay 口径一致。 */
const TIMEOUTS: Record<MediaOperation, number> = {
  search: 30_000,
  detail: 30_000,
  account_list: 30_000,
  comments: 45_000,
}

/**
 * 用 Host 上的 aipdd 请求内核构造传输实现。
 * @param ctx - Host context；`aipddMedia` 是可选服务，缺失时按不可用报错。
 * @returns 传输实现；每次调用才检查服务是否存在，避免插件加载顺序影响。
 */
export function createTransport(ctx: Context): MediaTransport {
  return {
    async post(source: ChannelSource, path: string, body: Record<string, unknown>, signal: AbortSignal, operation: MediaOperation) {
      const media = ctx.get('aipddMedia')
      if (media === undefined) {
        throw new Error('新媒体接口需要 awbotdsh-aipdd 插件提供请求内核：请在「设置 → 插件」启用后重试')
      }
      // ComputeSourceConfig.id 只决定是否额外带 x-api-key；两条媒体通道都只用 Bearer 鉴权，
      // 因此统一取不带额外头的 'newapi' 语义，保证请求体与头部在两通道完全一致。
      const response = await media.compute.response(
        { id: 'newapi', label: TRANSPORT_LABEL, baseUrl: source.baseUrl, key: source.key, keyRefs: [source.keyRef] },
        path,
        {
          method: 'POST',
          json: body,
          signal,
          timeoutMs: TIMEOUTS[operation],
          attempts: MAX_POST_ATTEMPTS,
          // 让平台用量台账把积分通道的调用与用户自己脚本的调用分列（后端按 x-client 判源）
          headers: { 'x-client': 'awbotdsh' },
        },
      )
      const attempts = media.compute.attempts(response)
      return {
        status: response.status,
        json: async () => await response.json() as unknown,
        text: async () => await response.text(),
        header: (name: string) => response.headers.get(name) || '',
        attempts,
      } satisfies MediaTransportResponse
    },
  }
}
