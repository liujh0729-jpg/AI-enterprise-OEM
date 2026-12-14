/**
 * Forward a user suggestion to the platform, where an AI service desk picks it
 * up. The local plugin only validates and relays; it stores nothing.
 */
import type { AccountStore } from '../account/store.ts'
import { recordOf, stringOf } from '../core/json.ts'
import { apiRoot } from '../core/platform-url.ts'

export class FeedbackClient {
  constructor(private readonly account: AccountStore) {}

  /**
   * Submit one suggestion.
   * @param module - feature area shown to the service desk.
   * @param content - suggestion body.
   * @param clientRequestId - retry key for the same submission.
   */
  async submit(module: unknown, content: unknown, clientRequestId: unknown): Promise<unknown> {
    const session = this.account.session()
    const moduleValue = stringOf(module).trim().slice(0, 80)
    const contentValue = stringOf(content).trim().slice(0, 4000)
    if (!session.baseUrl || !session.userToken) {
      throw new Error('请先在「设置 → 账号与余额」完成设备绑定后再提建议')
    }
    if (!moduleValue) throw new Error('请填写建议功能模块')
    if (!contentValue) throw new Error('请填写建议内容')
    const requestId = typeof clientRequestId === 'string' ? clientRequestId.trim().slice(0, 64) : ''
    const response = await fetch(`${apiRoot(session.baseUrl)}/enterprise/feedback/suggestions`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization: `Bearer ${session.userToken}`,
      },
      body: JSON.stringify({
        module: moduleValue,
        content: contentValue,
        ...(requestId ? { clientRequestId: requestId } : {}),
      }),
      signal: AbortSignal.timeout(20_000),
    })
    const payload = recordOf(await response.json().catch((): null => null))
    if (response.status === 401) {
      await this.account.invalidateProfile()
      throw new Error('平台配对已失效，身份已清除：请到「设置 → 账号与余额」重新完成设备绑定')
    }
    if (!response.ok || payload.code !== 0) {
      throw new Error(stringOf(payload.message) || `平台返回 HTTP ${response.status}`)
    }
    return payload.data
  }
}
