/**
 * Credential and billing actions: the AIPDD key lifecycle and the AWBot coin
 * balance. Both are owner-only and touch the local credential store.
 */
import { awcoinBalance, clearKey, describeKey, saveKey, testKey } from '../keys/aipdd-key.ts'
import type { RouteDeps, RouteTable } from './types.ts'

/** `/api/platform/link` key-* and awcoin-balance actions. */
export function keyRoutes(deps: RouteDeps): RouteTable {
  const { ctx } = deps
  return {
    'key-status': () => describeKey(ctx),
    'key-save': ({ body }) => saveKey(ctx, body.key),
    'key-test': () => testKey(ctx),
    'key-clear': () => clearKey(ctx),
    'awcoin-balance': () => awcoinBalance(ctx),
  }
}
