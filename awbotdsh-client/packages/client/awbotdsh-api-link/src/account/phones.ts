/**
 * Platform phone ledger and host-to-phone commands.
 *
 * A phone can be reached three ways: the platform ledger (`/enterprise/bot-hosts`),
 * the legacy bot-token peers endpoint, and the direct-link channel. This module
 * owns the two platform paths; the direct-link path belongs to `mobile/`.
 */
import { recordOf, stringOf, strOf } from '../core/json.ts'
import type { PlatformJson, AccountStore } from './store.ts'

/** A one-shot platform account-claim offer handed to a newly paired phone. */
export interface PlatformOffer {
  site: string
  claimCode: string
  expiresAt: string
}

export class PhoneLedger {
  constructor(private readonly account: AccountStore) {}

  /**
   * `/AWBot`: forward an instruction to a paired phone and wait for its result.
   * The phone keeps its existing heartbeat worker; no new platform direction is added.
   */
  async sendPhoneTask(instruction: unknown, signal?: AbortSignal): Promise<{ hostName: string; text: string }> {
    const session = this.account.session()
    if (!session.userToken) throw new Error('请先在「设置 → 账号与余额」完成设备绑定')
    const text = stringOf(instruction).trim()
    if (!text) throw new Error('用法：/AWBot <要手机做的事>')

    const listed = await this.account.call('/enterprise/bot-hosts?kind=AWBOT', { method: 'GET' })
    const listedData = recordOf(listed.data)
    const hosts: unknown[] = Array.isArray(listedData.list) ? listedData.list : []
    if (!hosts.length) throw new Error('还没有配对的 AWBot 手机，请先在「设置 → 账号与余额」里用手机扫码配对')
    const rows = hosts.map(host => recordOf(host))
    const isOnline = (row: PlatformJson): boolean => row.online === true || row.status === 'ONLINE'
    const host = rows.find(isOnline) ?? rows[0] ?? {}
    const hostName = stringOf(host.name) || 'AWBot 手机'
    const online = isOnline(host)

    const hostId = Number(host.id)
    if (!Number.isInteger(hostId) || hostId <= 0) throw new Error('平台返回的手机设备缺少有效编号，请在平台「Agent-Bot」页刷新后重试')
    const sent = await this.account.call(
      `/enterprise/bot-hosts/${String(hostId)}/messages`,
      { method: 'POST', body: JSON.stringify({ text }) },
    )
    const commandCode = stringOf(recordOf(recordOf(sent.data).command).commandCode)
    if (!commandCode) return { hostName, text: `已下发到「${hostName}」` }
    if (!online) return { hostName, text: `已排队：手机「${hostName}」上线后会执行这条指令。` }

    const deadline = Date.now() + 10 * 60_000
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error('已取消等待手机执行')
      await new Promise(resolve => setTimeout(resolve, 2000))
      const conversation = await this.account.call(
        `/enterprise/bot-hosts/${Number(host.id)}/conversation`,
        { method: 'GET' },
      )
      const conversationData = recordOf(conversation.data)
      const commands: unknown[] = Array.isArray(conversationData.commands) ? conversationData.commands : []
      const row = commands.map(item => recordOf(item)).find(item => item.commandCode === commandCode)
      if (!row) continue
      const status = stringOf(row.status)
      if (status === 'DONE') {
        return { hostName, text: stringOf(row.resultText) || stringOf(row.text) || '手机已执行完成' }
      }
      if (status === 'FAILED' || status === 'CANCELED' || status === 'TIMEOUT') {
        throw new Error(
          `手机「${hostName}」${status === 'FAILED' ? '执行失败' : status === 'CANCELED' ? '已取消' : '执行超时'}：${stringOf(row.error) || stringOf(row.resultText) || status}`,
        )
      }
    }
    throw new Error(`等待手机「${hostName}」执行超时（10 分钟）`)
  }

  /** Create a platform QR code for phone pairing. */
  async createQr(): Promise<PlatformJson> {
    const session = this.account.session()
    if (!session.hostToken) throw new Error('请先完成设备绑定')
    return this.account.call('/api/public/awbotdsh/pair/qr/create', {
      method: 'POST',
      headers: { 'x-bot-token': session.hostToken },
      body: JSON.stringify({ siteUrl: session.baseUrl }),
    }, false)
  }

  /** List platform phones; the user-session list is preferred, the bot list is the fallback. */
  async phones(): Promise<PlatformJson> {
    const session = this.account.session()
    if (session.userToken) {
      try {
        const listed = await this.account.call('/enterprise/bot-hosts?kind=AWBOT', { method: 'GET' })
        const data = recordOf(listed.data)
        if (Array.isArray(data.list)) return { ok: true, ...data }
      } catch {
        /* Fall through to the host-token channel. */
      }
    }
    if (!session.hostToken) throw new Error('请先完成设备绑定')
    return this.account.call('/api/public/awbotdsh/peers/phones', {
      method: 'GET',
      headers: { 'x-bot-token': session.hostToken },
    }, false)
  }

  /** Send a message to one platform phone row. */
  async sendPhone(hostId: unknown, text: unknown): Promise<PlatformJson> {
    const session = this.account.session()
    if (!session.hostToken) throw new Error('请先完成设备绑定')
    return this.account.call('/api/public/awbotdsh/peers/phones/send', {
      method: 'POST',
      headers: { 'x-bot-token': session.hostToken },
      body: JSON.stringify({ hostId: Number(hostId) || 0, text: strOf(text) }),
    }, false)
  }

  /** Delete one platform phone row; the phone keeps its own pairing. */
  async deletePhone(hostId: unknown): Promise<PlatformJson> {
    const id = Number(hostId)
    if (!Number.isInteger(id) || id <= 0) throw new Error('手机设备编号无效')
    return this.account.call(`/enterprise/bot-hosts/${String(id)}`, { method: 'DELETE' })
  }

  /**
   * D1: claim a one-shot account ticket for a phone that just paired over direct link.
   * This is an enhancement: unbound/offline/refused returns null and direct pairing continues.
   */
  async proxyPhoneClaim(hostPeerId: string, peerName: string, platform: string): Promise<PlatformOffer | null> {
    const session = this.account.session()
    if (!session.baseUrl || !session.hostToken) return null
    try {
      const payload = await this.account.call('/api/public/awbotdsh/peers/phones/proxy-claim', {
        method: 'POST',
        headers: { 'x-bot-token': session.hostToken },
        body: JSON.stringify({ hostPeerId, peerName, platform }),
      }, false)
      const claimCode = strOf(payload.claimCode)
      if (payload.ok !== true || !claimCode) return null
      return { site: session.baseUrl, claimCode, expiresAt: strOf(payload.expiresAt) }
    } catch {
      return null
    }
  }
}
