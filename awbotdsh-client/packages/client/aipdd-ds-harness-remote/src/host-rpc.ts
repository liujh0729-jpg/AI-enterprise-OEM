import { createMessage, type RemoteMessage } from '@dsh-remote/protocol'
import type { SafeLogger } from './logging.js'
import { RpcError } from './safe-error.js'

/**
 * Business extensions (AWBot messages, task receipts) ride the existing Remote
 * connection under the `awbot.*` namespace. Method names and event topics share
 * one rule, so an extension cannot collide with a built-in method or event name.
 */
export const HOST_EXTENSION_NAME_PATTERN = /^awbot\.[a-z0-9.]+$/

/** An extension method implementation: wire params in, `rpc.response` result out. */
export type HostRpcHandler = (params: unknown) => Promise<unknown>

/**
 * Reject an extension name outside the reserved namespace.
 * @param name - RPC method name or event topic as the caller wrote it.
 * @param kind - what the name names, for the error message.
 * @throws {RpcError} `FEATURE_NOT_SUPPORTED` when the name is outside `awbot.*`.
 */
export function assertHostExtensionName(name: string, kind: 'RPC method' | 'event topic'): void {
  if (HOST_EXTENSION_NAME_PATTERN.test(name)) return
  throw new RpcError('FEATURE_NOT_SUPPORTED', `The Host extension ${kind} "${name}" must match awbot.<name>.`)
}

/**
 * Host-side registry for `awbot.*` RPC methods served on every client connection.
 *
 * The instance belongs to the plugin runtime, not to a connection, so a method
 * registered once stays registered across client reconnects and Server switches.
 */
export class HostRpcRegistry {
  private readonly handlers = new Map<string, HostRpcHandler>()

  /**
   * Register one extension method. A later registration under the same name
   * replaces the earlier handler; the earlier disposer then leaves the newer one in place.
   * @param name - method name; must match `awbot.<name>`.
   * @param handler - receives the wire params and returns the response result.
   * @returns a disposer that removes this handler.
   * @throws {RpcError} `FEATURE_NOT_SUPPORTED` when the name is outside `awbot.*`.
   */
  register(name: string, handler: HostRpcHandler): () => void {
    assertHostExtensionName(name, 'RPC method')
    this.handlers.set(name, handler)
    return () => {
      if (this.handlers.get(name) === handler) this.handlers.delete(name)
    }
  }

  /**
   * Read the handler for a method name.
   * @param name - method name from the wire request.
   * @returns the registered handler, or undefined when nothing is registered.
   */
  handler(name: string): HostRpcHandler | undefined {
    return this.handlers.get(name)
  }

  /** Registered method names, for diagnostics. */
  names(): string[] {
    return [...this.handlers.keys()]
  }
}

/** Where an emitted Host event goes: every client attached to this Host. */
export interface HostEventTarget {
  /** Number of clients currently attached. */
  clientCount(): number
  /** Deliver one protocol message to all attached clients. */
  send(message: RemoteMessage): Promise<void>
}

/**
 * Broadcast one `awbot.*` protocol event to every attached client.
 *
 * Delivery is fire-and-forget: a failed send is logged and never fails the caller
 * that produced the payload (the HTTP outbox stays the fallback for that client).
 * @param target - the Host's client fan-out.
 * @param topic - event topic; must match `awbot.<name>`.
 * @param payload - delivered as the protocol event's `data`.
 * @param logger - optional sink for delivery failures.
 * @returns the number of clients the event was queued for.
 * @throws {RpcError} `FEATURE_NOT_SUPPORTED` when the topic is outside `awbot.*`.
 */
export function emitHostEventTo(
  target: HostEventTarget,
  topic: string,
  payload: unknown,
  logger?: SafeLogger,
): number {
  assertHostExtensionName(topic, 'event topic')
  const clients = target.clientCount()
  if (clients === 0) return 0
  const message: RemoteMessage = createMessage('event', { event: topic, data: payload })
  void target.send(message).catch((error: unknown) => {
    logger?.warn('host event delivery failed', {
      topic,
      reason: error instanceof Error ? error.message : String(error),
    })
  })
  return clients
}