/**
 * Accept a phone-submitted account-claim ticket through the existing binding-code
 * flow. The ticket is removed only after a successful exchange; terminal
 * failures drop it, transient failures keep it retryable.
 */
/** Minimal direct-link surface used here (implemented by `mobile/direct-link`). */
export interface ClaimTicketSource {
  claimOf(id: string): { site: string; bindCode: string } | null | undefined
  dropClaim(id: string): unknown
}

/** Minimal binding store surface used here (implemented by the account facade). */
export interface ClaimStore {
  claim(baseUrl: unknown, code: unknown): Promise<unknown>
}

/** 绑定码终态失败：这些错误码或文案说明同一张票再试也不会成功。 */
const DEAD_BIND_CODE = /BIND_CODE_(?:USED|EXPIRED|NOT_FOUND|INVALID)|PAIRING_ACCOUNT_CONFLICT|绑定码已使用|绑定码.{0,6}(?:失效|过期)/

export async function acceptHostClaim(
  direct: ClaimTicketSource,
  store: ClaimStore,
  id: string,
): Promise<Record<string, unknown>> {
  const claim = direct.claimOf(id)
  if (!claim) throw new Error('该绑定请求已过期或不存在，请在手机上重新发起')
  try {
    const status = await store.claim(claim.site, claim.bindCode)
    direct.dropClaim(id)
    return typeof status === 'object' && status !== null && !Array.isArray(status)
      ? status as Record<string, unknown>
      : {}
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    // A binding code is one-shot: terminal failures must not be retried with the same ticket.
    if (DEAD_BIND_CODE.test(reason)) {
      direct.dropClaim(id)
      if (/PAIRING_ACCOUNT_CONFLICT|其他账号/.test(reason)) {
        throw new Error('这台电脑已绑定该平台的其他账号，绑定码已失效：请先在电脑上解绑或退出旧账号，再到手机上重新生成绑定码')
      }
      throw new Error('绑定码已使用或已失效，请在手机上重新生成绑定码后再试')
    }
    throw error
  }
}
