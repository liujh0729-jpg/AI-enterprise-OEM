import { P2PError } from '../bigdata/errors.ts'

/**
 * Structural view of the link plugin's IPv6 gate. Features share this value through the
 * `awbotdshEnv` Cordis service and never import the link package at runtime.
 */
export interface Ipv6GateLike {
  ready: boolean
  reason: string
  message: { zh: string; en: string }
  steps: unknown[]
  checkedAt: string
  preferredAddress: string | null
}

/**
 * Map a blocked IP gate to the shared bigdata error.
 * 双栈策略：IPv4 与 IPv6 任一可用即可联网，只有两者都不可用才拒绝；
 * 闸门只描述 IPv6 侧状态，因此此时按「需要可用网络地址」报错。
 * @param gate - Gate from `awbotdshEnv.ipv6Gate`, or null when the link service is unavailable.
 * @param ipv4Available - Whether the host has a usable IPv4 address (defaults to true: absence of evidence is not a block).
 * @returns The actionable error, or null when the network business may proceed.
 */
export function ipv6GateError(gate: Ipv6GateLike | null, ipv4Available = true): P2PError | null {
  if (!gate || gate.ready || ipv4Available) return null
  return new P2PError('P2P_IPV6_REQUIRED', gate.message.zh)
}
