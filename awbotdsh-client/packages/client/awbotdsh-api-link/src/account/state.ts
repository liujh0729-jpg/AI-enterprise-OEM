/**
 * Persisted account profile shape (`link.json`).
 *
 * The top-level fields are a projection of the active server profile; the
 * `servers` map keeps every server this machine has paired with so switching
 * does not require pairing again.
 */
import { recordOf, stringOf } from '../core/json.ts'

export type ServerProfile = {
  baseUrl: string
  username: string
  avatar: string
  userToken: string
  token: string
  hostId: number
  hostName: string
  siteName: string
  pairedAt: string
}

export type State = ServerProfile & {
  /** Profiles archived by server URL; the top-level fields mirror `active`. */
  servers: Record<string, ServerProfile>
  active: string
}

export const EMPTY: State = {
  baseUrl: '', username: '', avatar: '', userToken: '', token: '', hostId: 0, hostName: '', siteName: '', pairedAt: '',
  servers: {}, active: '',
}

export function emptyState(): State {
  return { ...EMPTY, servers: {} }
}

/** Validate one persisted profile row: the file is external input. */
export function profileOf(value: unknown): ServerProfile {
  const row = recordOf(value)
  return {
    baseUrl: stringOf(row.baseUrl),
    username: stringOf(row.username),
    avatar: stringOf(row.avatar),
    userToken: stringOf(row.userToken),
    token: stringOf(row.token),
    hostId: Number(row.hostId) || 0,
    hostName: stringOf(row.hostName),
    siteName: stringOf(row.siteName),
    pairedAt: stringOf(row.pairedAt),
  }
}

/** Read a whole `link.json` document into state. */
export function stateOf(value: unknown): State {
  const raw = recordOf(value)
  const servers: Record<string, ServerProfile> = {}
  for (const [key, profile] of Object.entries(recordOf(raw.servers))) servers[key] = profileOf(profile)
  return { ...EMPTY, ...profileOf(raw), servers, active: stringOf(raw.active) }
}
