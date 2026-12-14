import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ComfyExtensionResult } from './extension-install.js'

/** Session identity plus the per-agent context a resumed job notification needs. */
export interface JobAgent {
  session: { id: string }
  ctx?: Context
}

/** The narrow agent record `resume` reads from an `agent/created` payload. */
export type ResumableAgent = Agent & JobAgent

/** One output file a completed generation produced, as the artifact store records it. */
export interface ArtifactOutput {
  filename: string
  subfolder: string
  type: string
  nodeId: string | number | null
  kind: 'image' | 'video'
}

/**
 * What one submission was made from. This is the provenance a result carries: the workflow it ran,
 * the hash of the inputs it ran with, and the dsh job that followed it. It is persisted beside the
 * generation record so a resumed conversation can still answer "where did this file come from?".
 */
export interface RunProvenance {
  promptId: string
  sessionId: string
  jobId: string | null
  workflowPath: string | null
  workflowHash: string | null
  inputHash: string | null
  /** workflowHash + inputHash; the idempotency key of one submission. */
  digest: string | null
  createdAt: number
  status: string
  outputs?: ArtifactOutput[]
}

/** The one-line page facts a run reports: what was about to be queued, and the submission's key. */
export interface RunDigestFacts {
  digest: string | null
  workflowHash: string | null
  inputHash: string | null
  workflowPath: string | null
  submitted: boolean
}

/** The optional install policy: a host allow-list and an expected archive digest. */
export interface InstallPolicy {
  /** When present, only these URL hosts may be downloaded from. */
  allowedHosts?: string[]
  /** Expected sha256 (hex) of the archive; a mismatch fails the install. */
  sha256?: string
}

/** The persisted ComfyUI settings document (~/.dsh/comfyui/config.json). */
export interface ComfySettings {
  url?: string
  mcpEnabled?: boolean
  launcher?: { path: string; kind: string }
  customNodesDir?: string
  frontendExtensionsDir?: string
  installer?: InstallPolicy
}

/** One generation record as tracked by GenerationMonitor. */
export interface GenerationRecord {
  promptId: string
  sessionId: string
  status: string
  created: number
  provenance?: RunProvenance
  result?: { status?: string; [key: string]: unknown }
  notificationAttached?: boolean
  notificationDelivered?: boolean
  notificationDisabled?: boolean
  progress?: { value: number; max: number } | null
  nodeId?: string | number | null
  stopMessageId?: string | null
  stopReleased?: boolean
  galleryHidden?: string[]
  galleryDetails?: Record<string, unknown>
  resolve?: ((value: unknown) => void) | null
  done?: Promise<unknown>
}

/** What the reference-image upload path needs from a runtime. */
export interface UploadRuntime {
  url: string
  command(sessionId: string, action: string, args?: Record<string, unknown>, signal?: AbortSignal, clientId?: string): Promise<any>
}

/** The parts of a runtime ComfyUI tool code reads; the full class adds transport members. */
export interface ComfyRuntimeLike {
  url: string
  token: string
  frameOrigin: string
  configFile: string
  mcpEnabled: boolean
  /** Injected from the served bridge asset at start(); undefined before the runtime starts. */
  bridgeVersion: string | undefined
  bridgeProtocol: number
  extensionInstallation: ComfyExtensionResult | null
  completionNotificationsAvailable: boolean
  completionNotificationStates: Map<string, boolean>
  taskListeners: Set<() => void>
  generations: GenerationMonitorLike
  media: { describe(file: Record<string, unknown>, promptId: string, sessionId: string): unknown; handle(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): Promise<void> }
  gallery: { list(sessionId: string, offset?: number): unknown; details(sessionId: string, promptId: string, imageId: string): Promise<unknown>; remove(sessionId: string, promptId: string, imageId: string): Promise<unknown> }
  noteStore?: NoteStoreLike
  manualStopGuard?: { capture(session: unknown): boolean; captureAll(): void; check(sessionId: string): void }
  acquireLease?(sessionId: string, force?: boolean): unknown
  status(sessionId?: string): Record<string, unknown>
  request(path: string, init?: RequestInit, signal?: AbortSignal): Promise<any>
  command(sessionId: string, action: string, args?: Record<string, unknown>, signal?: AbortSignal, clientId?: string): Promise<any>
  taskResults(sessionId: string): unknown[]
  tasksChanged(): void
  stop(): Promise<void>
  setUrl(value: string): Promise<void>
  setMcpEnabled(enabled: boolean): Promise<void>
  leaseState(): Record<string, unknown>
  releaseLease(sessionId: string, force?: boolean): unknown
}

/** The monitor surface mcp/host/completion code calls. */
export interface GenerationMonitorLike {
  records: Map<string, GenerationRecord>
  changed(): void
  owned(promptId: string, sessionId: string): GenerationRecord
  wait(promptId: string, sessionId: string, signal?: AbortSignal, timeoutMs?: number): Promise<Record<string, unknown>>
  fromHistory(record: GenerationRecord, history: Record<string, unknown>): void
  settle(record: GenerationRecord, result: Record<string, unknown>): void
  schedule?(): void
  flush(): Promise<void>
  connect(signal?: AbortSignal): Promise<void>
  track(promptId: string, sessionId: string): GenerationRecord
  status(): Record<string, unknown>
}

/** The note store surface tool code calls. */
export interface NoteStoreLike {
  all(): unknown[]
  relevant(query: { workflowPath?: string | null; types?: string[] }): unknown[]
  add(target: string, note: string): Promise<unknown>
  forget(target: string, note?: string): Promise<unknown>
}

/** One widget as the bridge's `list_nodes` / `audit_graph` reports it. */
export interface PageWidget {
  name: string
  type?: string
  kind?: string
  value?: unknown
  choices?: unknown[]
  shown?: unknown[]
  min?: number
  max?: number
  step?: number
  round?: number
  hasSetter?: boolean
  hasGetter?: boolean
  serializes?: boolean
  inOptions?: boolean | null
  optionCount?: number | null
  wired?: number | null
  mirror?: boolean
  props?: string[]
}

/** One input/output slot of a node. */
export interface PageSlot {
  name: string
  type?: string
  slot?: number
  link?: number | null
  links?: number[]
}

/** One canvas node as the bridge reports it. */
export interface PageNode {
  id: string
  type: string
  title?: string
  mode?: number
  widgets?: PageWidget[]
  inputs?: PageSlot[]
  outputs?: PageSlot[]
  shadowDocs?: string[]
  subgraph?: string | null
}

/** One /object_info class definition; only the members the plugin reads are named. */
export interface NodeDef {
  input?: { required?: Record<string, unknown>; optional?: Record<string, unknown> }
  output?: unknown[]
  output_node?: boolean
  [key: string]: unknown
}

export type NodeDefs = Record<string, NodeDef>

/** The page facts an audit reply carries. */
export interface PageFacts {
  nodes?: PageNode[]
  linkCount?: number | null
  workflowPath?: string | null
  serializable?: boolean
  serializedInputs?: Record<string, Record<string, unknown>> | null
  serializedTruncated?: string[]
  promptFailed?: boolean
  serializedError?: string
  draftStorage?: Record<string, unknown> | null
  subgraphCount?: number | null
  [key: string]: unknown
}

/** One normalized /object_info input as `defInputs` builds it. */
export interface DefInput {
  group: 'required' | 'optional'
  kind: string
  options?: unknown[]
  min?: number
  max?: number
  multiline?: unknown
  type?: string
  hidden: boolean
}

/** MCP tool arguments are caller-supplied JSON; each tool narrows them at its use site.
 *  A discriminated union per tool would duplicate the schema table in tool-definitions.ts. */
/* oxlint-disable-next-line typescript/no-explicit-any -- see above: per-tool argument unions would duplicate the schema table */
export type ToolArgs = Record<string, any>

