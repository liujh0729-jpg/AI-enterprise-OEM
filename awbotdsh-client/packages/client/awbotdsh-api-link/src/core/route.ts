/**
 * Host route helpers shared by every domain route module.
 *
 * Route modules own their actions; this file owns the transport contract
 * (bounded JSON body, no-store JSON reply, owner-only guard).
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { isRecord } from './json.ts'

/** Peer scope derived from the WebServer route signature. */
export type RoutePeer = Parameters<NonNullable<WebRoute['handler']>>[2]

/** Read a bounded JSON object body; malformed or oversized input becomes `{}`. */
export function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolveBody) => {
    let raw = ''
    let settled = false
    // `destroy()` may emit `close` without `end`/`error`; without this the promise
    // never settles and the request leaks its socket and buffers.
    const settle = (value: Record<string, unknown>): void => {
      if (settled) return
      settled = true
      resolveBody(value)
    }
    const parse = (): void => {
      try {
        const value: unknown = JSON.parse(raw || '{}')
        settle(isRecord(value) ? value : {})
      } catch {
        settle({})
      }
    }
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8')
      if (raw.length > 1024 * 1024) {
        req.destroy()
        settle({})
      }
    })
    req.on('end', parse)
    req.on('close', parse)
    req.on('error', () => { settle({}) })
  })
}

/** Send a no-store JSON response. */
export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(body))
}

/** Only the local host owner may reach account, settings and credential routes. */
export function isOwner(peer: RoutePeer): boolean {
  return peer?.principal.kind === 'owner'
}
