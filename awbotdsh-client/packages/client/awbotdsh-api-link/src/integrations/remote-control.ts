/**
 * Typed view of the Remote plugin's control surface.
 *
 * The implementation lives in the fork bundle and changes independently, so
 * this module declares only the members this plugin uses. Every member is
 * optional: an older Remote bundle may not expose all of them.
 */
import type { Context } from '@deepseek-ai/cordis'
import { isRecord, recordOf, stringOf } from '../core/json.ts'

export interface RemoteControl {
  readonly claimBinding?: (input: { serverUrl: string; code: string }) => Promise<Record<string, unknown>>
  readonly configure?: (input: { role: string; serverUrl: string; email: string; password: string }) => Promise<void>
  readonly activateServer?: (serverUrl: string) => Promise<void>
  /** Device logout: without it a rebind to another account hits account-conflict. */
  readonly logout?: () => Promise<unknown>
  /** Host-side QR pairing (`start` / `status` / `confirm` / `cancel`). */
  readonly hostPairing?: (action: string, input: Record<string, unknown>) => Promise<Record<string, unknown>>
  /** Host RPC registration on the same encrypted Remote connection. */
  readonly registerHostRpc?: (name: string, handler: (params: unknown) => Promise<unknown>) => () => void
  /** Broadcast an `awbot.*` event to connected clients; returns the reach count. */
  readonly emitHostEvent?: (topic: string, payload: unknown) => number
}

/** Read the Remote control surface from the current context. */
export function remoteControlOf(ctx: Context): RemoteControl | undefined {
  const value: unknown = ctx.get('dshRemoteControl')
  return isRecord(value) ? value as RemoteControl : undefined
}

/**
 * Extract the pairing text a phone can scan from a host-pairing view.
 * Only the `created` state carries `qrPayload`; every other state has none.
 */
export function pairingTextOf(view: Record<string, unknown> | undefined): string {
  return stringOf(recordOf(view).qrPayload).trim()
}
