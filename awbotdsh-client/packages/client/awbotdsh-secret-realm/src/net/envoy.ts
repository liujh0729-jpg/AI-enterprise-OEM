/**
 * 灵使载荷：只带公开角色卡片段与留言，不带私钥、存档或模型。
 * @module @aipdd/dsh-awbotdsh-secret-realm/net/envoy
 */

export interface EnvoyPayload {
  v: 1
  fromPeerId: string
  characterName: string
  role: string
  message: string
  gift: string
  expiresAt: number
}

export interface EnvoyReceipt {
  v: 1
  hostName: string
  keeper: string
  day: number
  travelogue: string
  receivedAt: number
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/** 校验灵使载荷；字段不全一律返回 null。 */
export function envoyOf(value: unknown): EnvoyPayload | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  if (row.v !== 1) return null
  const fromPeerId = text(row.fromPeerId, 64)
  const characterName = text(row.characterName, 80)
  const role = text(row.role, 40) || '散修'
  const message = text(row.message, 500)
  const gift = text(row.gift, 80) || '一束灵草'
  const expiresAt = Number(row.expiresAt)
  if (!fromPeerId || !characterName || !Number.isFinite(expiresAt)) return null
  return { v: 1, fromPeerId, characterName, role, message, gift, expiresAt }
}

/** 校验灵使回执。 */
export function receiptOf(value: unknown): EnvoyReceipt | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  if (row.v !== 1) return null
  const hostName = text(row.hostName, 80)
  const keeper = text(row.keeper, 80)
  const travelogue = text(row.travelogue, 2000)
  const day = Number(row.day)
  const receivedAt = Number(row.receivedAt)
  if (!hostName || !keeper || !travelogue || !Number.isFinite(day) || !Number.isFinite(receivedAt)) return null
  return { v: 1, hostName, keeper, day, travelogue, receivedAt }
}
