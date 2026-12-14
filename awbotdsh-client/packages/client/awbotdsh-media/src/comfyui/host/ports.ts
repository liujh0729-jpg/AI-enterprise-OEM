// Ports of the ComfyUI integration. This module is types only: it names what the business code may
// ask for (a gateway, a canvas, settings, a secret, an artifact store) so the concrete adapters in
// adapters.ts — and only they — decide how a request leaves the process, where a setting is stored
// and how a secret is held.
import type { ComfySettings, InstallPolicy, RunProvenance } from './contracts.js'

/**
 * One live ComfyUI websocket as the completion monitor reads it: only the four events it listens
 * for and a close switch. Naming it here keeps the browser socket out of the business module.
 */
export interface ComfySocketLike {
  readonly readyState: number
  close(): void
  addEventListener(type: 'open', listener: () => void): void
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void
  addEventListener(type: 'error' | 'close', listener: () => void): void
}

/**
 * The control-plane gateway to one ComfyUI server. `request` is the JSON door
 * (`/system_stats`, `/queue`, `/history`, `/object_info`, `/interrupt`, `/upload/image`);
 * `fetch` is the raw door for streaming and downloads (`/view`), and `send` reaches an absolute URL
 * (the launcher's health probe) without pretending it is a path on this origin. `socket` is the
 * realtime door (`/ws`).
 */
export interface ComfyGateway {
  /** The ComfyUI origin every relative path resolves against. */
  readonly url: string
  request<T = unknown>(path: string, init?: RequestInit, signal?: AbortSignal): Promise<T>
  fetch(path: string, init?: RequestInit): Promise<Response>
  send(url: string, init?: RequestInit): Promise<Response>
  socket(url: URL): ComfySocketLike
}

/** The page/canvas door: commands are queued to one authenticated bridge page. */
export interface ComfyCanvasGateway {
  command(sessionId: string, action: string, args?: Record<string, unknown>, signal?: AbortSignal, clientId?: string): Promise<unknown>
}

/**
 * The settings port. One document, one writer: `update` is a serialized read-modify-write and the
 * file is replaced atomically, so concurrent ops (connect, MCP switch, launcher select, installer
 * policy) can never lose each other's keys.
 */
export interface ComfySettingsPort {
  readonly file: string
  read(): Promise<ComfySettings>
  update(patch: (current: ComfySettings) => ComfySettings): Promise<ComfySettings>
}

/**
 * A reference to a secret the adapter resolves at use time. The value is never a field of a
 * settings document, a log line or a tool reply; callers ask the reference to run one operation
 * with the value in hand.
 */
export interface SecretRef {
  readonly id: string
  reveal(): Promise<string>
}

/** Where one submission's provenance is kept, keyed by promptId. */
export interface ArtifactStore {
  record(entry: RunProvenance): Promise<void>
  get(promptId: string): RunProvenance | undefined
  list(sessionId: string): RunProvenance[]
}

/** The install policy the installer enforces when the host configured one. */
export type { InstallPolicy }
