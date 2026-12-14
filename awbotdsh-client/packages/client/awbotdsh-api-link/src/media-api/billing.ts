/**
 * 付费通道选择：显式设置最优先，auto 按可用性选择，绝不静默换钱包。
 *
 * 判定顺序（`resolveChannel`）：
 *  1. 总开关 `enabled` 关掉 → 两条通道都不走，给出开启入口；
 *  2. 本次 `billing` 参数（工具级覆盖）最优先，其次是用户偏好 `preference`；
 *  3. 显式指定 points / awcoin：该通道不可用就报错并指路，不会改用另一条；
 *  4. `auto`：已绑定平台账号且积分通道可用 → 平台积分；否则 AIPDD 直连可用 → AIPDD；
 *     两项都可用但未绑定平台 → AIPDD；只配一项时就用那一项，都没配才报错；
 *  5. 出站地址只来自配对档案、平台返回的 `apiPlaza.baseUrl` 或环境变量常量，且必须是 http(s)；
 *     重定向的同源自限在传输层（awbotdsh-aipdd 的请求内核）做。
 */
import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import type { Context } from '@deepseek-ai/cordis'
import { AIPDD_KEY_REF, API_PLAZA_KEY_REF, awcoinMediaBase, normalizeGatewayBase, readLinkProfile, type PlazaProbe } from './plaza.ts'
import type { ChannelSource, MediaChannel, MediaPreference } from './types.ts'
import { strOf } from '../core/json.ts'


/** 平台积分通道（本站 API 广场）。 */
export const POINTS_LABEL = '平台积分'
/** AIPDD 直连通道（用户自己的上游钱包）。 */
export const AIPDD_LABEL = 'AIPDD 直连'

/** 通道取值校验：只接受 points / awcoin，其它值直接拒，避免拼错参数悄悄换扣费口径。 */
export function channelOf(value: unknown): MediaChannel | undefined {
  const raw = strOf(value).trim().toLowerCase()
  if (!raw) return undefined
  if (raw !== 'points' && raw !== 'awcoin') {
    throw new Error(`billing 只接受 points（平台积分）或 awcoin（上游直连），收到 ${raw}`)
  }
  return raw
}

/** 偏好取值校验：auto / points / awcoin。 */
export function preferenceOf(value: unknown): MediaPreference | undefined {
  const raw = strOf(value).trim().toLowerCase()
  if (!raw) return undefined
  if (raw !== 'auto' && raw !== 'points' && raw !== 'awcoin') {
    throw new Error(`通道偏好只接受 auto / points / awcoin，收到 ${raw}`)
  }
  return raw
}

/** 通道解析所需的运行时事实。 */
export interface ChannelInputs {
  /** 总开关（设置 `enabled`）。 */
  enabled: boolean
  /** 用户通道偏好（设置 `billing`）：auto 或显式通道。 */
  preference: MediaPreference
  /** API 广场状态探针。 */
  readonly plaza: PlazaProbe
}

/** 两条通道各自的可用性（不含总开关），状态面板与自动选择共用。 */
export interface ChannelReadiness {
  points: { ready: boolean; reason: string }
  awcoin: { ready: boolean; reason: string }
  /** 是否已绑定平台账号：auto 时决定平台优先。 */
  paired: boolean
}

/** 读取两条通道的可用性；不发起任何扣费，网络只探平台授权状态。 */
export async function channelReadiness(ctx: Context, plaza: PlazaProbe): Promise<ChannelReadiness> {
  const [state, link, aipddKey] = await Promise.all([
    plaza.cached(),
    readLinkProfile(),
    resolveCredentialRef(ctx, credentialRef(AIPDD_KEY_REF)).catch(() => ''),
  ])
  const pointsReady = state.paired && state.enabled && state.keyConfigured && Boolean(normalizeGatewayBase(state.baseUrl))
  const pointsReason = !state.paired
    ? '未配对平台账号：到「设置 → 账号与余额」完成配对'
    : !state.enabled
      ? state.reason || '平台未启用 API 广场'
      : !state.keyConfigured
        ? '缺少平台签发的 ek_ Key：在平台「API Key 管理」签发后重新配对'
        : !normalizeGatewayBase(state.baseUrl)
          ? '平台未返回出站地址：点「重新读取平台配置」'
          : ''
  const awcoinReady = Boolean(strOf(aipddKey).trim())
  return {
    points: { ready: pointsReady, reason: pointsReason },
    awcoin: {
      ready: awcoinReady,
      reason: awcoinReady ? '' : '未绑定 sk- AIPDD Key：到「设置 → API 聚合设置」填写并验证',
    },
    paired: link.paired,
  }
}

/**
 * auto 偏好下选择通道。
 * @param readiness - 两条通道的可用性与平台绑定状态。
 * @returns 平台（已绑定且可用优先）> AIPDD > 可用的一项 > null。
 */
export function pickAutoChannel(readiness: ChannelReadiness): MediaChannel | null {
  if (readiness.paired && readiness.points.ready) return 'points'
  if (readiness.awcoin.ready) return 'awcoin'
  if (readiness.points.ready) return 'points'
  return null
}

/**
 * 解析一次调用实际使用的通道。
 * @param ctx - Host context，用于读本机凭据库。
 * @param inputs - 设置与平台状态。
 * @param requested - 本次 `billing` 参数，省略时取用户偏好。
 * @returns 通道、出站地址与明文 Key（明文只在实现内部流转，绝不回显）。
 */
export async function resolveChannel(ctx: Context, inputs: ChannelInputs, requested?: unknown): Promise<ChannelSource> {
  if (!inputs.enabled) {
    throw new Error('接口能力已关闭：请到「设置 → 接口能力」打开总开关后再调用 media_* 工具')
  }
  const explicit = channelOf(requested) ?? (inputs.preference === 'auto' ? undefined : inputs.preference)
  const readiness = await channelReadiness(ctx, inputs.plaza)
  const channel = explicit ?? pickAutoChannel(readiness)
  if (channel === null) {
    throw new Error(`两条通道都不可用：平台积分——${readiness.points.reason || '不可用'}；AIPDD 直连——${readiness.awcoin.reason || '不可用'}`)
  }
  if (channel === 'points') {
    if (!readiness.points.ready) {
      throw new Error(`积分通道不可用：${readiness.points.reason || '平台未启用 API 广场'}`
        + '。本插件不会擅自改用 AIPDD 直连扣你自己的上游钱包；确实要走上游钱包时，'
        + '请到「设置 → 接口能力」把通道偏好改为 AIPDD 直连')
    }
    const plaza = await inputs.plaza.cached()
    const key = await inputs.plaza.plazaKey()
    if (!key) {
      throw new Error('积分通道缺少平台签发的 ek_ Key：请在平台「API Key 管理」签发 ek_ 后到「设置 → 账号与余额」重新配对，'
        + '或在「设置 → 接口能力」点「重新读取平台配置」')
    }
    const baseUrl = normalizeGatewayBase(plaza.baseUrl)
    if (!baseUrl) throw new Error('积分通道缺少出站地址：平台未返回 apiPlaza.baseUrl，请到「设置 → 接口能力」重新读取平台配置')
    return { channel, label: POINTS_LABEL, baseUrl, key, keyRef: API_PLAZA_KEY_REF }
  }
  if (!readiness.awcoin.ready) {
    throw new Error(`AIPDD 直连不可用：${readiness.awcoin.reason}`
      + '（该通道由上游按次扣费，平台不经手、不记录）')
  }
  const key = (await resolveCredentialRef(ctx, credentialRef(AIPDD_KEY_REF)).catch(() => '') || '').trim()
  return { channel: 'awcoin', label: AIPDD_LABEL, baseUrl: awcoinMediaBase(), key, keyRef: AIPDD_KEY_REF }
}
