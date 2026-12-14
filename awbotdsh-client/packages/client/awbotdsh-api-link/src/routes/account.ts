/**
 * Account actions: pairing, login, QR code and the platform phone list.
 *
 * The store owns all side effects; these handlers only translate the wire
 * shape (`baseUrl` / `code` / `hostId` …) into store calls.
 */
import type { RouteDeps, RouteTable } from './types.ts'

/** `/api/platform/link` account actions. */
export function accountRoutes(deps: RouteDeps): RouteTable {
  const { store } = deps
  return {
    status: () => store.status(),
    login: ({ body }) => store.login(body.baseUrl, body.username, body.password),
    claim: ({ body }) => store.claim(body.baseUrl, body.code),
    switch: ({ body }) => store.switchServer(body.baseUrl),
    unbind: () => store.unbind(),
    logout: () => store.logout(),
    qr: () => store.createQr(),
    phones: () => store.phones(),
    'phone-send': ({ body }) => store.sendPhone(body.hostId, body.text),
    'phone-delete': ({ body }) => store.deletePhone(body.hostId),
  }
}
