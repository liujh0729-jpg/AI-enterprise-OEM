/**
 * Unified `/api/platform/link` route contracts.
 *
 * The action tables are split by capability domain, but every handler reaches
 * the product implementations through one dependency bag assembled in
 * `compose.ts`. Route modules therefore never import another domain's
 * implementation: the wiring (and its lifetime) stays in one place.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { PlatformCommands } from '../account/commands.ts'
import type { LinkStore } from '../account/facade.ts'
import type { acceptHostClaim } from '../account/claim.ts'
import type { AssetsService } from '../assets/service.ts'
import type { runAsJob } from '../core/jobs.ts'
import type { EnvironmentMonitor } from '../environment/monitor.ts'
import type { PhoneMessageBridge } from '../mobile/bridge.ts'
import type { DirectLink } from '../mobile/direct-link.ts'
import type { PluginPackageService } from '../network/plugin-packages.ts'
import type { TaskBoard } from '../tasks/board.ts'

/** Everything an action table may touch; built once per fiber by the assembly. */
export interface RouteDeps {
  /** Host context: logging, services and the anonymous asset/plugin-package routes. */
  readonly ctx: Context
  readonly store: LinkStore
  readonly board: TaskBoard
  readonly directLink: DirectLink
  readonly phoneBridge: PhoneMessageBridge
  readonly envMonitor: EnvironmentMonitor
  /** Undefined while the digital-assets config is not provided: assets actions then fail with the same 400. */
  readonly assetsService: AssetsService | undefined
  readonly pluginPackages: PluginPackageService
  readonly commands: PlatformCommands
  /** Settings/credentials-scoped child context; null until both services are ready. */
  readonly servicesCtx: () => Context | null
  /** Close a user task locally and cancel its platform command when one is attached. */
  readonly closeUserTask: (id: string) => void
  /** Mark a user task done/failed locally and report the outcome back to the platform when it mirrors a cloud command. */
  readonly settleUserTask: (id: string, status: 'done' | 'failed', text?: string) => void
  /** Phone tasks settle as failed when the phone never reports; timers live in the assembly. */
  readonly watchPhoneTask: (messageId: string, taskId: string) => void
  /** Cross-domain bridge between the mobile direct link and the account store. */
  readonly acceptHostClaim: typeof acceptHostClaim
  /** Long operations (installs, P2P downloads) run as cancellable host jobs when available. */
  readonly runAsJob: typeof runAsJob
}

/** One resolved action: the request URL (query parameters) plus the parsed JSON body. */
export interface RouteCall {
  readonly url: URL
  readonly body: Record<string, unknown>
}

/** A single action handler. The return value becomes the 200 JSON body; throws become 400. */
export type RouteHandler = (call: RouteCall) => unknown

/** Action name (the segment after the route prefix) → handler. */
export type RouteTable = Record<string, RouteHandler>

/**
 * Sentinel for `assets/*`: an unknown sub-path must still answer 404 exactly
 * like the monolithic handler did, so the assets table reports a miss here
 * instead of throwing (which would turn into a 400).
 */
export const ROUTE_NOT_FOUND: unique symbol = Symbol('awbotdsh.api-link.route-not-found')
